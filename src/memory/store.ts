import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Origin, OriginKind } from "./origin.ts";

export const MEMORY_TYPES = ["preference", "event", "decision", "fact", "person"] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

const MEMORY_STATUSES = ["active", "invalidated"] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

export interface Memory {
	id: string;
	content: string;
	type: MemoryType;
	status: MemoryStatus;
	source: string;
	importance: number;
	invalidatedAt?: string;
	reason?: string;
	replacedBy?: string;
	/** 怎么来的：亲口说、来自网页还是推断。早期的记忆没有这一项。 */
	origin?: OriginKind;
	/** 出处的原话或资料片段。 */
	quote?: string;
	originUrl?: string;
	/** 推断的记忆经用户确认是对的那天。推断而没有这一项的，算待核实。 */
	confirmedAt?: string;
}

export interface NewMemory {
	content: string;
	type: MemoryType;
	source: string;
	importance?: number;
	origin?: Origin;
}

export interface Invalidation {
	reason: string;
	replacedBy?: string;
}

export type MemoryChange = { kind: "added" | "invalidated" | "confirmed"; file: string; memory: Memory };

export type MemoryChangeHandler = (change: MemoryChange) => Promise<void>;

export type MemoryBatchChange = { files: string[]; memories: Memory[] };

export type MemoryBatchChangeHandler = (change: MemoryBatchChange) => Promise<void>;

const DEFAULT_IMPORTANCE = 3;

/** 读出所有记忆，包括已作废的。写坏的小节只告警并跳过，不影响其他记忆。 */
export async function readMemories(dir: string): Promise<Memory[]> {
	const memories: Memory[] = [];
	for (const file of await listMemoryFiles(dir)) {
		const lines = splitLines(await readFile(join(dir, file), "utf8"));
		for (const section of findSections(lines)) {
			const memory = parseSection(lines, section);
			if (memory) memories.push(memory);
			else console.warn(`[记忆] ${file} 里的 ${section.id} 格式不对，已跳过`);
		}
	}
	return memories;
}

/** 新增一条记忆并自动编号，追加到对应类型的文件末尾。onChange 在排队期间执行，下一个写入会等它结束。 */
export function addMemory(dir: string, input: NewMemory, onChange?: MemoryChangeHandler): Promise<Memory> {
	return enqueue(dir, async () => {
		const { file, memory } = await writeNewMemory(dir, input);
		await onChange?.({ kind: "added", file, memory });
		return memory;
	});
}

/** 批量新增多条记忆并在同一把锁内回调一次（适合批量导入，一次 Git 提交、一键撤销）。 */
export function addMemoriesBatch(dir: string, inputs: NewMemory[], onChange?: MemoryBatchChangeHandler): Promise<Memory[]> {
	return enqueue(dir, async () => {
		const added: Memory[] = [];
		const files = new Set<string>();
		for (const input of inputs) {
			const { file, memory } = await writeNewMemory(dir, input);
			files.add(file);
			added.push(memory);
		}
		if (added.length > 0) await onChange?.({ files: [...files], memories: added });
		return added;
	});
}

