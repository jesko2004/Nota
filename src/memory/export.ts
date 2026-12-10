import type { AboutProfile } from "./about.ts";
import type { LedgerEntry } from "./ledger.ts";
import { topMemories } from "./search.ts";
import type { Memory, MemoryType } from "./store.ts";

const TYPE_LABELS: Record<MemoryType, string> = { preference: "偏好", event: "事件", decision: "决定", fact: "事实", person: "人物" };

export interface ExportInput {
	about: AboutProfile;
	memories: Memory[];
	entries: LedgerEntry[];
	/** 导出的时间，ISO。 */
	now: string;
}

export interface ContextSnippetInput {
	about: AboutProfile;
	memories: Memory[];
	/** 最多列出多少条生效记忆，默认 16 条，方便直接粘贴给网页版 AI。 */
	limit?: number;
}

/**
 * 生成一段 10-20 行以内的个人背景上下文：
 * 既能一键复制粘贴给豆包、Kimi、ChatGPT 等不支持 MCP 的网页 AI，也用作 MCP 的 nota://about 资源内容。
 */
export function formatContextSnippet({ about, memories, limit = 16 }: ContextSnippetInput): string {
	const active = memories.filter((memory) => memory.status === "active");
	const top = topMemories(active, limit);
	const lines = ["以下是关于我的长期背景与偏好（来自 Nota 本地记忆库），回答我时请直接参考，不要凭空猜测：", "", `称呼：${about.name}`];
	if (about.fields.length > 0) {
		lines.push(`基本信息：${about.fields.map((field) => `${field.label}：${field.value}`).join("；")}`);
	}
	if (top.length === 0) {
		lines.push("", "（目前记忆库里还没有记录，可以在 Nota 里记几条偏好后再复制。）");
		return lines.join("\n");
	}
	lines.push("", `重点记忆（共 ${active.length} 条，以下列出最重要/最近的 ${top.length} 条）：`);
	for (const memory of top) {
		const tag = TYPE_LABELS[memory.type] ?? memory.type;
		const badge = snippetOriginTag(memory);
		lines.push(`- [${tag}] ${memory.content}${badge ? `（${badge}）` : ""}`);
	}
	return lines.join("\n");
}

function snippetOriginTag(memory: Memory): string {
	if (memory.origin === "said") return "亲口说";
	if (memory.origin === "inferred") return memory.confirmedAt ? "已确认" : "推断待核实";
	if (memory.origin === "external") return "来自网页";
	return "";
}

/**
 * 把记忆导出成一份人能读的 Markdown：基本信息、现在记得的（带出处）、已作废的（带原因）、修改记录。
 * 换了工具、想留个底，或者只是想从头看一遍，都用得上。
 */
export function formatExport({ about, memories, entries, now }: ExportInput): string {
	const active = memories.filter((memory) => memory.status === "active");
	const invalid = memories.filter((memory) => memory.status === "invalidated");
	const contentOf = new Map(memories.map((memory) => [memory.id, memory.content]));
	const lines = [
		`# ${about.name} 的记忆`,
		"",
		`导出于 ${localTime(now)}。助理记得的关于你的事、每条是怎么来的，以及每次修改，都在这里。`,
		"",
	];

	if (about.fields.length > 0) {
		lines.push("## 基本信息", "");
		for (const field of about.fields) lines.push(`- ${field.label}：${field.value}`);
		lines.push("");
	}

	lines.push(`## 现在记得的（${active.length} 条）`, "");
	lines.push(
		"出处：“亲口说”是你说过的原话；“推断”是助理从对话里推断的，“待核实”表示你还没确认过；“来自网页”是网页等外部资料里的说法。",
		"",
	);
	for (const [type, label] of Object.entries(TYPE_LABELS)) {
		const items = active.filter((memory) => memory.type === type);
		if (items.length === 0) continue;
		lines.push(`### ${label}`, "");
		for (const memory of items)
			lines.push(`- ${memory.content}（${[dateOf(memory.source), originNote(memory), memory.id].filter(Boolean).join("，")}）`);
		lines.push("");
	}

	if (invalid.length > 0) {
		lines.push(`## 已作废（${invalid.length} 条）`, "");
		for (const memory of invalid) {
			const notes = [
				memory.invalidatedAt ? `${memory.invalidatedAt} 作废` : "",
				memory.reason ? `原因：${memory.reason}` : "",
				memory.replacedBy ? `由“${contentOf.get(memory.replacedBy) ?? memory.replacedBy}”取代` : "",
				memory.id,
			].filter(Boolean);
			lines.push(`- ${memory.content}（${notes.join("，")}）`);
		}
		lines.push("");
	}

	if (entries.length > 0) {
		lines.push(`## 修改记录（${entries.length} 次，新的在前）`, "");
		for (const entry of entries) lines.push(`- ${localTime(entry.time)} ${entry.title}${entry.reverted ? "（后来撤销了）" : ""}`);
		lines.push("");
	}
	return lines.join("\n");
}

function originNote(memory: Memory): string {
	if (memory.origin === "said")
		return memory.quote ? `亲口说：“${memory.quote}”` : memory.source.startsWith("“关于我”页") ? "你在“关于我”里改的" : "亲口说";
	if (memory.origin === "external")
		return `来自网页${memory.originUrl ? ` ${memory.originUrl}` : ""}${memory.quote ? `：“${memory.quote}”` : ""}`;
	if (memory.origin === "inferred") return memory.confirmedAt ? `推断，你 ${memory.confirmedAt} 确认过` : "推断，待核实";
	return "";
}

function dateOf(source: string): string {
	const date = source.match(/\d{4}-\d{2}-\d{2}/)?.[0];
	return date ? `${date} 记` : "";
}

function localTime(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : date.toLocaleString("sv").slice(0, 16);
}
