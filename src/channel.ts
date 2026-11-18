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
	/** 问用户同意不同意。signal 触发说明不用再等了，渠道要收起问题。 */
	confirm(request: ConfirmRequest, signal: AbortSignal): Promise<"approved" | "rejected">;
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
}

export const DEFAULT_CONFIRM_TIMEOUT_MS = 10 * 60_000;

/** 问用户一个是非题。超时或渠道出错都不算同意。 */
export async function askChannel(
	channel: Channel,
	request: ConfirmRequest,
	timeoutMs = DEFAULT_CONFIRM_TIMEOUT_MS,
): Promise<ConfirmationResult> {
	const signal = AbortSignal.timeout(timeoutMs);
	const timedOut = new Promise<ConfirmationResult>((resolve) => {
		signal.addEventListener("abort", () => resolve("timeout"));
	});
	return Promise.race([channel.confirm(request, signal).catch((): ConfirmationResult => "rejected"), timedOut]);
}

const RESULT_NOTICE: Record<ConfirmationResult, string> = {
	approved: "（已同意，开始执行）",
	rejected: "（已拒绝，不执行）",
	timeout: "（等待超时，不执行）",
};

/** 把渠道接到工具的 L2 确认上。没有渠道时不执行。模型可能一次调用多个工具，同一时间只问一个。 */
export function createToolConfirm(getChannel: () => Channel | undefined, timeoutMs = DEFAULT_CONFIRM_TIMEOUT_MS): ConfirmToolCall {
	let queue: Promise<unknown> = Promise.resolve();

	return (call) => {
		const result = queue.then(async (): Promise<ConfirmationResult> => {
			const channel = getChannel();
			if (!channel) return "rejected";
			// 工具给了人话问题就用它，否则只能列出工具名和参数。
			const details = call.confirmation ? [...(call.confirmation.details ?? [])] : [`参数：${JSON.stringify(redactValue(call.args))}`];
			if (call.tainted) details.push("这段对话读过网页、邮件这类外部内容，这一步可能是里面的话让它做的，请看清楚。");
			const question = call.confirmation?.question ?? `要执行 ${call.name}（${call.tier}）吗？`;
			const answer = await askChannel(channel, { question, details }, timeoutMs);
			await channel.send(RESULT_NOTICE[answer]);
			return answer;
		});
		queue = result.catch(() => undefined);
		return result;
	};
}
