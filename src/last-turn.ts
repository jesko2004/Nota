import type { AgentSession } from "@earendil-works/pi-coding-agent";

export interface LastTurn {
	/** 这一轮用户消息在会话树里的位置，退回到它之前。 */
	userEntryId: string;
	question: string;
	answer: string;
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

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((block: { type?: string; text?: string }) => (block.type === "text" ? (block.text ?? "") : "")).join("");
}
