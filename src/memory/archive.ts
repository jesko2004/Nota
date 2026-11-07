import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { scoreText, searchTerms } from "./search.ts";

export interface ArchivedTurn {
	session: string;
	time: string;
	question: string;
	answer: string;
	score: number;
}

const MAX_LINE_LENGTH = 200;

/**
 * 在以前的对话原文里找。只看每段对话最后留下的那条分支：用 /back 撤回的问答还在文件里，但已经不算数了。
 * 一问一答算一条，匹配到的词越多越靠前，一样多时新的靠前。
 */
export async function searchConversations(
	sessionsDir: string,
	query: string,
	{ limit = 5, excludeSession }: { limit?: number; excludeSession?: string } = {},
): Promise<ArchivedTurn[]> {
	const terms = searchTerms(query);
	if (terms.size === 0) return [];
	// 一个词的查询匹配到就算；多个词至少要匹配一半，否则“那家店”里的“那家”会匹配到一大堆。
	const minimum = Math.max(1, Math.ceil(terms.size / 2));
	const files = (await readdir(sessionsDir).catch(() => [])).filter((name) => name.endsWith(".jsonl"));
	const found: ArchivedTurn[] = [];
	for (const file of files) {
		const turns = await readTurns(join(sessionsDir, file));
		if (!turns || turns.session === excludeSession) continue;
		for (const turn of turns.list) {
			const score = scoreText(`${turn.question}\n${turn.answer}`, terms);
			if (score >= minimum) found.push({ ...turn, session: turns.session, score });
		}
	}
	return found.sort((a, b) => b.score - a.score || b.time.localeCompare(a.time)).slice(0, limit);
}

/** 开头的 [c20261107] 是给模型引用的编号，回答用到时写进“依据”行。 */
export function formatArchivedTurn(turn: ArchivedTurn, ownerName: string): string {
	const date = new Date(turn.time).toLocaleDateString("sv");
	return [`[c${date.replaceAll("-", "")}] ${date}`, `${ownerName}：${shorten(turn.question)}`, `助理：${shorten(turn.answer)}`].join("\n");
}

interface Entry {
	type: string;
	id?: string;
	parentId?: string | null;
	timestamp?: string;
	message?: { role?: string; content?: unknown };
}

async function readTurns(path: string): Promise<{ session: string; list: Omit<ArchivedTurn, "session" | "score">[] } | undefined> {
	const lines = (await readFile(path, "utf8").catch(() => "")).split("\n").filter(Boolean);
	const entries: Entry[] = [];
	for (const line of lines) {
		try {
			entries.push(JSON.parse(line) as Entry);
		} catch {}
	}
	const header = entries.find((entry) => entry.type === "session");
	if (!header?.id) return undefined;

	// 从最后一条往回找到开头，就是最终留下的那条分支。
	const byId = new Map(entries.filter((entry) => entry.id && entry.type !== "session").map((entry) => [entry.id as string, entry]));
	const branch: Entry[] = [];
	let current = [...byId.values()].at(-1);
	while (current) {
		branch.unshift(current);
		current = current.parentId ? byId.get(current.parentId) : undefined;
	}

	const list: Omit<ArchivedTurn, "session" | "score">[] = [];
	for (const entry of branch) {
		const role = entry.message?.role;
		const text = textOf(entry.message?.content);
		if (entry.type !== "message" || !text) continue;
		if (role === "user") list.push({ time: entry.timestamp ?? "", question: text, answer: "" });
		else if (role === "assistant" && list.length > 0) {
			const last = list[list.length - 1];
			last.answer = `${last.answer}${text}`.replace(/\n*依据[:：].*$/s, "");
		}
	}
	return { session: header.id, list: list.filter((turn) => turn.answer) };
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	return content
		.map((block: { type?: string; text?: string }) => (block.type === "text" ? (block.text ?? "") : ""))
		.join("")
		.trim();
}

function shorten(text: string): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > MAX_LINE_LENGTH ? `${flat.slice(0, MAX_LINE_LENGTH)}……` : flat;
}
