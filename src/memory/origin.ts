import type { AgentMessage } from "../conversation.ts";
import { scrubText } from "../security/audit.ts";

/**
 * 一条记忆是怎么来的。由程序对照原文判断，不听模型自己说：
 * 用户的话里找得到就是“亲口说”，外部资料里找得到就是“来自网页”，都找不到就是“推断”。
 */
export type OriginKind = "said" | "external" | "inferred";

export interface Origin {
	kind: OriginKind;
	/** 找到的那句原话或资料片段，给用户核对。 */
	quote?: string;
	/** 来自网页时的网址。 */
	url?: string;
}

const MATCH_THRESHOLD = 0.5;
const MAX_QUOTE_LENGTH = 80;
// 一边有否定、一边没有，意思就反了：“我不喜欢喝茶”不能当“喜欢喝茶”的原话。
const NEGATION = /[不没别未非无]/;
const SENTENCE_END = /[。！？!?；;\n]/;
const CLAUSE_END = /[，,、]/;
const EXTERNAL_BLOCK = /<external_content source="([^"]*)">\n?([\s\S]*?)<\/external_content>/g;

/** 从一段对话里找出这条记忆的出处。 */
export function determineOrigin(content: string, messages: AgentMessage[], ownerName = ""): Origin {
	const target = normalize(content, ownerName);
	if (target.length < 2) return { kind: "inferred" };

	const said = bestMatch(
		target,
		messages.filter((message) => message.role === "user").map((message) => ({ text: textOf(message.content) })),
		ownerName,
	);
	if (said) return { kind: "said", quote: said.quote };

	const external = bestMatch(target, externalPassages(messages), ownerName);
	if (external) return { kind: "external", quote: external.quote, url: external.url };
	return { kind: "inferred" };
}

/** 页面和依据里的短说法。 */
export function originLabel(kind: ShownOrigin | undefined): string {
	if (kind === "said") return "亲口说";
	if (kind === "external") return "来自网页";
	if (kind === "inferred") return "推断";
	if (kind === "confirmed") return "推断，你确认过";
	return "";
}

/** 给人看的出处：推断的分成“你确认过”和“待核实”两种。 */
export type ShownOrigin = OriginKind | "confirmed";

export function shownOrigin(memory: { origin?: OriginKind; confirmedAt?: string }): ShownOrigin | undefined {
	return memory.origin === "inferred" && memory.confirmedAt ? "confirmed" : memory.origin;
}

/** 推断的、用户还没确认过的记忆，要拿去问用户对不对。 */
export function needsReview(memory: { origin?: OriginKind; confirmedAt?: string; status: string }): boolean {
	return memory.status === "active" && memory.origin === "inferred" && !memory.confirmedAt;
}

/** 一条记忆的出处说法，待核实的写明。 */
export function memoryOriginLabel(memory: { origin?: OriginKind; confirmedAt?: string }): string {
	const shown = shownOrigin(memory);
	return shown === "inferred" ? "推断，待核实" : originLabel(shown);
}

interface Passage {
	text: string;
	url?: string;
}

function bestMatch(target: string, passages: Passage[], ownerName: string): { quote: string; url?: string } | undefined {
	const wanted = bigrams(target);
	let best: { score: number; quote: string; url?: string } | undefined;
	for (const passage of passages) {
		for (const sentence of passage.text.split(SENTENCE_END)) {
			// 整句和逗号隔开的小句都试一下：“我不喜欢喝茶了，改喝咖啡”里，“改喝咖啡”才是那句话。
			for (const piece of [sentence, ...sentence.split(CLAUSE_END)]) {
				const normalized = normalize(piece, ownerName);
				if (!normalized || NEGATION.test(normalized) !== NEGATION.test(target)) continue;
				const have = bigrams(normalized);
				const score = [...wanted].filter((pair) => have.has(pair)).length / wanted.size;
				if (score >= MATCH_THRESHOLD && (!best || score > best.score)) best = { score, quote: quoteOf(sentence), url: passage.url };
			}
		}
	}
	return best && { quote: best.quote, url: best.url };
}

function externalPassages(messages: AgentMessage[]): Passage[] {
	const passages: Passage[] = [];
	for (const message of messages) {
		if (message.role !== "toolResult") continue;
		for (const [, url, text] of textOf(message.content).matchAll(EXTERNAL_BLOCK)) passages.push({ text, url: url || undefined });
	}
	return passages;
}

/** 去掉名字、称呼、空白和标点，只比较意思所在的字。 */
function normalize(text: string, ownerName: string): string {
	let result = text.toLowerCase();
	for (const name of [ownerName.toLowerCase(), "用户", "我", "你"]) if (name) result = result.split(name).join("");
	return result.replace(/[\s\p{P}\p{S}]/gu, "");
}

function bigrams(text: string): Set<string> {
	const chars = [...text];
	const pairs = new Set<string>();
	for (let index = 0; index < chars.length - 1; index++) pairs.add(chars[index] + chars[index + 1]);
	return pairs;
}

function quoteOf(sentence: string): string {
	const clean = scrubText(sentence.replace(/\s+/g, " ").trim());
	return clean.length > MAX_QUOTE_LENGTH ? `${clean.slice(0, MAX_QUOTE_LENGTH)}……` : clean;
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((block: { type?: string; text?: string }) => (block.type === "text" ? (block.text ?? "") : "")).join("\n");
}
