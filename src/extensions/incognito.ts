import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

/** 会改记忆的工具。不记模式下一律拦下。 */
export const MEMORY_WRITE_TOOLS = new Set(["remember", "forget"]);

export const INCOGNITO_BLOCK_REASON = "不记模式开着，这段对话不改记忆。请照实告诉用户没有记下，关掉“不记”之后再说一次就能记。";

/** 每轮告诉模型现在是不记模式，免得它说“记下了”。 */
export const INCOGNITO_NOTICE =
	"现在是不记模式：这段对话不会写进记忆，也不保存聊天记录，记忆工具用不了。用户让你记什么，要照实说这次记不下，关掉“不记”再说一次才能记。";

/**
 * 不记模式：拦下所有会改记忆的工具。要排在工具安全检查前面，
 * 否则像 forget 这种先问用户的工具会先弹出确认，用户同意了才被拦，白问一次。
 */
export function createIncognitoExtension(): ExtensionFactory {
	return (pi) => {
		pi.on("tool_call", async (event) =>
			MEMORY_WRITE_TOOLS.has(event.toolName) ? { block: true, reason: INCOGNITO_BLOCK_REASON } : undefined,
		);
	};
}
