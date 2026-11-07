import { join } from "node:path";
import type { AgentSession, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { askChannel, type Channel, type ChannelReply, createToolConfirm, type ReplyFooter } from "./channel.ts";
import { type Citation, createCitationFilter, formatCitations, resolveCitations, shownMemoryIds } from "./citations.ts";
import { runCommand } from "./commands.ts";
import { type CutReason, createConversation } from "./conversation.ts";
import { findLastTurn, matchCorrection, recordCorrection } from "./correction.ts";
import { createExtractBeforeCompactExtension } from "./extensions/extract-before-compact.ts";
import { unbackedClaims } from "./honesty.ts";
import type { ExtractionSummary, ExtractMemories } from "./memory/extraction.ts";
import { describeMemoryChange, memoryChangesBetween, memoryHead, undoMemoryChange } from "./memory/history.ts";
import {
	applyProfileChange,
	currentProfileValue,
	profileLabel,
	savePendingSuggestions,
	takePendingSuggestions,
} from "./memory/profile-suggestions.ts";
import type { MemoryRepository } from "./memory/repository.ts";
import type { ConfirmToolCall } from "./security/tiers.ts";
import { addUsage, emptyUsage, formatUsd, readDailyUsage, recordUsage, type TokenUsage, usageReport } from "./usage.ts";

const PREVIEW_LENGTH = 80;
const QUESTION_PREVIEW_LENGTH = 30;

export interface SessionHooks {
	confirm: ConfirmToolCall;
	takeNotices: () => string[];
	extraExtensions: ExtensionFactory[];
}

export interface AssistantOptions {
	/** 按这些钩子创建一个会话。 */
	createSession: (hooks: SessionHooks) => Promise<AgentSession>;
	memories: MemoryRepository;
	memoriesDir: string;
	logsDir: string;
	dailyCutHour: number;
	/** 每天最多花多少美元，到了就暂停回答。不设或为 0 时不限制。 */
	dailyBudgetUsd?: number;
	/** /status 显示的运行状况。 */
	statusReport?: () => Promise<string>;
	/** 取走后台要告诉用户的事，比如备份失败。用户下次说话时告诉他们，只说一次。 */
	takeAlerts?: () => string[];
	extractMemories: ExtractMemories;
	/** 用户画像文件。有的话，整理记忆时提出的画像修改会先问用户，同意了才写进去。 */
	profilePath?: string;
	confirmTimeoutMs?: number;
	now?: () => number;
}

export interface Assistant {
	/** 处理用户的一句话，回复发回 channel。渠道收到消息后调用它。 */
	handleMessage(text: string, channel: Channel): Promise<void>;
	/** 作废一条记忆，用于渠道上的“作废”按钮。结果发回 channel。 */
	forgetMemory(id: string, channel: Channel): Promise<void>;
	/** 排队执行一件事，不和对话同时进行。比如备份不能和正在写记忆的提炼同时跑。 */
	exclusive<T>(task: () => Promise<T>): Promise<T>;
	/** 结束当前对话并收尾。 */
	close(): Promise<void>;
}

/** 助理的核心：对话、记忆、命令和确认都在这里，和具体渠道无关。 */
export async function createAssistant(options: AssistantOptions): Promise<Assistant> {
	const { memories, memoriesDir, extractMemories } = options;

	// 最近说话的渠道：回复、确认和自动切分的通知都发到这里。
	let activeChannel: Channel | undefined;
	let currentSession: AgentSession | undefined;
	let reply: ChannelReply | undefined;
	let citationFilter = createCitationFilter();
	// 每一轮依据了哪些记忆、改过哪些记忆，撤回时要用。按这一轮用户消息在会话树里的位置记。
	const turnRecords = new Map<string, { citations: Citation[]; from?: string; to?: string }>();
	// 这一轮的用量：一轮可能调用模型好几次。
	// 这一轮说了什么、哪些工具真的成功了，用来核对“说记下了却没记”。
	let turn: { usage: TokenUsage; tools: string[]; succeeded: string[]; text: string; model?: string; error?: string } | undefined;
	const now = () => options.now?.() ?? Date.now();
	const budget = options.dailyBudgetUsd ?? 0;
	const pendingProfileFile = join(options.logsDir, "profile-suggestions.json");

	// /undo 只改记忆文件，这段对话的上下文里还留着原话，模型和结束时的提炼都不知道它不算数了，所以要告诉它们。
	let undoneInConversation: string[] = [];
	let undoNotices: string[] = [];

	const askToolCall = createToolConfirm(() => activeChannel, options.confirmTimeoutMs);
	const hooks: SessionHooks = {
		// 用户拒绝写入的内容，对话结束整理记忆时也不能再写进去，否则拒绝等于没拒绝。
		confirm: async (call) => {
			const answer = await askToolCall(call);
			const content = (call.args as { content?: unknown } | undefined)?.content;
			if (answer !== "approved" && typeof content === "string") undoneInConversation.push(`用户拒绝了 ${call.name} 「${content}」`);
			return answer;
		},
		takeNotices: () => {
			const notices = undoNotices;
			undoNotices = [];
			return notices;
		},
		extraExtensions: [
			createExtractBeforeCompactExtension((messages, sessionId) => extractMemories(messages, sessionId, undoneInConversation)),
		],
	};

	const createSession = async () => {
		const session = await options.createSession(hooks);
		session.subscribe((event) => {
			if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
				reply?.write(citationFilter.feed(event.assistantMessageEvent.delta));
				if (turn) turn.text += event.assistantMessageEvent.delta;
			}
			if (event.type === "tool_execution_start") turn?.tools.push(event.toolName);
			// 被拦下、被拒绝和出错的调用都是 isError，不算成功。
			if (event.type === "tool_execution_end" && !event.isError) turn?.succeeded.push(event.toolName);
			if (event.type === "message_end" && event.message.role === "assistant") {
				reply?.write(citationFilter.flush());
				if (turn) {
					addUsage(turn.usage, event.message.usage);
					turn.model = event.message.model;
				}
				if (event.message.stopReason === "error") {
					const reason = event.message.errorMessage ?? "未知错误";
					if (turn) turn.error = reason;
					void activeChannel?.send(`模型调用失败：${reason}。请检查网络和账户余额。`);
				}
			}
		});
		currentSession = session;
		return session;
	};

	const onSessionEnd = async (messages: Parameters<ExtractMemories>[0], reason: CutReason, sessionId: string) => {
		// 每日切分在后台发生，整理完说一句就够；手动切分和退出时用户在等，先说一声。
		if (reason !== "daily") await activeChannel?.send("（正在整理这段对话的记忆……）");
		const summary = await extractMemories(messages, sessionId, undoneInConversation);
		// 整理记忆可能发生在退出时或半夜，用户不在，先存起来，等用户下次说话再问。
		if (options.profilePath && summary?.profileSuggestions) await savePendingSuggestions(pendingProfileFile, summary.profileSuggestions);
		undoneInConversation = [];
		undoNotices = [];
		if (reason === "daily") {
			await activeChannel?.send(`（到了每日切分时间，已开始新对话。${summary ? describeExtraction(summary) : ""}）`);
		} else if (summary) {
			await activeChannel?.send(`（${describeExtraction(summary)}）`);
		}
		return summary;
	};

	const conversation = await createConversation({
		createSession,
		logsDir: options.logsDir,
		dailyCutHour: options.dailyCutHour,
		now: options.now,
		onSessionEnd,
	});

	const handleCommand = async (text: string, channel: Channel) => {
		if (text === "/new") {
			await channel.send((await conversation.cut("manual")) ? "已开始新对话。" : "现在就是新对话。");
			return;
		}
		if (text === "/back" || text.startsWith("/back ")) {
			const note = text.slice("/back".length).trim();
			// 用户明确发了命令，不用再问。说“错了”可能是在聊天，才需要确认。
			const result = await retractLastAnswer(note, channel, { confirm: false });
			if (result === "nothing") await channel.send("没有可以撤回的回答。");
			if (note && result !== "nothing") await handleChat(note, channel);
			return;
		}
		const result = await conversation.exclusive(() =>
			runCommand(text, {
				memoriesDir,
				usageReport: () => usageReport(options.logsDir, budget, now()),
				statusReport: options.statusReport ?? (async () => "查不到运行状况。"),
				readMemories: () => memories.read(),
				confirm: async (question) => (await askChannel(channel, { question }, options.confirmTimeoutMs)) === "approved",
				onUndone(description) {
					undoneInConversation.push(description);
					undoNotices.push(
						`用户刚撤销了这次记忆变化：${description}。它已经不算数，这段对话里之前相关的话也不要再当成事实，以记忆库现在的内容为准。`,
					);
				},
			}),
		);
		if (result) await channel.send(result);
	};

	const handleChat = async (text: string, channel: Channel) => {
		if (budget > 0) {
			const { cost } = await readDailyUsage(options.logsDir, now());
			if (cost >= budget) {
				await channel.send(
					`今天的花费约 ${formatUsd(cost)}，已到每日预算 ${formatUsd(budget)}，暂停回答，明天 0 点恢复。想提前恢复，调高 PA_DAILY_BUDGET_USD 再重启。`,
				);
				return;
			}
		}
		citationFilter = createCitationFilter();
		const current = channel.beginReply();
		reply = current;
		const stats = {
			usage: emptyUsage(),
			tools: [] as string[],
			succeeded: [] as string[],
			text: "",
			model: undefined as string | undefined,
			error: undefined as string | undefined,
		};
		turn = stats;
		const startedAt = Date.now();
		const from = await memoryHead(memoriesDir);
		try {
			await conversation.send(text);
			reply = undefined;
			const footer = await replyFooter();
			const last = currentSession && findLastTurn(currentSession);
			if (last) turnRecords.set(last.userEntryId, { citations: footer?.citations ?? [], from, to: await memoryHead(memoriesDir) });
			await current.end(footer);
			for (const warning of unbackedClaims(stats.text, stats.succeeded)) await channel.send(warning);
		} catch (error) {
			reply = undefined;
			stats.error = error instanceof Error ? error.message : String(error);
			await current.end();
			throw error;
		} finally {
			turn = undefined;
			await recordUsage(
				options.logsDir,
				{
					kind: "chat",
					session: currentSession?.sessionId,
					model: stats.model,
					...stats.usage,
					durationMs: Date.now() - startedAt,
					tools: stats.tools,
					error: stats.error,
				},
				now(),
			);
		}
	};

	/** 作废一条记忆，并让这段对话和结束时的提炼都知道它不算数了。 */
	const voidMemory = async (id: string, reason: string) => {
		const memory = await conversation.exclusive(() => memories.invalidate(id, { reason }));
		undoneInConversation.push(`作废 ${memory.id} 「${memory.content}」`);
		undoNotices.push(
			`用户刚作废了这条记忆：${memory.content}。它已经不算数，这段对话里之前相关的话也不要再当成事实，以记忆库现在的内容为准。`,
		);
		return memory;
	};

	/**
	 * 撤回上一条回答：发出去的消息收不回，但可以把对话退回到它之前，让它不再影响后面，结束时也不会被提炼。
	 * 没有可撤回的回答时返回 "nothing"，用户不同意时返回 "declined"。
	 */
	const retractLastAnswer = async (
		note: string,
		channel: Channel,
		{ confirm }: { confirm: boolean },
	): Promise<"nothing" | "declined" | "retracted"> => {
		const session = currentSession;
		const last = session && findLastTurn(session);
		if (!session || !last) return "nothing";
		const ask = (question: string, details?: string[]) => askChannel(channel, { question, details }, options.confirmTimeoutMs);

		const shown = last.answer.replace(/\n*依据[:：].*$/s, "");
		const preview = shown.length > PREVIEW_LENGTH ? `${shown.slice(0, PREVIEW_LENGTH)}……` : shown;
		const record = turnRecords.get(last.userEntryId);
		const changes = record?.from && record.to ? await memoryChangesBetween(memoriesDir, record.from, record.to) : [];
		const descriptions = changes.map((change) => describeMemoryChange(change.subject));
		const details = [preview, ...descriptions.map((description) => `这一轮的记忆变化也会撤销：${description}`)];
		if (confirm && (await ask("要撤回上一条回答吗？撤回后它不再影响后面的对话。", details)) !== "approved") return "declined";

		// 对话退回去了，这一轮改的记忆也要退回去，否则对话和记忆会对不上。
		await conversation.exclusive(async () => {
			for (const change of changes) await undoMemoryChange(memoriesDir, change);
			await session.navigateTree(last.userEntryId);
		});
		undoneInConversation.push(...descriptions);
		turnRecords.delete(last.userEntryId);

		// 回答错了不一定是记忆错了，每条都问一下，不替用户决定。
		const invalidated: string[] = [];
		const active = (await memories.read()).filter((memory) => memory.status === "active");
		for (const citation of confirm ? (record?.citations ?? []) : []) {
			const memory = active.find((item) => item.id === citation.memoryId);
			if (!memory) continue;
			if ((await ask(`这条回答依据了“${memory.content}”，这条记忆也错了吗？`)) !== "approved") continue;
			await voidMemory(memory.id, "用户说依据它的回答错了");
			invalidated.push(memory.id);
		}

		await recordCorrection(
			options.logsDir,
			{ session: session.sessionId, question: last.question, answer: last.answer, note: note || undefined, invalidated },
			now(),
		);
		const question =
			last.question.length > QUESTION_PREVIEW_LENGTH ? `${last.question.slice(0, QUESTION_PREVIEW_LENGTH)}……` : last.question;
		const memoryNote = descriptions.length > 0 ? `这一轮的记忆变化也撤销了：${descriptions.join("；")}` : "";
		await channel.send(`已撤回上一条回答（你问的是“${question}”）。${memoryNote}`);
		return "retracted";
	};

	const handleText = async (text: string, channel: Channel) => {
		const correction = matchCorrection(text);
		if (!correction) return handleChat(text, channel);
		const result = await retractLastAnswer(correction.note, channel, { confirm: true });
		if (result === "nothing") return handleChat(text, channel);
		// 用户顺带说了对的是什么，接着回答，也会被提炼记住。
		// 没说的话就到此为止：用户刚拒绝撤回，“说错了”再交给模型，它可能自己去作废记忆。实测确实会。
		if (correction.note) await handleChat(correction.note, channel);
	};

	/** 一项项问用户要不要改画像。没回应的留到下次再问，拒绝的就不再问。 */
	const offerProfileChanges = async (channel: Channel) => {
		const profilePath = options.profilePath;
		if (!profilePath) return;
		const pending = await takePendingSuggestions(pendingProfileFile);
		const later = [];
		for (const suggestion of pending) {
			const current = await currentProfileValue(profilePath, suggestion.path).catch(() => undefined);
			// 已经是这个值，或者这一项不是文字（比如列表），就不问了。
			if (current === undefined || current === suggestion.value) continue;
			const label = profileLabel(suggestion.path);
			const details = [`现在是：${current || "（空）"}`, ...(suggestion.reason ? [`原因：${suggestion.reason}`] : [])];
			const answer = await askChannel(
				channel,
				{ question: `要把画像里的“${label}”改成“${suggestion.value}”吗？`, details },
				options.confirmTimeoutMs,
			);
			if (answer === "timeout") later.push(suggestion);
			if (answer !== "approved") continue;
			await conversation.exclusive(() => applyProfileChange(profilePath, suggestion));
			await channel.send(`已更新画像：${label}改为“${suggestion.value}”。不对的话发 /undo。`);
		}
		await savePendingSuggestions(pendingProfileFile, later);
	};

	/** 去掉编造的编号，把“依据”换成人能看懂的写法。 */
	const replyFooter = async (): Promise<ReplyFooter | undefined> => {
		const tokens = citationFilter.citations();
		if (tokens.length === 0 || !currentSession) return undefined;
		const citations = resolveCitations(tokens, await memories.read(), shownMemoryIds(currentSession.state.messages));
		return citations.length > 0 ? { text: formatCitations(citations), citations } : undefined;
	};

	return {
		async handleMessage(rawText, channel) {
			const text = rawText.trim();
			if (!text) return;
			activeChannel = channel;
			try {
				for (const alert of options.takeAlerts?.() ?? []) await channel.send(alert);
				if (text.startsWith("/")) await handleCommand(text, channel);
				else await handleText(text, channel);
				// 回答完再问，不让用户的这句话等着。
				await offerProfileChanges(channel);
			} catch (error) {
				await channel.send(`出错了：${error instanceof Error ? error.message : String(error)}`);
			}
		},
		async forgetMemory(id, channel) {
			activeChannel = channel;
			try {
				const target = (await memories.read()).find((item) => item.id === id);
				if (!target) throw new Error(`找不到记忆 ${id}`);
				if (target.status === "invalidated") {
					await channel.send(`这条记忆已经作废了：${target.content}`);
					return;
				}
				const answer = await askChannel(channel, { question: `要作废“${target.content}”吗？` }, options.confirmTimeoutMs);
				if (answer !== "approved") return;
				const memory = await voidMemory(id, "用户点了作废");
				await channel.send(`已作废：${memory.content}`);
			} catch (error) {
				await channel.send(`作废失败：${error instanceof Error ? error.message : String(error)}`);
			}
		},
		exclusive: (task) => conversation.exclusive(task),
		close: () => conversation.close(),
	};
}

function describeExtraction({ added, updated, invalidated, profileSuggestions }: ExtractionSummary): string {
	const parts = [
		added > 0 ? `新增 ${added} 条` : "",
		updated > 0 ? `更新 ${updated} 条` : "",
		invalidated > 0 ? `作废 ${invalidated} 条` : "",
	].filter(Boolean);
	const summary = parts.length > 0 ? `记忆整理完了：${parts.join("，")}` : "整理完了，没有需要记的";
	const count = profileSuggestions?.length ?? 0;
	return count > 0 ? `${summary}。另有 ${count} 条画像修改等你确认` : summary;
}