async function writeNewMemory(dir: string, input: NewMemory): Promise<{ file: string; memory: Memory }> {
	const content = singleLine(input.content);
	const source = singleLine(input.source);
	const importance = input.importance ?? DEFAULT_IMPORTANCE;
	if (!content) throw new Error("记忆内容不能为空");
	if (!isMemoryType(input.type)) throw new Error(`记忆类型只能是 ${MEMORY_TYPES.join("、")}`);
	if (!isValidImportance(importance)) throw new Error("importance 必须是 1 到 5 的整数");

	await mkdir(dir, { recursive: true });
	const id = await nextId(dir);
	const file = `${input.type}.md`;
	const path = join(dir, file);
	const raw = await readFile(path, "utf8").catch(ignoreMissing);
	const eol = detectEol(raw);
	const origin = input.origin;
	const quote = origin?.quote ? singleLine(origin.quote) : undefined;
	const originUrl = origin?.url ? singleLine(origin.url) : undefined;
	const block = [
		`## ${id} ${content}`,
		`- type: ${input.type}`,
		"- status: active",
		`- source: ${source}`,
		`- importance: ${importance}`,
		...(origin ? [`- origin: ${origin.kind}`] : []),
		...(quote ? [`- quote: ${quote}`] : []),
		...(originUrl ? [`- origin_url: ${originUrl}`] : []),
		"",
	].join(eol);
	const separator = raw === "" ? "" : raw.endsWith("\n") ? eol : eol + eol;
	await writeAtomic(path, raw + separator + block);
	const memory: Memory = { id, content, type: input.type, status: "active", source, importance, origin: origin?.kind, quote, originUrl };
	return { file, memory };
}

/** 作废一条记忆：只改状态并记下原因，不删除，也不动文件里的其他内容。 */
export function invalidateMemory(dir: string, id: string, invalidation: Invalidation, onChange?: MemoryChangeHandler): Promise<Memory> {
	return enqueue(dir, async () => {
		const reason = singleLine(invalidation.reason);
		const replacedBy = invalidation.replacedBy;
		if (!reason) throw new Error("作废原因不能为空");
		if (replacedBy === id) throw new Error("记忆不能被自己取代");

		const memories = await readMemories(dir);
		const target = memories.find((memory) => memory.id === id);
		if (!target) throw new Error(`找不到记忆 ${id}`);
		if (target.status === "invalidated") throw new Error(`记忆 ${id} 已经作废了`);
		if (replacedBy && !memories.some((memory) => memory.id === replacedBy && memory.status === "active")) {
			throw new Error(`取代它的记忆 ${replacedBy} 不存在或已作废`);
		}

		const invalidatedAt = new Date().toLocaleDateString("sv");
		const added = [`- invalidated_at: ${invalidatedAt}`, `- reason: ${reason}`];
		if (replacedBy) added.push(`- replaced_by: ${replacedBy}`);
		const file = await rewriteSection(dir, id, added, true);
		const memory: Memory = { ...target, status: "invalidated", invalidatedAt, reason, replacedBy };
		await onChange?.({ kind: "invalidated", file, memory });
		return memory;
	});
}

/** 用户确认一条推断的记忆是对的：记下确认的日期，以后不再算待核实。 */
export function confirmMemory(dir: string, id: string, onChange?: MemoryChangeHandler): Promise<Memory> {
	return enqueue(dir, async () => {
		const target = (await readMemories(dir)).find((memory) => memory.id === id);
		if (!target) throw new Error(`找不到记忆 ${id}`);
		if (target.status === "invalidated") throw new Error(`记忆 ${id} 已经作废了`);
		if (target.confirmedAt) throw new Error(`记忆 ${id} 已经确认过了`);
		const confirmedAt = new Date().toLocaleDateString("sv");
		const file = await rewriteSection(dir, id, [`- confirmed_at: ${confirmedAt}`], false);
		const memory: Memory = { ...target, confirmedAt };
		await onChange?.({ kind: "confirmed", file, memory });
		return memory;
	});
}

/**
 * 按意思撤销某次修改里的一条：新增的整节删掉，作废的恢复成生效，确认的回到待核实。
 * 记忆文件只往后加，后来的记忆紧挨着前面的小节，Git 撤销较早的修改时常常冲突，这时用它。返回改动的文件。
 */
export function undoMemorySection(
	dir: string,
	item: { action: "added" | "invalidated" | "confirmed"; id: string; content: string },
): Promise<string> {
	return enqueue(dir, () => undoMemorySectionUnlocked(dir, item));
}

