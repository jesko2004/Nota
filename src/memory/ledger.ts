import { commitFiles, git } from "../git.ts";
import { describeMemoryChange, undoMemoryChangeUnlocked } from "./history.ts";
import { readMemories, undoMemorySectionUnlocked, withMemoryLock } from "./store.ts";

/** 一次修改里动到的一条记忆。 */
export interface LedgerItem {
	action: "added" | "invalidated" | "edited" | "confirmed";
	id: string;
	content: string;
	reason?: string;
}

/** 账本里的一行：一次记忆修改，或者对它的撤销。 */
export interface LedgerEntry {
	sha: string;
	/** ISO 时间。 */
	time: string;
	subject: string;
	/** 给人看的说法。 */
	title: string;
	kind: "change" | "revert" | "profile";
	items: LedgerItem[];
	/** 这次修改后来被撤销了。 */
	reverted: boolean;
	/** 还能撤销：是修改、不是撤销，而且还没撤销过。 */
	undoable: boolean;
}

const LEDGER_LIMIT = 300;
const PROFILE_PATHSPEC = ":(top)profile.json";
// 每次提交的开头和信息的结尾，换成不会出现在内容里的控制字符，方便切开。
const START = "\x1e";
const END = "\x1f";
const HEADING = /^([ +-])## (m\d+)\s+(.*)$/;

/**
 * 读出记忆的全部修改记录，最新的在前。一次 git 调用，从改动内容里看出每次提交动了哪几条记忆：
 * 整段对话的提炼一次会改好几条，提交信息里只有条数。
 */
export async function readLedger(dir: string, limit = LEDGER_LIMIT): Promise<LedgerEntry[]> {
	const { stdout } = await git(
		dir,
		"log",
		`-n${limit}`,
		"-p",
		"-U12",
		"--no-color",
		"--no-ext-diff",
		`--format=${START}%H%x00%cI%x00%s%x00%b${END}`,
		"--",
		".",
		PROFILE_PATHSPEC,
	);
	const entries: LedgerEntry[] = [];
	const revertedShas = new Set<string>();
	for (const chunk of stdout.split(START)) {
		const end = chunk.indexOf(END);
		if (end === -1) continue;
		const [sha, time, subject, body] = chunk.slice(0, end).split("\0");
		if (!sha || !subject) continue;
		const patch = chunk.slice(end + 1);

		if (subject.startsWith('Revert "memory:')) {
			const target = body?.match(/This reverts commit ([0-9a-f]{40})/)?.[1];
			if (target) revertedShas.add(target);
			const inner = subject.slice('Revert "'.length).replace(/"$/, "");
			entries.push({
				sha,
				time,
				subject,
				title: `撤销了：${describeMemoryChange(inner)}`,
				kind: "revert",
				items: [],
				reverted: false,
				undoable: false,
			});
			continue;
		}
		if (!subject.startsWith("memory:")) continue;
		const isProfile = /^memory:\s*画像/.test(subject);
		entries.push({
			sha,
			time,
			subject,
			title: describeMemoryChange(subject),
			kind: isProfile ? "profile" : "change",
			items: isProfile ? [] : parseItems(patch),
			reverted: false,
			undoable: true,
		});
	}
	// 撤销提交排在被撤销的那次前面（更新），所以读完再标记。
	for (const entry of entries) {
		if (revertedShas.has(entry.sha)) {
			entry.reverted = true;
			entry.undoable = false;
		}
	}
	return entries;
}

/** 从改动内容里找出新增、作废和改写的记忆。 */
export function parseItems(patch: string): LedgerItem[] {
	const added = new Map<string, LedgerItem>();
	const removed = new Map<string, string>();
	const invalidated: LedgerItem[] = [];
	const confirmed: LedgerItem[] = [];
	let current: { id: string; content: string } | undefined;
	let pendingInvalidation: LedgerItem | undefined;

	for (const line of patch.split("\n")) {
		if (line.startsWith("diff --git")) {
			current = undefined;
			continue;
		}
		const heading = line.match(HEADING);
		if (heading) {
			const [, sign, id, content] = heading;
			current = { id, content: content.trim() };
			if (sign === "+") added.set(id, { action: "added", id, content: current.content });
			if (sign === "-") removed.set(id, current.content);
			continue;
		}
		if (!current) continue;
		if (line === "+- status: invalidated") {
			pendingInvalidation = { action: "invalidated", id: current.id, content: current.content };
			invalidated.push(pendingInvalidation);
			continue;
		}
		// 新加的一节本来就可能带着确认日期（撤销后又恢复），只算已有的那节新加了确认。
		if (line.startsWith("+- confirmed_at:") && !added.has(current.id)) {
			confirmed.push({ action: "confirmed", id: current.id, content: current.content });
			continue;
		}
		const reason = line.match(/^\+- reason:\s*(.*)$/);
		if (reason && pendingInvalidation?.id === current.id) pendingInvalidation.reason = reason[1].trim();
	}

	const items: LedgerItem[] = [];
	for (const item of added.values()) {
		// 同一个编号一减一加，是改了写法（比如把“主人”换成名字），不是新记忆。
		items.push(removed.has(item.id) ? { ...item, action: "edited" } : item);
	}
	return [...items, ...invalidated, ...confirmed];
}

/**
 * 撤销账本里的一次修改。先用 Git 撤销，结果和当时完全相反；
 * 后来的改动挨着同一处导致冲突时，改成按意思撤销：新增的删掉，作废的恢复。
 * 提交信息和 Git 撤销一样，所以 /undo、/back 和账本都认得它已经撤销过。
 */
export function undoLedgerEntry(dir: string, entry: LedgerEntry): Promise<void> {
	return withMemoryLock(dir, async () => {
		try {
			await undoMemoryChangeUnlocked(dir, entry);
			return;
		} catch (error) {
			if (entry.kind !== "change" || entry.items.length === 0 || entry.items.some((item) => item.action === "edited")) throw error;
		}
		// 先全部检查一遍再动手，免得撤销到一半。
		const current = await readMemories(dir);
		for (const item of entry.items) {
			const found = current.find((memory) => memory.id === item.id && memory.content === item.content);
			const ready =
				item.action === "added"
					? Boolean(found)
					: item.action === "confirmed"
						? Boolean(found?.confirmedAt)
						: found?.status === "invalidated";
			if (!ready) throw new Error(`撤销不了：“${item.content}”后来又被改过。记忆没有变化。`);
		}
		const files = new Set<string>();
		for (const item of entry.items) {
			if (item.action !== "edited") files.add(await undoMemorySectionUnlocked(dir, { ...item, action: item.action }));
		}
		await commitFiles(dir, [...files], `Revert "${entry.subject}"\n\nThis reverts commit ${entry.sha}.`);
	});
}
