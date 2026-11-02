import { git } from "../git.ts";

export interface MemoryChangeCommit {
	sha: string;
	subject: string;
}

const HISTORY_LIMIT = 20;
const UNDO_SEARCH_LIMIT = 500;

/** 记忆的修改历史，最新的在前。带关键词时只看改动里出现过这个词的提交。 */
export async function memoryHistory(dir: string, keyword?: string): Promise<string[]> {
	const filter = keyword ? [`-S${keyword}`] : [];
	const { stdout } = await git(dir, "log", `-n${HISTORY_LIMIT}`, "--date=short", "--format=%h %ad %s", ...filter, "--", ".");
	return stdout.split("\n").filter(Boolean);
}

/**
 * 找到最近一次还没撤销过的记忆变化。
 * 撤销产生的提交不算记忆变化，所以连续撤销会一步步往前退，不会撤销上一次撤销。
 */
export async function findLastMemoryChange(dir: string): Promise<MemoryChangeCommit | undefined> {
	const { stdout } = await git(dir, "log", `-n${UNDO_SEARCH_LIMIT}`, "--format=%H%x00%s%x00%b%x01", "--", ".");
	const reverted = new Set<string>();
	for (const record of stdout.split("\x01")) {
		const [sha, subject, body] = record.trim().split("\0");
		if (!sha || !subject) continue;
		if (subject.startsWith("Revert ")) {
			const match = body?.match(/This reverts commit ([0-9a-f]{40})/);
			if (match) reverted.add(match[1]);
		} else if (subject.startsWith("memory:") && !reverted.has(sha)) {
			return { sha, subject };
		}
	}
	return undefined;
}

/** 撤销一次记忆变化。撤销不了时文件保持原样，并抛错说明原因。 */
export async function undoMemoryChange(dir: string, change: MemoryChangeCommit): Promise<void> {
	try {
		await git(dir, "revert", "--no-edit", change.sha);
	} catch {
		// 留着冲突标记会把记忆文件弄坏，必须退回去。没有进行中的撤销时 abort 会报错，可以忽略。
		await git(dir, "revert", "--abort").catch(() => undefined);
		throw new Error(`撤销不了“${describeMemoryChange(change.subject)}”：后面的改动动过同一处，或者文件有没提交的手动修改。记忆没有变化。`);
	}
}

/** 给人看的说法：去掉 memory: 前缀和长长的会话编号。 */
export function describeMemoryChange(subject: string): string {
	return subject.replace(/^memory:\s*/, "").replace(/（来自[^）]*）$/, "");
}