/** 已持有 withMemoryLock 时调用的内部版本，避免跨进程/进程内锁重入死锁。 */
export async function undoMemorySectionUnlocked(
	dir: string,
	item: { action: "added" | "invalidated" | "confirmed"; id: string; content: string },
): Promise<string> {
	for (const file of await listMemoryFiles(dir)) {
		const path = join(dir, file);
		const raw = await readFile(path, "utf8");
		const lines = splitLines(raw);
		// 编号会被重用，要连内容一起对上，才是当时那一条。
		const section = findSections(lines).find((candidate) => candidate.id === item.id && candidate.content === item.content);
		if (!section) continue;
		let replacement: string[] = [];
		if (item.action === "invalidated") {
			replacement = lines.slice(section.start, section.end).flatMap((line) => {
				const field = line.match(FIELD);
				if (!field) return [line];
				if (field[1] === "status") return ["- status: active"];
				return ["invalidated_at", "reason", "replaced_by"].includes(field[1]) ? [] : [line];
			});
		}
		if (item.action === "confirmed") {
			replacement = lines.slice(section.start, section.end).filter((line) => line.match(FIELD)?.[1] !== "confirmed_at");
		}
		lines.splice(section.start, section.end - section.start, ...replacement);
		await writeAtomic(path, lines.join(detectEol(raw)));
		return file;
	}
	throw new Error(`找不到 ${item.id}「${item.content}」`);
}

/** 对记忆目录加跨进程文件锁（含进程内串行队列），供撤销、备份等 Git 操作与 MCP 写操作互斥。注意不可嵌套重入。 */
export function withMemoryLock<T>(dir: string, task: () => Promise<T>): Promise<T> {
	return enqueue(dir, task);
}

// 编号是“先读最大值再写入”，两个写入同时进行会拿到同一个编号，所以排队执行。
// 同一个程序里靠这个队列；助理和别的应用（通过 MCP）可能同时写，再加一把文件夹锁。
let queue: Promise<unknown> = Promise.resolve();
const LOCK_NAME = ".lock";
const LOCK_WAIT_MS = 10_000;
const LOCK_STALE_MS = 30_000;
const LOCK_RETRY_MS = 50;

function enqueue<T>(dir: string, task: () => Promise<T>): Promise<T> {
	const result = queue.then(() => withDirLock(dir, task));
	queue = result.catch(() => undefined);
	return result;
}

/** 建文件夹是原子操作：建成功的拿到锁，建不了说明别的程序正在写。 */
async function withDirLock<T>(dir: string, task: () => Promise<T>): Promise<T> {
	await mkdir(dir, { recursive: true });
	const lock = join(dir, LOCK_NAME);
	const deadline = Date.now() + LOCK_WAIT_MS;
	for (;;) {
		try {
			await mkdir(lock);
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			// 写的那个程序中途崩了，锁会一直留着。太旧的就当它不存在。
			const since = await stat(lock).then(
				(info) => Date.now() - info.mtimeMs,
				() => 0,
			);
			if (since > LOCK_STALE_MS) {
				await rm(lock, { recursive: true, force: true });
				continue;
			}
			if (Date.now() > deadline) throw new Error("记忆正被别的程序写入，等了 10 秒还没好，请稍后再试");
			await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
		}
	}
	try {
		return await task();
	} finally {
		await rm(lock, { recursive: true, force: true });
	}
}

async function listMemoryFiles(dir: string): Promise<string[]> {
	const entries = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return [];
		throw error;
	});
	return entries.filter((entry) => entry.endsWith(".md")).sort();
}

// 已作废和格式不对的小节也占编号，同一个编号不能指向两条不同的记忆。
async function nextId(dir: string): Promise<string> {
	let max = 0;
	for (const file of await listMemoryFiles(dir)) {
		const lines = splitLines(await readFile(join(dir, file), "utf8"));
		for (const { id } of findSections(lines)) max = Math.max(max, Number(id.slice(1)));
	}
	return `m${String(max + 1).padStart(3, "0")}`;
}

