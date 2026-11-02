import type { Interface as ReadlineInterface } from "node:readline";
import { redactValue } from "./security/audit.ts";
import type { ConfirmationResult, ConfirmToolCall } from "./security/tiers.ts";

const DEFAULT_TIMEOUT_MS = 10 * 60_000;

const RESULT_NOTICE: Record<ConfirmationResult, string> = {
	approved: "（已同意，开始执行）",
	rejected: "（已拒绝，不执行）",
	timeout: "（等待超时，不执行）",
};

/** 在终端里确认 L2 操作：输入 y 才算同意，其他输入、超时或输入流关闭都不执行。 */
export function createTerminalConfirm(rl: ReadlineInterface, timeoutMs = DEFAULT_TIMEOUT_MS): ConfirmToolCall {
	// 模型可能一次调用多个工具，同一时间只能问一个问题。
	let queue: Promise<unknown> = Promise.resolve();

	return (call) => {
		const result = queue.then(async () => {
			console.log(`\n【需要你确认】${call.name}（${call.tier}）`);
			console.log(`参数：${JSON.stringify(redactValue(call.args))}`);
			const answer = await askYesNo(rl, "同意执行吗？(y/n) ", timeoutMs);
			console.log(RESULT_NOTICE[answer]);
			return answer;
		});
		queue = result.catch(() => undefined);
		return result;
	};
}

/** 问一个是非题。输入 y 才算同意，其他输入算拒绝。问题只能写一行：多行提示符重绘时光标会上移，把上面的内容擦掉。 */
export function askYesNo(rl: ReadlineInterface, question: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<ConfirmationResult> {
	return new Promise((resolve) => {
		const signal = AbortSignal.timeout(timeoutMs);
		const finish = (result: ConfirmationResult) => {
			signal.removeEventListener("abort", onTimeout);
			rl.off("close", onClose);
			resolve(result);
		};
		const onTimeout = () => finish("timeout");
		const onClose = () => finish("rejected");

		signal.addEventListener("abort", onTimeout);
		rl.once("close", onClose);
		try {
			rl.question(question, { signal }, (answer) => {
				finish(/^(y|yes|是|同意)$/i.test(answer.trim()) ? "approved" : "rejected");
			});
		} catch {
			finish("rejected");
		}
	});
}
