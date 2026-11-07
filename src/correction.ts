import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { scrubText } from "./security/audit.ts";

export interface LastTurn {
	/** 这一轮用户消息在会话树里的位置，退回到它之前。 */
	userEntryId: string;
	question: string;
	answer: string;
}

export interface CorrectionRecord {
	session: string;
	question: string;
	answer: string;
	/** 用户纠正时说的话。 */
	note?: string;
	/** 跟着作废的记忆编号。 */
	invalidated: string[];
}

// 必须是一句话的开头，错了后面要么结束，要么是标点。“错了吗”“你错了吧”是在聊天，不算。
const CORRECTION = /^(?:这条|这句话?|刚才那?句?|上一条|你)?(?:说|答)?错了(?:[，,。.！!：:；;\s]+([\s\S]*))?$/;

/** 用户是不是在说上一条回答错了。是的话返回他顺带说的更正内容，可能为空；不是返回 undefined。 */
export function matchCorrection(text: string): { note: string } | undefined {
	const match = text.match(CORRECTION);
	return match ? { note: (match[1] ?? "").trim() } : undefined;
}

/** 找到当前分支上最后一轮问答。还没回答过时返回 undefined。 */
export function findLastTurn(session: AgentSession): LastTurn | undefined {
	const branch = session.sessionManager.getBranch();
	let start = -1;
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry.type === "message" && entry.message.role === "user") {
			start = index;
			break;
		}
	}
	if (start === -1) return undefined;
	const userEntry = branch[start];
	if (userEntry.type !== "message" || userEntry.message.role !== "user") return undefined;

	let answer = "";
	for (const entry of branch.slice(start + 1)) {
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		for (const block of entry.message.content) {
			if (block.type === "text") answer += block.text;
		}
	}
	if (!answer.trim()) return undefined;
	return { userEntryId: userEntry.id, question: textOf(userEntry.message.content), answer: answer.trim() };
}

/** 记下这次纠错，以后用来做评估题。写不进去只提示，不影响纠错。 */
export async function recordCorrection(logsDir: string, record: CorrectionRecord, now = Date.now()): Promise<void> {
	try {
		await mkdir(logsDir, { recursive: true });
		const safe = {
			time: new Date(now).toISOString(),
			...record,
			question: scrubText(record.question),
			answer: scrubText(record.answer),
			note: record.note ? scrubText(record.note) : undefined,
		};
		await appendFile(join(logsDir, "corrections.jsonl"), `${JSON.stringify(safe)}\n`, "utf8");
	} catch (error) {
		console.warn(`\n[纠错] 写入失败：${error instanceof Error ? error.message : String(error)}`);
	}
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((block: { type?: string; text?: string }) => (block.type === "text" ? (block.text ?? "") : "")).join("");
}
