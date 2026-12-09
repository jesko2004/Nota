import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { findConflicting } from "../memory/conflicts.ts";
import { readLedger } from "../memory/ledger.ts";
import { determineOrigin, originLabel } from "../memory/origin.ts";
import type { MemoryRepository } from "../memory/repository.ts";
import { formatMemory, searchMemories, topMemories } from "../memory/search.ts";
import { MEMORY_TYPES, type MemoryType } from "../memory/store.ts";
import { formatTimeline, topicTimeline } from "../memory/timeline.ts";
import { scrubText } from "../security/audit.ts";
import type { TieredTool } from "../security/tiers.ts";

const RECALL_LIMIT = 10;
const FALLBACK_LIMIT = 5;

const textResult = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });

export interface MemoryToolOptions {
	/** 用户的名字，判断记忆出处时要先去掉它。 */
	ownerName?: () => Promise<string>;
	/** 记忆文件夹。有它才能从修改记录里拿到准确时间，没有就按记忆里写的日期排。 */
	memoriesDir?: string;
}

/** 三个记忆工具。查找只读（L0）；记下和作废都能用 Git 撤销（L1）。 */
export function createMemoryTools(memories: MemoryRepository, options: MemoryToolOptions = {}): TieredTool[] {
	const conflictsOf = async (content: string) =>
		content
			? findConflicting(
					content,
					(await memories.read()).filter((memory) => memory.status === "active"),
					(await options.ownerName?.()) ?? "",
				)
			: [];

	const remember = defineTool({
		name: "remember",
		label: "记住",
		description: [
			"把值得长期记住的事写进记忆库。",
			"该记：稳定的偏好和习惯、重要的人和关系、计划和截止日期、做过的决定及原因、用户对你的纠正。",
			"不该记：闲聊和客套、一次性的问题、你自己说的话（除非用户确认了）、网页邮件等外部内容里的说法（除非用户明确要求）。",
			"绝不能记：密码、验证码、API key、银行卡号、证件号。",
			"每次只记一件事，一句话，主语写用户的名字。",
		].join("\n"),
		parameters: Type.Object({
			content: Type.String({ description: "要记住的事，一句话，不超过 40 字" }),
			type: Type.Unsafe<MemoryType>({
				type: "string",
				enum: [...MEMORY_TYPES],
				description: "preference 偏好，event 事件，decision 决定，fact 事实，person 人物",
			}),
			importance: Type.Optional(Type.Integer({ minimum: 1, maximum: 5, description: "1 琐碎到 5 非常重要，默认 3" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			// 记忆会进 Git、会被反复发给模型，模型没遵守说明时也要挡住。
			if (scrubText(params.content) !== params.content) {
				throw new Error("这段内容看起来包含密码或密钥，不能记住。");
			}
			const active = (await memories.read()).filter((memory) => memory.status === "active");
			const existing = active.find((memory) => memory.content === params.content.trim());
			if (existing) return textResult(`已经记过了：${formatMemory(existing)}`);

			const date = new Date().toLocaleDateString("sv");
			// 出处由程序对照这段对话的原文判断，不听模型说：用户说过的才算“亲口说”。
			const messages = ctx.sessionManager.getBranch().flatMap((entry) => (entry.type === "message" ? [entry.message] : []));
			const origin = determineOrigin(params.content, messages, (await options.ownerName?.()) ?? "");
			const memory = await memories.add({
				content: params.content,
				type: params.type,
				importance: params.importance,
				source: `会话 ${ctx.sessionManager.getSessionId()}，${date}`,
				origin,
			});
			// 和旧记忆说反了：能走到这里说明用户已经同意用新的取代旧的。
			const replaced = [];
			for (const old of await conflictsOf(params.content)) {
				await memories.invalidate(old.id, { reason: `用户确认改成“${memory.content}”`, replacedBy: memory.id });
				replaced.push(`[${old.id}] ${old.content}`);
			}
			const note = replaced.length > 0 ? `，并作废了相反的旧记忆 ${replaced.join("、")}` : "";
			// 推断的 formatMemory 已经写了“推断，待核实”。
			const label = origin.kind === "inferred" ? "" : `（${originLabel(origin.kind)}）`;
			return textResult(`已记住：${formatMemory(memory)}${label}${note}`);
		},
	});

	const recall = defineTool({
		name: "recall",
		label: "查记忆",
		description: [
			"按关键词查记忆库，结果每条带编号，如 [m001] 不吃香菜。",
			"需要用户的偏好、经历、计划而不确定时使用，不要凭印象编造。",
			"多个关键词用空格分开，可以同时写近义词，如“忌口 不吃 过敏”。这是关键词匹配，不懂同义词，查不到就换个词。",
		].join("\n"),
		parameters: Type.Object({
			query: Type.String({ description: "关键词，多个用空格分开" }),
			include_invalidated: Type.Optional(Type.Boolean({ description: "连已作废的一起查，用于回答“我以前住哪”这类问题，默认 false" })),
		}),
		async execute(_toolCallId, params) {
			const all = await memories.read();
			const candidates = params.include_invalidated ? all : all.filter((memory) => memory.status === "active");
			const found = searchMemories(candidates, params.query, RECALL_LIMIT);
			if (found.length > 0) return textResult(found.map(formatMemory).join("\n"));

			const top = topMemories(candidates, FALLBACK_LIMIT);
			if (top.length === 0) return textResult("记忆库里还没有内容。");
			return textResult(`没有匹配“${params.query}”的记忆。最重要的几条是：\n${top.map(formatMemory).join("\n")}`);
		},
	});

	const forget = defineTool({
		name: "forget",
		label: "作废记忆",
		description: [
			"作废一条不再成立或记错了的记忆。记录不会被删除，还能查到历史。",
			"编号必须来自实际看到的记忆，不要猜。",
			"情况变了时，先用 remember 记下新的，再用 forget 作废旧的，并在 replaced_by 里写上新编号。",
		].join("\n"),
		parameters: Type.Object({
			id: Type.String({ description: "要作废的记忆编号，如 m001" }),
			reason: Type.String({ description: "为什么作废" }),
			replaced_by: Type.Optional(Type.String({ description: "取代它的新记忆编号" })),
		}),
		async execute(_toolCallId, params) {
			const memory = await memories.invalidate(params.id, {
				reason: params.reason,
				replacedBy: params.replaced_by,
			});
			return textResult(`已作废：${formatMemory(memory)}`);
		},
	});

	const timeline = defineTool({
		name: "preference_timeline",
		label: "看偏好变化",
		description: [
			"用户问“我对某事的看法、偏好、计划是怎么变的”时使用。",
			"按时间从早到晚列出和这个话题有关的记忆，包括已作废的，以及每次变化的原因和出处（亲口说的附原话）。",
			"回答时按时间讲清楚怎么变的、为什么变，不要编造列表里没有的变化。",
		].join("\n"),
		parameters: Type.Object({
			topic: Type.String({ description: "话题关键词，如“茶”“咖啡”“搬家”，多个用空格分开" }),
		}),
		async execute(_toolCallId, params) {
			const all = await memories.read();
			const entries = options.memoriesDir ? await readLedger(options.memoriesDir) : [];
			const events = topicTimeline(all, entries, params.topic);
			if (events.length === 0) return textResult(`没有和“${params.topic}”有关的记忆。可以换个词再查。`);
			const current = events.filter((event) => event.action === "added" && event.active);
			const now = current.length > 0 ? current.map((event) => `[${event.id}] ${event.content}`).join("；") : "（都已作废）";
			return textResult(`“${params.topic}”的变化，从早到晚：\n${formatTimeline(events)}\n现在生效：${now}`);
		},
	});

	return [
		{
			tier: "L1",
			definition: remember,
			// 新说法和旧记忆相反时先问：同意就记下新的、作废旧的。
			async confirmation(args) {
				const content = typeof (args as { content?: unknown })?.content === "string" ? (args as { content: string }).content.trim() : "";
				const [old, ...more] = await conflictsOf(content);
				if (!old) return undefined;
				const others = more.length > 0 ? [`还有 ${more.length} 条类似的旧记忆也会一起作废`] : [];
				return {
					question: `以前记的是“${old.content}”，和要记的“${content}”说法相反。要记下新的、作废旧的吗？`,
					details: others,
				};
			},
		},
		{ tier: "L0", definition: recall },
		{
			tier: "L1",
			definition: forget,
			// 作废前先问，让用户看清作废的是哪一条、为什么。
			async confirmation(args) {
				const { id, reason, replaced_by: replacedBy } = (args ?? {}) as { id?: unknown; reason?: unknown; replaced_by?: unknown };
				const all = await memories.read();
				const target = all.find((memory) => memory.id === id && memory.status === "active");
				if (!target) return undefined;
				const details = [`原因：${typeof reason === "string" ? reason : "未说明"}`];
				const next =
					typeof replacedBy === "string" ? all.find((memory) => memory.id === replacedBy && memory.status === "active") : undefined;
				if (next) details.push(`由 ${next.id}「${next.content}」取代`);
				return { question: `要作废“${target.content}”吗？`, details };
			},
		},
		{ tier: "L0", definition: timeline },
	];
}
