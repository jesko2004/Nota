import { join } from "node:path";
import type { AgentSession, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { askChannel, type Channel, type ChannelReply, createToolConfirm, type ReplyFooter } from "./channel.ts";
import { createCitationFilter, formatCitations, resolveCitations, shownMemoryIds } from "./citations.ts";
import { runCommand } from "./commands.ts";
import { type CutReason, createConversation } from "./conversation.ts";
import { createExtractBeforeCompactExtension } from "./extensions/extract-before-compact.ts";
import { INCOGNITO_NOTICE } from "./extensions/incognito.ts";
import { unbackedClaims } from "./honesty.ts";
import { findLastTurn } from "./last-turn.ts";
import { type AboutProfile, readAboutProfile } from "./memory/about.ts";
import {
	applyConflict,
	DECLINED_CONFLICTS_FILE,
	declinedKey,
	describeConflict,
	PENDING_CONFLICTS_FILE,
	type PendingConflict,
	readDeclined,
	recordDeclined,
	savePendingConflicts,
	takePendingConflicts,
} from "./memory/conflicts.ts";
import { formatContextSnippet, formatExport } from "./memory/export.ts";
import type { ExtractionSummary, ExtractMemories } from "./memory/extraction.ts";
import { describeMemoryChange, memoryChangesBetween, memoryHead, undoMemoryChange } from "./memory/history.ts";
import { type ImportItemInput, normalizeForDedupe, sanitizeSourceLabel } from "./memory/import.ts";
import { type LedgerEntry, readLedger, undoLedgerEntry } from "./memory/ledger.ts";
import { needsReview } from "./memory/origin.ts";
import {
	applyProfileChange,
	currentProfileValue,
	profileLabel,
	savePendingSuggestions,
	takePendingSuggestions,
} from "./memory/profile-suggestions.ts";
import type { MemoryRepository } from "./memory/repository.ts";
import { MEMORY_TYPES, type Memory, type MemoryType } from "./memory/store.ts";
import { changedGroups, type TimelineEvent, type TimelineGroup, topicTimeline } from "./memory/timeline.ts";
import { explainFailure } from "./model-errors.ts";
import { scrubText } from "./security/audit.ts";
import type { ConfirmToolCall } from "./security/tiers.ts";
import { addUsage, emptyUsage, formatUsd, readDailyUsage, recordUsage, type TokenUsage, usageReport } from "./usage.ts";

const QUESTION_PREVIEW_LENGTH = 30;
const MAX_EDIT_LENGTH = 100;

export interface SessionHooks {
	confirm: ConfirmToolCall;
	takeNotices: () => string[];
	extraExtensions: ExtensionFactory[];
	/** 不记模式的会话：只放在内存里，会改记忆的工具一律拦下。 */
	incognito: boolean;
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
	/** 是否已经配置好可用的大模型。为 false 时进入“记忆底座模式”，照常管理记忆和 MCP，暂不发对话请求。 */
	hasModel?: () => boolean;
	confirmTimeoutMs?: number;
	now?: () => number;
}

export interface Assistant {
	/** 是否已配置模型 key、可以进行内置对话。 */
	isChatReady(): boolean;
	/** 处理用户的一句话，回复发回 channel。渠道收到消息后调用它。 */
	handleMessage(text: string, channel: Channel): Promise<void>;
	/** 停止正在写的回答，正在问的问题也收起。没有在回答时返回 false。 */
	stop(): Promise<boolean>;
	/**
	 * 开关不记模式。打开时先把之前的对话照常整理进记忆，之后的对话不进记忆、不存聊天记录；
	 * 关掉时不记模式的那段整个丢弃。结果发回 channel。
	 */
	setIncognito(on: boolean, channel: Channel): Promise<void>;
	/** 不记模式是不是开着。 */
	isIncognito(): boolean;
	/** 作废一条记忆，用于渠道上的“作废”按钮。结果发回 channel。 */
	forgetMemory(id: string, channel: Channel): Promise<void>;
	/** 记忆账本：全部记忆（包括已作废的）、修改记录，和“关于我”页最上面的基本信息。 */
	ledger(): Promise<{ memories: Memory[]; entries: LedgerEntry[]; about?: AboutProfile }>;
	/** 偏好变化：带话题时是这个话题从早到晚的变化；不带时是最近有过变化的几串。 */
	timeline(topic?: string): Promise<{ events?: TimelineEvent[]; groups?: TimelineGroup[] }>;
	/** 在账本里撤销某一次修改。返回要告诉用户的话；撤销不了时抛错说明原因。 */
	undoChange(sha: string): Promise<string>;
	/** 在账本里作废一条记忆。页面上已经问过用户，这里不再问。 */
	invalidateMemory(id: string): Promise<string>;
	/** 用户在“关于我”里手动记一条新记忆：标为亲口说，立即可被其他 AI 读到。 */
	addMemory(content: string, type: MemoryType): Promise<string>;
	/** 从其他 Agent 旧记忆文件勾选导入多条记忆（只读来源、自动去重与脱敏、单次原子 Git 提交可一键撤销）。 */
	importMemories(items: ImportItemInput[]): Promise<{ added: number; skipped: number; importedContents?: string[]; message: string }>;
	/** 用户在“关于我”里改了一条记忆：记下新的写法，旧的作废并写明被它取代。返回要告诉用户的话。 */
	editMemory(id: string, content: string): Promise<string>;
	/** 用户说一条推断的记忆对不对：对就算确认过，不对就作废。 */
	reviewMemory(id: string, correct: boolean): Promise<string>;
	/** 把记忆导出成一份人能读的 Markdown。 */
	exportMemories(): Promise<string>;
	/** 生成一段可直接复制粘贴给网页 AI（豆包、Kimi、ChatGPT 等）的个人背景摘要。 */
	contextSnippet(): Promise<string>;
	/** 排队执行一件事，不和对话同时进行。比如备份不能和正在写记忆的提炼同时跑。 */
	exclusive<T>(task: () => Promise<T>): Promise<T>;
	/** 结束当前对话并收尾。 */
	close(): Promise<void>;
}

/** 助理的核心：对话、记忆、命令和确认都在这里，和具体渠道无关。 */
export async function createAssistant(options: AssistantOptions): Promise<Assistant> {
	const { memories, memoriesDir, extractMemories } = options;
	const hasModel = options.hasModel ?? (() => true);

	// 最近说话的渠道：回复、确认和自动切分的通知都发到这里。
	let activeChannel: Channel | undefined;
	let currentSession: AgentSession | undefined;
	let reply: ChannelReply | undefined;
	let citationFilter = createCitationFilter();
	// 每一轮改过哪些记忆，撤回时要用。按这一轮用户消息在会话树里的位置记。
	const turnRecords = new Map<string, { from?: string; to?: string }>();
	// 这一轮的用量：一轮可能调用模型好几次。
	// 这一轮说了什么、哪些工具真的成功了，用来核对“说记下了却没记”。
	// stop 是这一轮的停止开关，用户点了停止就触发。
	let turn:
		| { usage: TokenUsage; tools: string[]; succeeded: string[]; text: string; model?: string; error?: string; stop: AbortController }
		| undefined;
	const now = () => options.now?.() ?? Date.now();
	const budget = options.dailyBudgetUsd ?? 0;
	const pendingProfileFile = join(options.logsDir, "profile-suggestions.json");
	const pendingConflictFile = join(options.logsDir, PENDING_CONFLICTS_FILE);
	const declinedConflictFile = join(options.logsDir, DECLINED_CONFLICTS_FILE);

	// /undo 只改记忆文件，这段对话的上下文里还留着原话，模型和结束时的提炼都不知道它不算数了，所以要告诉它们。
	let undoneInConversation: string[] = [];
	let undoNotices: string[] = [];
	// 用户没回答问题就去做别的了：这段对话里先不再问待确认的事，下段对话再问。
	let holdQuestions = false;

	const askToolCall = createToolConfirm(
		() => activeChannel,
		options.confirmTimeoutMs,
		() => turn?.stop.signal,
	);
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
		incognito: false,
	};
	// 不记模式的会话：压缩前不提炼，每轮提醒模型记不下。
	const incognitoHooks: SessionHooks = {
		...hooks,
		takeNotices: () => [INCOGNITO_NOTICE, ...hooks.takeNotices()],
		extraExtensions: [],
		incognito: true,
	};
	// 用户想要的模式。开关时换一个新会话，新会话按它来建。
	let incognitoWanted = false;
	const incognitoSessions = new Set<string>();

	const createSession = async () => {
		const incognito = incognitoWanted;
		const session = await options.createSession(incognito ? incognitoHooks : hooks);
		if (incognito) incognitoSessions.add(session.sessionId);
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
				// 先只记下来：Pi 遇到临时错误会自动重试，重试成功就不该报错。整轮结束还失败才告诉用户。
				if (event.message.stopReason === "error" && turn) turn.error = event.message.errorMessage ?? "未知错误";
			}
			if (event.type === "auto_retry_start" && event.attempt === 1) {
				void activeChannel?.send("（模型那边暂时出错，正在自动重试）");
			}
			if (event.type === "auto_retry_end" && event.success && turn) turn.error = undefined;
		});
		currentSession = session;
		return session;
	};

	const onSessionEnd = async (messages: Parameters<ExtractMemories>[0], reason: CutReason, sessionId: string) => {
		// 不记模式的对话不提炼，直接丢掉。
		if (incognitoSessions.delete(sessionId)) {
			undoneInConversation = [];
			holdQuestions = false;
			undoNotices = [];
			if (reason === "daily") await activeChannel?.send("（到了每日切分时间，已开始新对话。不记模式还开着，刚才那段没有记。）");
			else if (reason === "manual") await activeChannel?.send("（不记模式的这段对话已丢弃，没有记进记忆。）");
			return undefined;
		}
		// 每日切分在后台发生，整理完说一句就够；手动切分和退出时用户在等，先说一声。
		if (reason !== "daily") await activeChannel?.send("（正在整理这段对话的记忆……）");
		const summary = await extractMemories(messages, sessionId, undoneInConversation);
		// 整理记忆可能发生在退出时或半夜，用户不在，先存起来，等用户下次说话再问。
		if (options.profilePath && summary?.profileSuggestions) await savePendingSuggestions(pendingProfileFile, summary.profileSuggestions);
		if (summary?.conflicts) {
			const declined = await readDeclined(declinedConflictFile);
			await savePendingConflicts(
				pendingConflictFile,
				summary.conflicts.filter((conflict) => !declined.has(declinedKey(conflict))),
			);
		}
		undoneInConversation = [];
		holdQuestions = false;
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
		lazySession: options.hasModel !== undefined,
	});

	const switchIncognito = async (on: boolean, channel: Channel) => {
		activeChannel = channel;
		if (on === incognitoWanted) return false;
		incognitoWanted = on;
		// 换一个新会话：之前那段照常整理（不记模式的那段直接丢弃），新会话按新的模式建。
		await conversation.cut("manual", true);
		if (on) await channel.send("（不记模式已打开：接下来的对话不进记忆，也不存聊天记录。关掉时整段丢弃。）");
		else await channel.send("（不记模式已关掉，之后的对话照常记。）");
		return true;
	};

	const handleCommand = async (text: string, channel: Channel) => {
		if (text === "/new") {
			if (!hasModel()) {
				await channel.send("当前处于记忆底座模式，配置模型 key 后即可开启内置对话。");
				return;
			}
			await channel.send((await conversation.cut("manual")) ? "已开始新对话。" : "现在就是新对话。");
			return;
		}
		if (text === "/stop") {
			if (!(await stopTurn())) await channel.send("现在没有正在写的回答。");
			return;
		}
		if (text === "/incognito" || text.startsWith("/incognito ")) {
			if (!hasModel()) {
				await channel.send("当前处于记忆底座模式，配置模型 key 后即可使用不记模式。");
				return;
			}
			const arg = text.slice("/incognito".length).trim().toLowerCase();
			let target: boolean | undefined;
			if (!arg) target = !incognitoWanted;
			else if (arg === "on" || arg === "开") target = true;
			else if (arg === "off" || arg === "关") target = false;
			if (target === undefined) {
				await channel.send("用法：/incognito（切换）、/incognito on 或 /incognito off。");
				return;
			}
			if (!(await switchIncognito(target, channel))) {
				await channel.send(target ? "不记模式已经开着。" : "不记模式本来就没开。");
			}
			return;
		}
		if (text === "/back" || text.startsWith("/back ")) {
			if (!hasModel()) {
				await channel.send("当前处于记忆底座模式，没有可以撤回的回答。");
				return;
			}
			const note = text.slice("/back".length).trim();
			// 用户明确发了命令，不用再问。
			const result = await retractLastAnswer(channel);
			if (!result) await channel.send("没有可以撤回的回答。");
			else if (note) await handleChat(note, channel);
			return;
		}
		const result = await conversation.exclusive(() =>
			runCommand(text, {
				memoriesDir,
				// 运行状况和花费合在一个指令里，少记一个。
				statusReport: async () =>
					[(await options.statusReport?.()) ?? "查不到运行状况。", await usageReport(options.logsDir, budget, now())].join("\n\n"),
				readMemories: () => memories.read(),
				confirm: async (question) => (await askChannel(channel, { question }, options.confirmTimeoutMs)) === "approved",
				onUndone: noteUndone,
			}),
		);
		if (result) await channel.send(result);
	};

	const handleChat = async (text: string, channel: Channel) => {
		if (!hasModel()) {
			await channel.send(
				"当前处于记忆底座模式，还没有配置模型 key。可以先用“接入 AI”把 Claude Code / Codex / Cursor 接进来，或在页面上配置模型 key 开启内置对话。",
			);
			return;
		}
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
			stop: new AbortController(),
		};
		turn = stats;
		const startedAt = Date.now();
		const from = await memoryHead(memoriesDir);
		try {
			await conversation.send(text);
			reply = undefined;
			const stopped = stats.stop.signal.aborted;
			if (stats.error && !stopped) await channel.send(`模型调用失败：${explainFailure(stats.error)}。发 /status 可以看用的是哪个模型。`);
			const footer = await replyFooter();
			const last = currentSession && findLastTurn(currentSession);
			if (last) turnRecords.set(last.userEntryId, { from, to: await memoryHead(memoriesDir) });
			await current.end(footer);
			// 停下来的回答本来就没说完，不核对“说记下了却没记”。
			if (stopped) await channel.send("（已停止）");
			else for (const warning of unbackedClaims(stats.text, stats.succeeded)) await channel.send(warning);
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

	/** 撤销了一次记忆变化：让这段对话和结束时的提炼都知道它不算数了。 */
	const noteUndone = (description: string) => {
		undoneInConversation.push(description);
		undoNotices.push(
			`用户刚撤销了这次记忆变化：${description}。它已经不算数，这段对话里之前相关的话也不要再当成事实，以记忆库现在的内容为准。`,
		);
	};

	/** 作废一条记忆，并让这段对话和结束时的提炼都知道它不算数了。 */
	const voidMemory = async (id: string, reason: string, replacedBy?: string) => {
		const memory = await conversation.exclusive(() => memories.invalidate(id, { reason, replacedBy }));
		undoneInConversation.push(`作废 ${memory.id} 「${memory.content}」`);
		undoNotices.push(
			`用户刚作废了这条记忆：${memory.content}。它已经不算数，这段对话里之前相关的话也不要再当成事实，以记忆库现在的内容为准。`,
		);
		return memory;
	};

	/** 用户说一条推断的记忆对不对：对就算确认过，不对就作废。返回要告诉用户的话。 */
	const reviewInferred = async (id: string, correct: boolean): Promise<string> => {
		if (!correct) return `已作废：${(await voidMemory(id, "用户说这条推断不对")).content}`;
		const memory = await conversation.exclusive(() => memories.confirm(id));
		return `“${memory.content}”算你确认过了`;
	};

	/**
	 * 撤回上一条回答：发出去的消息收不回，但可以把对话退回到它之前，让它不再影响后面，结束时也不会被提炼。
	 * 这一轮改过的记忆一起撤销。没有可撤回的回答时返回 false。
	 */
	const retractLastAnswer = async (channel: Channel): Promise<boolean> => {
		const session = currentSession;
		const last = session && findLastTurn(session);
		if (!session || !last) return false;

		const record = turnRecords.get(last.userEntryId);
		const changes = record?.from && record.to ? await memoryChangesBetween(memoriesDir, record.from, record.to) : [];
		const descriptions = changes.map((change) => describeMemoryChange(change.subject));
		// 对话退回去了，这一轮改的记忆也要退回去，否则对话和记忆会对不上。
		await conversation.exclusive(async () => {
			for (const change of changes) await undoMemoryChange(memoriesDir, change);
			await session.navigateTree(last.userEntryId);
		});
		undoneInConversation.push(...descriptions);
		turnRecords.delete(last.userEntryId);

		const question =
			last.question.length > QUESTION_PREVIEW_LENGTH ? `${last.question.slice(0, QUESTION_PREVIEW_LENGTH)}……` : last.question;
		const memoryNote = descriptions.length > 0 ? `这一轮的记忆变化也撤销了：${descriptions.join("；")}` : "";
		await channel.send(`已撤回上一条回答（你问的是“${question}”）。${memoryNote}`);
		return true;
	};

	/** 整理记忆时想改旧记忆的地方，一项项问用户。同意才改；拒绝就保留旧的；没回应的下次再问。 */
	const offerConflicts = async (channel: Channel) => {
		if (holdQuestions) return;
		const pending = await takePendingConflicts(pendingConflictFile);
		const later: PendingConflict[] = [];
		for (const [index, conflict] of pending.entries()) {
			const answer = await askChannel(channel, describeConflict(conflict), options.confirmTimeoutMs);
			// 没等到回答：剩下的留到下次。用户是主动去做别的了，这段对话里就先不再问，免得每说一句就冒出来。
			if (answer === "timeout" || answer === "dismissed") {
				later.push(...pending.slice(index));
				if (answer === "dismissed") holdQuestions = true;
				break;
			}
			// 推断的记忆对不对：两个回答都要照做，不对就作废。
			if (conflict.kind === "verify") {
				const current = (await memories.read()).find((memory) => memory.id === conflict.oldId && memory.content === conflict.oldContent);
				if (!current || !needsReview(current)) continue;
				await channel.send(`${await reviewInferred(current.id, answer === "approved")}。点错了可以在“记忆”账本里撤销。`);
				continue;
			}
			// 拒绝过的记下来，整理记忆时不再问同一件事。
			if (answer === "rejected") await recordDeclined(declinedConflictFile, conflict);
			if (answer !== "approved") continue;
			const done = await conversation.exclusive(() => applyConflict(memories, conflict));
			await channel.send(done ? `已更新：${done}。不对的话可以在“记忆”账本里撤销。` : `“${conflict.oldContent}”已经被改过了，这次没有动。`);
		}
		await savePendingConflicts(pendingConflictFile, later);
	};

	/** 一项项问用户要不要改画像。没回应的留到下次再问，拒绝的就不再问。 */
	const offerProfileChanges = async (channel: Channel) => {
		const profilePath = options.profilePath;
		if (!profilePath || holdQuestions) return;
		const pending = await takePendingSuggestions(pendingProfileFile);
		const later = [];
		for (const [index, suggestion] of pending.entries()) {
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
			if (answer === "timeout" || answer === "dismissed") {
				later.push(...pending.slice(index));
				if (answer === "dismissed") holdQuestions = true;
				break;
			}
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

	const stopTurn = async () => {
		const current = turn;
		if (!current || current.stop.signal.aborted) return false;
		current.stop.abort();
		await currentSession?.abort();
		return true;
	};

	return {
		isChatReady: () => hasModel(),
		async handleMessage(rawText, channel) {
			const text = rawText.trim();
			if (!text) return;
			activeChannel = channel;
			try {
				for (const alert of options.takeAlerts?.() ?? []) await channel.send(alert);
				if (text.startsWith("/")) await handleCommand(text, channel);
				else await handleChat(text, channel);
				// 回答完再问，不让用户的这句话等着。
				await offerConflicts(channel);
				await offerProfileChanges(channel);
			} catch (error) {
				await channel.send(`出错了：${error instanceof Error ? error.message : String(error)}`);
			}
		},
		async setIncognito(on, channel) {
			await switchIncognito(on, channel);
		},
		isIncognito: () => incognitoWanted,
		stop: stopTurn,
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
		async ledger() {
			const [all, entries, about] = await Promise.all([memories.read(), readLedger(memoriesDir), readAboutProfile(options.profilePath)]);
			return { memories: all, entries, about };
		},
		async timeline(topic) {
			const [all, entries] = await Promise.all([memories.read(), readLedger(memoriesDir)]);
			const wanted = topic?.trim();
			return wanted ? { events: topicTimeline(all, entries, wanted) } : { groups: changedGroups(all, entries) };
		},
		async undoChange(sha) {
			const description = await conversation.exclusive(async () => {
				// 以账本现在的样子为准：页面可能是旧的，这次修改也许已经撤销过了。
				const entry = (await readLedger(memoriesDir)).find((item) => item.sha === sha);
				if (!entry) throw new Error("找不到这次修改");
				if (!entry.undoable) throw new Error("这次修改已经撤销过了");
				await undoLedgerEntry(memoriesDir, entry);
				return describeMemoryChange(entry.subject);
			});
			noteUndone(description);
			return `已撤销：${description}`;
		},
		async invalidateMemory(id) {
			const memory = await voidMemory(id, "用户在记忆账本里作废");
			return `已作废：${memory.content}`;
		},
		async addMemory(raw, type) {
			const content = raw.replace(/\s+/g, " ").trim();
			if (!content) throw new Error("内容是空的");
			if (content.length > MAX_EDIT_LENGTH) throw new Error(`太长了，一条记忆写一句话就好（不超过 ${MAX_EDIT_LENGTH} 字）`);
			if (!MEMORY_TYPES.includes(type)) throw new Error(`类型只能是 ${MEMORY_TYPES.join("、")}`);
			if (scrubText(content) !== content) throw new Error("这段内容看起来包含密码或密钥，不能记");
			const added = await conversation.exclusive(async () => {
				const existing = (await memories.read()).find((memory) => memory.status === "active" && memory.content === content);
				if (existing) throw new Error("这条已经记过了");
				return memories.add({
					content,
					type,
					source: `手动记下，${new Date(now()).toLocaleDateString("sv")}`,
					origin: { kind: "said" },
				});
			});
			undoNotices.push(`用户刚在记忆活页手动记下了：${added.content}。之后相关问题以此为准。`);
			return `已记住：${added.content}`;
		},
		async importMemories(items) {
			if (!Array.isArray(items) || items.length === 0) throw new Error("请至少勾选一条要导入的记忆");
			if (items.length > 50) throw new Error("单次最多导入 50 条，请分批勾选");
			const today = new Date(now()).toLocaleDateString("sv");
			let added = 0;
			let skipped = 0;
			const importedContents: string[] = [];
			await conversation.exclusive(async () => {
				const existing = (await memories.read()).filter((memory) => memory.status === "active");
				const seen = new Set(existing.map((memory) => normalizeForDedupe(memory.content)));
				const toWrite: { content: string; type: MemoryType; source: string; origin: { kind: "said" } }[] = [];
				const labels = new Set<string>();
				for (const item of items) {
					const content = String(item.content ?? "")
						.replace(/\p{Cc}+/gu, " ")
						.replace(/\s+/g, " ")
						.trim();
					if (!content || content.length > MAX_EDIT_LENGTH) {
						skipped++;
						continue;
					}
					if (!MEMORY_TYPES.includes(item.type) || scrubText(content) !== content) {
						skipped++;
						continue;
					}
					const key = normalizeForDedupe(content);
					if (!key || seen.has(key)) {
						skipped++;
						continue;
					}
					seen.add(key);
					const label = sanitizeSourceLabel(item.sourceLabel, "外部 AI");
					labels.add(label);
					toWrite.push({
						content,
						type: item.type,
						source: `从 ${label} 导入，${today}`,
						origin: { kind: "said" },
					});
					importedContents.push(content);
				}
				if (toWrite.length > 0) {
					const sourceSummary = [...labels].slice(0, 3).join(" / ");
					const subject =
						toWrite.length === 1
							? `memory: 导入「${toWrite[0].content}」（来自${sourceSummary}）`
							: `memory: 导入 ${toWrite.length} 条记忆（来自${sourceSummary}）`;
					if (memories.addBatch) {
						await memories.addBatch(toWrite, subject);
					} else {
						for (const entry of toWrite) await memories.add(entry);
					}
					added = toWrite.length;
				}
			});
			if (added > 0) {
				undoNotices.push(`用户刚从外部 AI 勾选导入了 ${added} 条记忆，之后相关问题以此为准。`);
			}
			const message =
				added > 0
					? `已导入 ${added} 条记忆${skipped > 0 ? `（跳过 ${skipped} 条重复或无效）` : ""}，已记入本地 Git，可一键撤销。`
					: "选中的条目都已经在记忆库里或无法写入，没有重复写入。";
			return { added, skipped, importedContents, message };
		},
		async editMemory(id, raw) {
			const content = raw.replace(/\s+/g, " ").trim();
			if (!content) throw new Error("内容是空的");
			if (content.length > MAX_EDIT_LENGTH) throw new Error(`太长了，一条记忆写一句话就好（不超过 ${MAX_EDIT_LENGTH} 字）`);
			if (scrubText(content) !== content) throw new Error("这段内容看起来包含密码或密钥，不能记");
			const old = await conversation.exclusive(async () => {
				// 以现在的记忆为准：页面可能是旧的。
				const target = (await memories.read()).find((memory) => memory.id === id);
				if (target?.status !== "active") throw new Error("这条记忆已经不在了，刷新看看");
				if (target.content === content) throw new Error("内容没有变");
				// 用户亲手写的，就是亲口说。
				const added = await memories.add({
					content,
					type: target.type,
					importance: target.importance,
					source: `“关于我”页，${new Date(now()).toLocaleDateString("sv")}`,
					origin: { kind: "said" },
				});
				await memories.invalidate(target.id, { reason: `用户在“关于我”里改成“${content}”`, replacedBy: added.id });
				return target;
			});
			undoneInConversation.push(`作废 ${old.id} 「${old.content}」`);
			undoNotices.push(`用户刚把记忆“${old.content}”改成了“${content}”，以新的为准，之前相关的话不要再当成事实。`);
			return `已把“${old.content}”改成“${content}”`;
		},
		async reviewMemory(id, correct) {
			return conversation.exclusive(async () => {
				const target = (await memories.read()).find((memory) => memory.id === id);
				if (!target || !needsReview(target)) throw new Error("这条已经不用核实了，刷新看看");
				if (!correct) {
					const memory = await memories.invalidate(id, { reason: "用户说这条推断不对" });
					undoneInConversation.push(`作废 ${memory.id} 「${memory.content}」`);
					undoNotices.push(
						`用户刚作废了这条记忆：${memory.content}。它已经不算数，这段对话里之前相关的话也不要再当成事实，以记忆库现在的内容为准。`,
					);
					return `已作废：${memory.content}`;
				}
				const memory = await memories.confirm(id);
				return `“${memory.content}”算你确认过了`;
			});
		},
		async exportMemories() {
			const [all, entries, about] = await Promise.all([memories.read(), readLedger(memoriesDir), readAboutProfile(options.profilePath)]);
			return formatExport({ about, memories: all, entries, now: new Date(now()).toISOString() });
		},
		async contextSnippet() {
			const [all, about] = await Promise.all([memories.read(), readAboutProfile(options.profilePath)]);
			return formatContextSnippet({ about, memories: all });
		},
		exclusive: (task) => conversation.exclusive(task),
		close: () => conversation.close(),
	};
}

function describeExtraction({ added, updated, invalidated, profileSuggestions, conflicts }: ExtractionSummary): string {
	const parts = [
		added > 0 ? `新增 ${added} 条` : "",
		updated > 0 ? `更新 ${updated} 条` : "",
		invalidated > 0 ? `作废 ${invalidated} 条` : "",
	].filter(Boolean);
	const summary = parts.length > 0 ? `记忆整理完了：${parts.join("，")}` : "整理完了，没有需要记的";
	const waiting = [
		conflicts?.length ? `${conflicts.length} 处和旧记忆不一样` : "",
		profileSuggestions?.length ? `${profileSuggestions.length} 条画像修改` : "",
	].filter(Boolean);
	return waiting.length > 0 ? `${summary}。另有 ${waiting.join("、")}等你确认` : summary;
}
