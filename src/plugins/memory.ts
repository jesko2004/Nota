import { join } from "node:path";
import { readOwnerName } from "../profile.ts";
import { createConversationSearchTool } from "../tools/conversations.ts";
import { createMemoryTools } from "../tools/memory.ts";
import type { Plugin } from "./api.ts";

/** 记忆工具：remember、recall、forget，以及翻旧对话的 search_conversations。 */
export const memoryPlugin: Plugin = {
	id: "memory",
	register(api) {
		const ownerName = () => readOwnerName(join(api.context.dataDir, "profile.json"));
		const memoriesDir = join(api.context.dataDir, "memories");
		for (const tool of createMemoryTools(api.context.memories, { ownerName, memoriesDir })) api.registerTool(tool);
		api.registerTool(createConversationSearchTool(join(api.context.dataDir, "sessions")));
	},
};
