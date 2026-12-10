import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

/** 切分原因：手动 /new、每日兜底、程序退出。 */
export type CutReason = "manual" | "daily" | "exit";

export type AgentMessage = AgentSession["state"]["messages"][number];

export type ConversationSession = Pick<AgentSession, "prompt" | "dispose" | "sessionId"> & {
	state: { messages: AgentMessage[] };
};

export interface ConversationOptions {
	createSession: () => Promise<ConversationSession>;
	logsDir: string;
	/** 每天几点兜底切一次（本地时间，0 到 23）。 */
	dailyCutHour: number;
	/** 一段对话结束时调用，比如提炼记忆。返回的内容会写进切分日志。 */
	onSessionEnd?: (messages: AgentMessage[], reason: CutReason, sessionId: string) => Promise<object | undefined>;
	/** 自动切分后通知渠道，手动切分和退出不通知。 */
	onAutoCut?: (reason: CutReason) => void;
	/** 延迟到第一条对话消息时再创建会话，方便无模型 key 启动记忆工作台。 */
	lazySession?: boolean;
	now?: () => number;
}

export interface Conversation {
	/** 把用户的一句话发给当前对话。如果上次说话后已该切分，先切再发。 */
	send(text: string): Promise<void>;
	/**
	 * 结束当前对话并开始新的。对话是空的就什么都不做，返回 false。
	 * renew 为 true 时对话是空的也换一个新会话，比如开关不记模式，新会话要按新的方式建。
	 */
	cut(reason: CutReason, renew?: boolean): Promise<boolean>;
	/** 检查是否到了自动切分的时候，定时调用。 */
	checkDue(): Promise<void>;
	/** 排队执行一件事，和发消息、切分不会同时进行。比如 /undo 不能和正在写记忆的提炼同时跑。 */
	exclusive<T>(task: () => Promise<T>): Promise<T>;
	/** 结束当前对话，不再开新的。 */
	close(): Promise<void>;
}

const CHECK_INTERVAL_MS = 60_000;

/** 管理一段段对话：何时切分、切分时记日志。和具体渠道无关，网页和以后的其他渠道共用。 */
export async function createConversation(options: ConversationOptions): Promise<Conversation> {
	const now = options.now ?? Date.now;
	let session: ConversationSession | undefined = options.lazySession ? undefined : await options.createSession();
	let startedAt = now();
	let lastActivity = now();
	let closed = false;

	// 发消息和切分排队执行，切分不会打断正在生成的回答。
	let queue: Promise<unknown> = Promise.resolve();
	const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
		const result = queue.then(task);
		queue = result.catch(() => undefined);
		return result;
	};

	const ensureSession = async (): Promise<ConversationSession> => {
		if (!session) {
			session = await options.createSession();
			startedAt = now();
			lastActivity = now();
		}
		return session;
	};

	const endSession = async (reason: CutReason): Promise<boolean> => {
		if (!session) return false;
		const messages = session.state.messages;
		if (!hasConversation(messages)) return false;
		let extraction: object | undefined;
		try {
			extraction = await options.onSessionEnd?.(messages, reason, session.sessionId);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.warn(`\n[对话] 结束时的处理失败：${message}`);
		}
		await appendCutLog(options.logsDir, {
			time: new Date(now()).toISOString(),
			reason,
			session: session.sessionId,
			startedAt: new Date(startedAt).toISOString(),
			messages: countMessages(messages),
			...(extraction ? { extraction } : {}),
		});
		return true;
	};

	const cutNow = async (reason: CutReason, renew = false): Promise<boolean> => {
		if (!session) return false;
		if (!(await endSession(reason)) && !renew) return false;
		session.dispose();
		session = options.lazySession ? undefined : await options.createSession();
		startedAt = now();
		lastActivity = now();
		return true;
	};

	const cutIfDue = async (): Promise<void> => {
		if (!session) return;
		if (lastActivity >= latestDailyCut(now(), options.dailyCutHour)) return;
		if (await cutNow("daily")) options.onAutoCut?.("daily");
	};

	const timer = setInterval(() => {
		void enqueue(cutIfDue).catch((error) => {
			const message = error instanceof Error ? error.message : String(error);
			console.warn(`\n[对话] 自动切分失败：${message}`);
		});
	}, CHECK_INTERVAL_MS);
	timer.unref();

	return {
		send: (text) =>
			enqueue(async () => {
				// 电脑休眠时定时器不走，所以发消息前按真实时间再查一次。
				await cutIfDue();
				const active = await ensureSession();
				try {
					await active.prompt(text);
				} finally {
					lastActivity = now();
				}
			}),
		cut: (reason, renew) => enqueue(() => cutNow(reason, renew)),
		checkDue: () => enqueue(cutIfDue),
		exclusive: enqueue,
		close: () =>
			enqueue(async () => {
				if (closed) return;
				closed = true;
				clearInterval(timer);
				await endSession("exit");
				session?.dispose();
				session = undefined;
			}),
	};
}

function latestDailyCut(now: number, hour: number): number {
	const cut = new Date(now);
	cut.setHours(hour, 0, 0, 0);
	if (cut.getTime() > now) cut.setDate(cut.getDate() - 1);
	return cut.getTime();
}

function hasConversation(messages: AgentMessage[]): boolean {
	return messages.some((message) => message.role === "user");
}

// 只数用户和助理说的话，系统消息、带上的记忆和工具结果不算。
function countMessages(messages: AgentMessage[]): number {
	return messages.filter((message) => message.role === "user" || message.role === "assistant").length;
}

async function appendCutLog(logsDir: string, entry: Record<string, unknown>): Promise<void> {
	try {
		await mkdir(logsDir, { recursive: true });
		await appendFile(join(logsDir, "cuts.jsonl"), `${JSON.stringify(entry)}\n`, "utf8");
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.warn(`\n[对话] 切分日志写入失败：${message}`);
	}
}
