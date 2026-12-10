import { git } from "../git.ts";
import { withMemoryLock } from "./store.ts";

export interface MemoryChangeCommit {
	sha: string;
	subject: string;
}

const HISTORY_LIMIT = 20;
const UNDO_SEARCH_LIMIT = 500;
// 画像也是记忆的一部分：改画像的提交也要能查到、能撤销。:(top) 表示从仓库根目录算，在哪个子目录运行都对。
const PROFILE_PATHSPEC = ":(top)profile.json";

/** 记忆的修改历史，最新的在前。带关键词时只看改动里出现过这个词的提交。 */
export async function memoryHistory(dir: string, keyword?: string): Promise<string[]> {
	const log = async (...filter: string[]) => {
		const { stdout } = await git(
			dir,
			"log",
			`-n${HISTORY_LIMIT}`,
			"--date=short",
			"--format=%ct %h %ad %s",
			...filter,
			"--",
			".",
			PROFILE_PATHSPEC,
		);
		// 只看记忆的变化和对它的撤销。用户自己改画像、建仓库这类提交不算。
		return stdout.split("\n").filter((line) => / (memory:|Revert "memory:)/.test(line));
	};
	// -S 只找到内容增减的提交；作废只改状态，原文没变，要靠提交信息里的原文找到它。
	const lines = keyword ? [...(await log(`-S${keyword}`)), ...(await log(`--grep=${keyword}`, "--fixed-strings"))] : await log();
	const unique = [...new Set(lines)].sort((a, b) => Number(b.split(" ")[0]) - Number(a.split(" ")[0]));
	return unique.slice(0, HISTORY_LIMIT).map((line) => line.slice(line.indexOf(" ") + 1));
}

/**
 * 找到最近一次还没撤销过的记忆变化。
 * 撤销产生的提交不算记忆变化，所以连续撤销会一步步往前退，不会撤销上一次撤销。
 */
export async function findLastMemoryChange(dir: string): Promise<MemoryChangeCommit | undefined> {
	const { stdout } = await git(dir, "log", `-n${UNDO_SEARCH_LIMIT}`, "--format=%H%x00%s%x00%b%x01", "--", ".", PROFILE_PATHSPEC);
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

/** 记忆仓库现在的提交，用来标记一轮对话的起点。仓库还没有提交时返回 undefined。 */
export async function memoryHead(dir: string): Promise<string | undefined> {
	const { stdout } = await git(dir, "rev-parse", "HEAD").catch(() => ({ stdout: "" }));
	return stdout.trim() || undefined;
}

/**
 * 两个提交之间助理改过的记忆，最新的在前。已经撤销过的不算。
 * 整段对话的提炼不算：每日切分可能正好发生在一轮开始时，它属于上一段对话。
 */
export async function memoryChangesBetween(dir: string, from: string, to: string): Promise<MemoryChangeCommit[]> {
	const { stdout } = await git(dir, "log", "--format=%H%x00%s%x00%b%x01", `${from}..HEAD`, "--", ".", PROFILE_PATHSPEC);
	const { stdout: inRange } = await git(dir, "log", "--format=%H", `${from}..${to}`, "--", ".", PROFILE_PATHSPEC);
	const wanted = new Set(inRange.split("\n").filter(Boolean));
	const reverted = new Set<string>();
	const changes: MemoryChangeCommit[] = [];
	for (const record of stdout.split("\x01")) {
		const [sha, subject, body] = record.trim().split("\0");
		if (!sha || !subject) continue;
		if (subject.startsWith("Revert ")) {
			const match = body?.match(/This reverts commit ([0-9a-f]{40})/);
			if (match) reverted.add(match[1]);
		} else if (subject.startsWith("memory:") && !subject.startsWith("memory: 对话提炼") && wanted.has(sha) && !reverted.has(sha)) {
			changes.push({ sha, subject });
		}
	}
	return changes;
}

/** 撤销一次记忆变化。撤销不了时文件保持原样，并抛错说明原因。 */
export function undoMemoryChange(dir: string, change: MemoryChangeCommit): Promise<void> {
	return withMemoryLock(dir, () => undoMemoryChangeUnlocked(dir, change));
}

/** 已持有 withMemoryLock 时调用的内部版本，供 undoLedgerEntry 复用。 */
export async function undoMemoryChangeUnlocked(dir: string, change: MemoryChangeCommit): Promise<void> {
	try {
		await git(dir, "revert", "--no-edit", change.sha);
	} catch {
		// 留着冲突标记会把记忆文件弄坏，必须退回去。没有进行中的撤销时 abort 会报错，可以忽略。
		await git(dir, "revert", "--abort").catch(() => undefined);
		throw new Error(`撤销不了“${describeMemoryChange(change.subject)}”：后面的改动动过同一处，或者文件有没提交的手动修改。记忆没有变化。`);
	}
}

/** 给人看的说法：去掉 memory: 前缀和末尾来源括号。 */
export function describeMemoryChange(subject: string): string {
	// 仅去掉尾部来源括号（例如「...」（来自会话 s，2026-11-12）），避免误截记忆正文里的“（来自...）”。
	const stripped = subject.replace(/^memory:\s*/, "");
	const lastQuote = stripped.lastIndexOf("」");
	if (lastQuote >= 0) {
		const head = stripped.slice(0, lastQuote + 1);
		const tail = stripped.slice(lastQuote + 1).replace(/（来自.*）$/s, "");
		return head + tail;
	}
	return stripped.replace(/（来自[^（]*）$/, "");
}
