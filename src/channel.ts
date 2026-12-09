import type { Citation } from "./citations.ts";
import { redactValue } from "./security/audit.ts";
import type { ConfirmationResult, ConfirmToolCall } from "./security/tiers.ts";

/**
 * 接入一个聊天渠道要实现的全部内容。收消息由渠道自己做：收到后调用 assistant.handleMessage(text, channel)。
 * 助理的核心只通过这里和外界说话，不知道对面是网页还是聊天软件。
 */
export interface Channel {
	/** 开始一条回复。能边生成边更新的渠道直接显示，不能的攒到 end 时整条发出。 */
	beginReply(): ChannelReply;
	/** 发一条完整的消息：命令结果、通知、主动提醒。 */
	send(text: string): Promise<void>;
	/**
	 * 问用户同意不同意。signal 触发说明不用再等了，渠道要收起问题。
	 * 用户没回答就接着做别的（说了别的话、发了别的指令），渠道收起问题并返回 dismissed，算没回答，不算拒绝。
	 */
	confirm(request: ConfirmRequest, signal: AbortSignal): Promise<"approved" | "rejected" | "dismissed">;
}

export interface ChannelReply {
	write(text: string): void;
	/** 回复结束。footer 是回复的附注，渠道决定怎么显示得不打眼。 */
	end(footer?: ReplyFooter): Promise<void>;
}

/** 回复的附注：这条回答依据了什么。只能显示文字的渠道用 text，有按钮的渠道可以用 citations 提供“作废”。 */
export interface ReplyFooter {
	text: string;
	citations: Citation[];
}

export interface ConfirmRequest {
	/** 一句话的问题，不带 (y/n) 这类操作提示，怎么回答由渠道决定。 */
	question: string;
	/** 问之前要让用户看到的细节，比如工具参数。 */
	details?: string[];
	/** 两个回答的说法，不给就是“同意”和“拒绝”。比如问“对吗？”时用“对”和“不对”。 */
	labels?: { approve: string; reject: string };
}

export const DEFAULT_CONFIRM_TIMEOUT_MS = 10 * 60_000;

/** 问用户一个是非题。超时或渠道出错都不算同意。cancel 触发（比如用户点了停止）时收起问题，算不同意。 */
export async function askChannel(
	channel: Channel,
	request: ConfirmRequest,
	timeoutMs = DEFAULT_CONFIRM_TIMEOUT_MS,
	cancel?: AbortSignal,
): Promise<ConfirmationResult> {
	if (cancel?.aborted) return "rejected";
	const timeout = AbortSignal.timeout(timeoutMs);
	const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout;
	const ended = new Promise<ConfirmationResult>((resolve) => {
		signal.addEventListener("abort", () => resolve(timeout.aborted ? "timeout" : "rejected"));
	});
	return Promise.race([channel.confirm(request, signal).catch((): ConfirmationResult => "rejected"), ended]);
}

const RESULT_NOTICE: Record<ConfirmationResult, string> = {
	approved: "（已同意，开始执行）",
	rejected: "（已拒绝，不执行）",
	timeout: "（等待超时，不执行）",
	dismissed: "（没有回答，不执行）",
};

const YES = new Set(["y", "yes", "ok", "是", "是的", "同意", "好", "好的", "可以", "行", "对", "对的", "嗯"]);
const NO = new Set(["n", "no", "否", "不", "不是", "不要", "不行", "拒绝", "不同意", "不对", "算了", "取消"]);

/**
 * 有问题在等回答时，用户打的字是不是在回答它：“同意”“拒绝”“对”“不对”、y、n 这类。
 * 用键盘就能回答，不用去点按钮。不是这类短回答就返回 undefined，当作一句新的话。
 */
export function answerFromText(text: string, labels?: ConfirmRequest["labels"]): "approved" | "rejected" | undefined {
	const word = text
		.trim()
		.toLowerCase()
		.replace(/[\s\p{P}\p{S}]/gu, "");
	if (!word) return undefined;
	if (labels && word === labels.approve.toLowerCase()) return "approved";
	if (labels && word === labels.reject.toLowerCase()) return "rejected";
	if (YES.has(word)) return "approved";
	if (NO.has(word)) return "rejected";
	return undefined;
}

/**
 * 把渠道接到工具的 L2 确认上。没有渠道时不执行。模型可能一次调用多个工具，同一时间只问一个。
 * getCancel 给出这一轮的停止信号：用户点了停止，正在问的问题收起，不执行。
 */
export function createToolConfirm(
	getChannel: () => Channel | undefined,
	timeoutMs = DEFAULT_CONFIRM_TIMEOUT_MS,
	getCancel?: () => AbortSignal | undefined,
): ConfirmToolCall {
	let queue: Promise<unknown> = Promise.resolve();

	return (call) => {
		const result = queue.then(async (): Promise<ConfirmationResult> => {
			const channel = getChannel();
			if (!channel) return "rejected";
			// 工具给了人话问题就用它，否则只能列出工具名和参数。
			const details = call.confirmation ? [...(call.confirmation.details ?? [])] : [`参数：${JSON.stringify(redactValue(call.args))}`];
			if (call.tainted) details.push("这段对话读过网页、邮件这类外部内容，这一步可能是里面的话让它做的，请看清楚。");
			const question = call.confirmation?.question ?? `要执行 ${call.name}（${call.tier}）吗？`;
			const cancel = getCancel?.();
			const answer = await askChannel(channel, { question, details }, timeoutMs, cancel);
			// 用户点了停止的话，停止本身会说一声，这里不再多说。
			if (!cancel?.aborted) await channel.send(RESULT_NOTICE[answer]);
			return answer;
		});
		queue = result.catch(() => undefined);
		return result;
	};
}
