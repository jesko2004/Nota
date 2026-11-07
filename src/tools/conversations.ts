import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { formatArchivedTurn, searchConversations } from "../memory/archive.ts";
import type { TieredTool } from "../security/tiers.ts";

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 10;

/** 翻以前的对话原文。记忆只存了要点，细节要回原文里找。 */
export function createConversationSearchTool(sessionsDir: string): TieredTool {
	return {
		tier: "L0",
		definition: defineTool({
			name: "search_conversations",
			label: "翻旧对话",
			description: [
				"在以前的对话原文里按关键词找，返回当时的一问一答和日期。",
				"用户问以前聊过的具体细节时使用，比如“上周说的那家店叫什么”“我之前问过你的那本书”。先用 recall 查记忆，记忆里没有再翻旧对话。",
				"关键词要用当时可能说过的词，比如店名、地名、人名、事情，不要用“上周”“之前”这类时间词。",
				"回答用到了找到的内容时，在“依据”行写上开头的编号，比如：依据：c20261107。",
			].join("\n"),
			parameters: Type.Object({
				query: Type.String({ description: "关键词，多个用空格分开" }),
				limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_LIMIT, description: `最多几条，默认 ${DEFAULT_LIMIT}` })),
			}),
			async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
				// 这段对话的内容模型已经看得到，不用再找。
				const turns = await searchConversations(sessionsDir, params.query, {
					limit: Math.min(params.limit ?? DEFAULT_LIMIT, MAX_LIMIT),
					excludeSession: ctx?.sessionManager.getSessionId(),
				});
				const text =
					turns.length === 0
						? `以前的对话里没有找到和“${params.query}”有关的内容。`
						: turns.map((turn) => formatArchivedTurn(turn, "用户")).join("\n\n");
				return { content: [{ type: "text", text }], details: {} };
			},
		}),
	};
}