async function rewriteSection(dir: string, id: string, added: string[], invalidate: boolean): Promise<string> {
	for (const file of await listMemoryFiles(dir)) {
		const path = join(dir, file);
		const raw = await readFile(path, "utf8");
		const lines = splitLines(raw);
		const section = findSections(lines).find((candidate) => candidate.id === id);
		if (!section) continue;

		let lastField = section.start;
		for (let i = section.start + 1; i < section.end; i++) {
			const field = lines[i].match(FIELD);
			if (!field) continue;
			lastField = i;
			if (invalidate && field[1] === "status") lines[i] = "- status: invalidated";
		}
		lines.splice(lastField + 1, 0, ...added);
		await writeAtomic(path, lines.join(detectEol(raw)));
		return file;
	}
	throw new Error(`找不到记忆 ${id}`);
}

interface Section {
	id: string;
	content: string;
	start: number;
	end: number;
}

const HEADING = /^﻿?## (m\d+)\s+(.*)$/;
const ANY_HEADING = /^﻿?#{1,2} /;
const FIELD = /^- ([a-z_]+):\s*(.*)$/;

function findSections(lines: string[]): Section[] {
	const sections: Section[] = [];
	for (let i = 0; i < lines.length; i++) {
		const match = lines[i].match(HEADING);
		if (!match) continue;
		let end = i + 1;
		while (end < lines.length && !ANY_HEADING.test(lines[end])) end++;
		sections.push({ id: match[1], content: match[2].trim(), start: i, end });
	}
	return sections;
}

function parseSection(lines: string[], section: Section): Memory | undefined {
	const fields = new Map<string, string>();
	for (const line of lines.slice(section.start + 1, section.end)) {
		const field = line.match(FIELD);
		if (field) fields.set(field[1], field[2].trim());
	}

	const type = fields.get("type");
	const status = fields.get("status");
	const importance = Number(fields.get("importance") ?? DEFAULT_IMPORTANCE);
	if (!isMemoryType(type) || !isMemoryStatus(status) || !isValidImportance(importance)) return undefined;

	return {
		id: section.id,
		content: section.content,
		type,
		status,
		source: fields.get("source") ?? "",
		importance,
		invalidatedAt: fields.get("invalidated_at"),
		reason: fields.get("reason"),
		replacedBy: fields.get("replaced_by"),
		origin: parseOrigin(fields.get("origin")),
		quote: fields.get("quote"),
		originUrl: fields.get("origin_url"),
		confirmedAt: fields.get("confirmed_at"),
	};
}

function parseOrigin(value: string | undefined): OriginKind | undefined {
	return value === "said" || value === "external" || value === "inferred" ? value : undefined;
}

function isMemoryType(value: unknown): value is MemoryType {
	return MEMORY_TYPES.includes(value as MemoryType);
}

function isMemoryStatus(value: unknown): value is MemoryStatus {
	return MEMORY_STATUSES.includes(value as MemoryStatus);
}

function isValidImportance(value: number): boolean {
	return Number.isInteger(value) && value >= 1 && value <= 5;
}

// 换行和控制字符会破坏文件结构或 Git 日志分隔符，还可能借内容伪造出一条新记忆。
function singleLine(text: string): string {
	return text
		.replace(/\p{Cc}+/gu, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function splitLines(raw: string): string[] {
	return raw.split(/\r?\n/);
}

// 用户可能用记事本改过文件，沿用文件原有的换行方式，Git 里才不会整个文件都显示被改。
function detectEol(raw: string): string {
	return raw.includes("\r\n") ? "\r\n" : "\n";
}

function ignoreMissing(error: NodeJS.ErrnoException): string {
	if (error.code === "ENOENT") return "";
	throw error;
}

// 文件是记忆的正本，先写临时文件再改名，写到一半崩溃也不会留下半个文件。
async function writeAtomic(path: string, content: string): Promise<void> {
	const temp = `${path}.tmp`;
	await writeFile(temp, content, "utf8");
	await rename(temp, path);
}
