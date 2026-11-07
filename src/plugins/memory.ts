import { join } from "node:path";
import { createConversationSearchTool } from "../tools/conversations.ts";
import { createMemoryTools } from "../tools/memory.ts";
import type { Plugin } from "./api.ts";

/** 记忆工具：remember、recall、forget，以及翻旧对话的 search_conversations。 */
export const memoryPlugin: Plugin = {
	id: "memory",
	register(api) {
		for (const tool of createMemoryTools(api.context.memories)) api.registerTool(tool);
		api.registerTool(createConversationSearchTool(join(api.context.dataDir, "sessions")));
	},
};
