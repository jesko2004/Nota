import type { AgentMessage } from "./conversation.ts";
import { memoryOriginLabel, type ShownOrigin, shownOrigin } from "./memory/origin.ts";
import type { Memory } from "./memory/store.ts";

export interface CitationFilter {
	/** 喂入模型刚生成的文字，返回现在可以显示的部分。“依据”这一行被扣下，不显示。 */
	feed(delta: string): string;
	/** 一条回复结束时调用，返回还没显示的部分。 */
	flush(): string;
	/** 到目前为止扣下的编号，如 m001、p.preferences.food。 */
	citations(): string[];
}

const CITATION_LINE = /^[\s*_]*依据\s*[:：](.*)$/;
const MAYBE_CITATION = /^[\s*_]*(依(据(\s*([:：].*)?)?)?)?$/;
// 模型有时把依据写在句子末尾：“……正合适。依据：m001”。句中遇到“依”就先扣住，后面只跟编号才算依据。
const MAYBE_INLINE_CITATION = /^依(据(\s*([:：][\s\w.,，、]*)?)?)?$/;
// m001 是记忆，p.xxx 是画像，c20261107 是那天的旧对话。
const CITATION_TOKEN = /^(m\d+|p\.[\w.]+|c\d{8})$/;

/** 模型边生成边显示，但“依据”行要换成好看的写法，所以看起来可能是它的那一行先不显示。 */
export function createCitationFilter(): CitationFilter {
	const collected: string[] = [];
	let line = "";
	let heldBlankLines = "";
	let passingThrough = false;
	// 句中扣住的“依据：……”。
	let tail = "";

	/** 一行结束或回复结束：扣住的部分是依据就收下，不是就原样放出去。 */
	const finishTail = (): string => {
		const tokens = citationTokens(tail);
		const output = tokens ? "" : tail;
		if (tokens) collected.push(...tokens);
		tail = "";
		return output;
	};

	const finishLine = (): string => {
		const tokens = citationTokens(line);
		let output = "";
		if (tokens) {
			collected.push(...tokens);
			heldBlankLines = "";
		} else if (line.trim() === "") {
			heldBlankLines += `${line}\n`;
		} else {
			output = `${heldBlankLines}${line}\n`;
			heldBlankLines = "";
		}
		line = "";
		return output;
	};

	return {
		feed(delta) {
			let output = "";
			for (const char of delta) {
				if (passingThrough && tail) {
					if (char === "\n") {
						output += `${finishTail()}\n`;
						passingThrough = false;
					} else {
						tail += char;
						if (!MAYBE_INLINE_CITATION.test(tail)) {
							output += tail;
							tail = "";
						}
					}
				} else if (passingThrough) {
					if (char === "依") {
						tail = char;
					} else {
						output += char;
						if (char === "\n") passingThrough = false;
					}
				} else if (char === "\n") {
					output += finishLine();
				} else {
					line += char;
					if (!MAYBE_CITATION.test(line)) {
						output += heldBlankLines + line;
						heldBlankLines = "";
						line = "";
						passingThrough = true;
					}
				}
			}
			return output;
		},
		flush() {
			passingThrough = false;
			const tailOutput = finishTail();
			if (tailOutput) return tailOutput;
			const tokens = citationTokens(line);
			const output = tokens || line.trim() === "" ? "" : heldBlankLines + line;
			if (tokens) collected.push(...tokens);
			line = "";
			heldBlankLines = "";
			return output;
		},
		citations: () => [...collected],
	};
}

/** 这段对话里模型实际看到过的记忆编号：每句话带上的，和工具返回的。 */
export function shownMemoryIds(messages: AgentMessage[]): Set<string> {
	const ids = new Set<string>();
	for (const message of messages) {
		if (message.role === "custom" && message.customType === "turn_context") {
			const details = message.details as { memoryIds?: string[] } | undefined;
			for (const id of details?.memoryIds ?? []) ids.add(id);
		}
		if (message.role === "toolResult") {
			for (const block of message.content) {
				if (block.type !== "text") continue;
				for (const match of block.text.matchAll(/\[(m\d+|c\d{8})\]/g)) ids.add(match[1]);
			}
		}
	}
	return ids;
}

/** 一条依据。memoryId 只有生效的记忆才有，渠道可以据此提供“作废”。 */
export interface Citation {
	label: string;
	memoryId?: string;
	/** 记忆的出处，网页上画成出处标记。早期的记忆没有。 */
	origin?: ShownOrigin;
}

/** 把编号换成人能看懂的依据。没见过或不存在的编号是模型编的，直接去掉。 */
export function resolveCitations(tokens: string[], memories: Memory[], shown: Set<string>): Citation[] {
	const citations: Citation[] = [];
	for (const token of new Set(tokens)) {
		if (token.startsWith("p.")) {
			citations.push({ label: `画像 ${token.slice(2)}` });
			continue;
		}
		// 旧对话只能引用这次真的翻到过的那天，和记忆编号一样防编造。
		const day = token.match(/^c\d{4}(\d{2})(\d{2})$/);
		if (day) {
			if (shown.has(token)) citations.push({ label: `${Number(day[1])} 月 ${Number(day[2])} 日的对话` });
			continue;
		}
		const memory = memories.find((item) => item.id === token);
		if (!memory || !shown.has(token)) continue;
		citations.push({
			label: describeMemory(memory),
			memoryId: memory.status === "active" ? memory.id : undefined,
			...(memory.origin ? { origin: shownOrigin(memory) } : {}),
		});
	}
	return citations;
}

/** 依据的一行文字写法。 */
export function formatCitations(citations: Citation[]): string {
	return `依据：${citations.map((citation) => citation.label).join("；")}`;
}

function describeMemory(memory: Memory): string {
	const date = memory.source.match(/\d{4}-(\d{2})-(\d{2})/);
	const notes = [
		date ? `${Number(date[1])} 月 ${Number(date[2])} 日记` : "",
		memoryOriginLabel(memory),
		memory.status === "invalidated" ? "已作废" : "",
	].filter(Boolean);
	return notes.length > 0 ? `${memory.content}（${notes.join("，")}）` : memory.content;
}

// 只有内容全是编号才算“依据”行，“依据：这份报告来看……”是正常的话。
function citationTokens(line: string): string[] | undefined {
	const match = line.match(CITATION_LINE);
	if (!match) return undefined;
	// 提示词要求没用到记忆就不写这一行，但模型有时会写“依据：无（……）”。
	if (/^[\s*_]*无/.test(match[1])) return [];
	const tokens = match[1]
		.replace(/[*_]/g, "")
		.split(/[,，、;；\s]+/)
		.filter(Boolean);
	return tokens.every((token) => CITATION_TOKEN.test(token)) ? tokens : undefined;
}
