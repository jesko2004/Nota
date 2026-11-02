import type { AgentSession, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { askChannel, type Channel, type ChannelReply, createToolConfirm, type ReplyFooter } from "./channel.ts";
import { createCitationFilter, formatCitations, resolveCitations, shownMemoryIds } from "./citations.ts";
import { runCommand } from "./commands.ts";
import { createConversation, type CutReason } from "./conversation.ts";
import { createExtractBeforeCompactExtension } from "./extensions/extract-before-compact.ts";
import type { ExtractionSummary, ExtractMemories } from "./memory/extraction.ts";
import type { MemoryRepository } from "./memory/repository.ts";
import type { ConfirmToolCall } from "./security/tiers.ts";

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
	extractMemories: ExtractMemories;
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

	// /undo 只改记忆文件，这段对话的上下文里还留着原话，模型和结束时的提炼都不知道它不算数了，所以要告诉它们。
	let undoneInConversation: string[] = [];
	let undoNotices: string[] = [];

	const hooks: SessionHooks = {
		confirm: createToolConfirm(() => activeChannel, options.confirmTimeoutMs),
		takeNotices: () => {
			const notices = undoNotices;
			undoNotices = [];
			return notices;
		},
		extraExtensions: [
			createExtractBeforeCompactExtension((messages, sessionId) =>
				extractMemories(messages, sessionId, undoneInConversation),
			),
		],
	};

	const createSession = async () => {
		const session = await options.createSession(hooks);
		session.subscribe((event) => {
			if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
				reply?.write(citationFilter.feed(event.assistantMessageEvent.delta));
			}
			if (event.type === "message_end" && event.message.role === "assistant") {
				reply?.write(citationFilter.flush());
				if (event.message.stopReason === "error") {
					const reason = event.message.errorMessage ?? "未知错误";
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
		const result = await conversation.exclusive(() =>
			runCommand(text, {
				memoriesDir,
				readMemories: () => memories.read(),
				confirm: async (question) => (await askChannel(channel, { question }, options.confirmTimeoutMs)) === "approved",
				onUndone(description) {
					undoneInConversation.push(description);
					undoNotices.push(`用户刚撤销了这次记忆变化：${description}。它已经不算数，这段对话里之前相关的话也不要再当成事实，以记忆库现在的内容为准。`);
				},
			}),
		);
		if (result) await channel.send(result);
	};

	const handleChat = async (text: string, channel: Channel) => {
		citationFilter = createCitationFilter();
		const current = channel.beginReply();
		reply = current;
		try {
			await conversation.send(text);
			reply = undefined;
			await current.end(await replyFooter());
		} catch (error) {
			reply = undefined;
			await current.end();
			throw error;
		}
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
				if (text.startsWith("/")) await handleCommand(text, channel);
				else await handleChat(text, channel);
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
				const memory = await conversation.exclusive(() => memories.invalidate(id, { reason: "用户点了作废" }));
				undoneInConversation.push(`作废 ${memory.id} 「${memory.content}」`);
				undoNotices.push(`用户刚作废了这条记忆：${memory.content}。它已经不算数，这段对话里之前相关的话也不要再当成事实，以记忆库现在的内容为准。`);
				await channel.send(`已作废：${memory.content}`);
			} catch (error) {
				await channel.send(`作废失败：${error instanceof Error ? error.message : String(error)}`);
			}
		},
		exclusive: (task) => conversation.exclusive(task),
		close: () => conversation.close(),
	};
}

function describeExtraction({ added, updated, invalidated }: ExtractionSummary): string {
	const parts = [
		added > 0 ? `新增 ${added} 条` : "",
		updated > 0 ? `更新 ${updated} 条` : "",
		invalidated > 0 ? `作废 ${invalidated} 条` : "",
	].filter(Boolean);
	return parts.length > 0 ? `记忆整理完了：${parts.join("，")}` : "整理完了，没有需要记的";
}
