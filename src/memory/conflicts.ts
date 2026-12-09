import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ConfirmRequest } from "../channel.ts";
import type { Origin } from "./origin.ts";
import type { MemoryRepository } from "./repository.ts";
import type { Memory, MemoryType } from "./store.ts";

/**
 * 一处要你确认的改动：作废一条旧记忆，可能还要记下取代它的新说法。
 * 对话结束时的整理不再直接改旧记忆，先存在这里，等你下次说话时一条条问。
 */
export interface PendingConflict {
	/**
	 * 哪一类：重复、过期是记忆整理找出的，没有就是新旧说法不一样。
	 * verify 是问用户一条推断的记忆对不对：对就算确认过，不对就作废。
	 */
	kind?: "duplicate" | "expired" | "verify";
	oldId: string;
	oldContent: string;
	reason: string;
	/** 取代它的新说法，同意后才记下。 */
	newContent?: string;
	type?: MemoryType;
	importance?: number;
	origin?: Origin;
	source?: string;
	/** 取代它的是一条已经记下的记忆。 */
	replacedBy?: string;
	replacedByContent?: string;
}

/** 存在 logs 文件夹里的两个清单：等用户确认的改动，和用户拒绝过的。 */
export const PENDING_CONFLICTS_FILE = "pending-conflicts.json";
export const DECLINED_CONFLICTS_FILE = "declined-conflicts.json";

const NEGATION = /[不没别未非无]/g;
const SIMILARITY = 0.75;

/**
 * 找出和新说法相反的旧记忆：去掉否定词后几乎一样，但一边有否定、一边没有。
 * 只抓这种程序有把握的矛盾；“喜欢乌龙茶”和“改喝咖啡”这种要懂意思才知道的，交给模型和整理记忆时判断。
 */
export function findConflicting(content: string, active: Memory[], ownerName = ""): Memory[] {
	const target = normalize(content, ownerName);
	const targetNegated = NEGATION.test(target);
	NEGATION.lastIndex = 0;
	const wanted = bigrams(target.replace(NEGATION, ""));
	if (wanted.size === 0) return [];
	return active.filter((memory) => {
		if (memory.content === content) return false;
		const other = normalize(memory.content, ownerName);
		const otherNegated = NEGATION.test(other);
		NEGATION.lastIndex = 0;
		if (otherNegated === targetNegated) return false;
		const have = bigrams(other.replace(NEGATION, ""));
		if (have.size === 0) return false;
		const shared = [...wanted].filter((pair) => have.has(pair)).length;
		return shared / Math.min(wanted.size, have.size) >= SIMILARITY;
	});
}

/** 给用户的问题和补充说明。 */
export function describeConflict(conflict: PendingConflict): ConfirmRequest {
	if (conflict.kind === "verify") {
		return {
			question: `“${conflict.oldContent}”是我推断出来的，没听你亲口说过。对吗？`,
			details: ["对：以后算你确认过。不对：这条作废，可以在“记忆”账本里撤销"],
			labels: { approve: "对", reject: "不对" },
		};
	}
	if (conflict.kind === "duplicate") {
		return {
			question: `“${conflict.oldContent}”和“${conflict.replacedByContent ?? ""}”说的是一回事，要只留下后面这条吗？`,
			details: ["前面那条会作废，以后可以在“记忆”账本里撤销"],
		};
	}
	if (conflict.kind === "expired") {
		return { question: `“${conflict.oldContent}”的日期已经过了，要作废吗？`, details: [`原因：${conflict.reason}`] };
	}
	const details = [`原因：${conflict.reason}`];
	if (conflict.origin?.kind === "said" && conflict.origin.quote) details.push(`你说过：“${conflict.origin.quote}”`);
	if (conflict.newContent) {
		return { question: `以前记的是“${conflict.oldContent}”，这次的说法是“${conflict.newContent}”。要更新吗？`, details };
	}
	if (conflict.replacedBy) details.push(`由 ${conflict.replacedBy}「${conflict.replacedByContent ?? ""}」取代`);
	return { question: `要作废“${conflict.oldContent}”吗？`, details };
}

/** 用户同意后照做。旧记忆已经被改过（不在了、作废了、内容变了）就不动，返回 undefined。 */
export async function applyConflict(memories: MemoryRepository, conflict: PendingConflict): Promise<string | undefined> {
	const old = (await memories.read()).find((memory) => memory.id === conflict.oldId && memory.content === conflict.oldContent);
	if (old?.status !== "active") return undefined;
	let replacedBy = conflict.replacedBy;
	if (conflict.newContent) {
		const added = await memories.add({
			content: conflict.newContent,
			type: conflict.type ?? old.type,
			importance: conflict.importance ?? old.importance,
			source: conflict.source ?? old.source,
			origin: conflict.origin,
		});
		replacedBy = added.id;
	}
	await memories.invalidate(old.id, { reason: conflict.reason, replacedBy });
	return conflict.newContent ? `“${conflict.oldContent}”改成了“${conflict.newContent}”` : `作废了“${conflict.oldContent}”`;
}

/** 存起来，和之前没问完的合在一起。同一条旧记忆只留最新的一处。 */
export async function savePendingConflicts(file: string, conflicts: PendingConflict[]): Promise<void> {
	const existing = await readPending(file);
	// 没有要问的、也没有旧清单，就不用建文件。
	if (existing.length === 0 && conflicts.length === 0) return;
	const merged = new Map<string, PendingConflict>();
	for (const item of [...existing, ...conflicts]) merged.set(`${item.oldId}\0${item.oldContent}`, item);
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, `${JSON.stringify([...merged.values()], null, "\t")}\n`, "utf8");
}

export async function takePendingConflicts(file: string): Promise<PendingConflict[]> {
	const pending = await readPending(file);
	if (pending.length > 0) await writeFile(file, "[]\n", "utf8");
	return pending;
}

/** 用户拒绝过的，记下来，整理记忆时不再问同一件事。 */
export async function recordDeclined(file: string, conflict: PendingConflict): Promise<void> {
	const declined = await readDeclined(file);
	declined.add(declinedKey(conflict));
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, `${JSON.stringify([...declined], null, "\t")}\n`, "utf8");
}

export async function readDeclined(file: string): Promise<Set<string>> {
	try {
		const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
		return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []);
	} catch {
		return new Set();
	}
}

/** 同一条旧记忆、同一种改法，才算同一件事。 */
export function declinedKey(conflict: PendingConflict): string {
	return [conflict.oldId, conflict.oldContent, conflict.kind ?? "", conflict.newContent ?? conflict.replacedBy ?? ""].join("\u0000");
}

async function readPending(file: string): Promise<PendingConflict[]> {
	try {
		const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
		return Array.isArray(parsed)
			? parsed.filter(
					(item): item is PendingConflict =>
						typeof item?.oldId === "string" && typeof item?.oldContent === "string" && typeof item?.reason === "string",
				)
			: [];
	} catch {
		return [];
	}
}

function normalize(text: string, ownerName: string): string {
	let result = text.toLowerCase();
	for (const name of [ownerName.toLowerCase(), "用户"]) if (name) result = result.split(name).join("");
	return result.replace(/[\s\p{P}\p{S}]/gu, "");
}

function bigrams(text: string): Set<string> {
	const chars = [...text];
	const pairs = new Set<string>();
	for (let index = 0; index < chars.length - 1; index++) pairs.add(chars[index] + chars[index + 1]);
	return pairs;
}
