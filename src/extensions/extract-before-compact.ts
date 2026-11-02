import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { ExtractMemories } from "../memory/extraction.ts";

/** 对话太长被压缩前先提炼一遍：压缩后这些原话就不再发给模型，结束时也提炼不到了。 */
export function createExtractBeforeCompactExtension(extract: ExtractMemories): ExtensionFactory {
	return (pi) => {
		pi.on("session_before_compact", async (event, ctx) => {
			const { messagesToSummarize, turnPrefixMessages } = event.preparation;
			// 提炼自己会处理所有错误，压缩不受影响。
			await extract([...messagesToSummarize, ...turnPrefixMessages], ctx.sessionManager.getSessionId());
			return undefined;
		});
	};
}
