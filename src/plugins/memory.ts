import { createMemoryTools } from "../tools/memory.ts";
import type { Plugin } from "./api.ts";

/** 记忆工具：remember、recall、forget。 */
export const memoryPlugin: Plugin = {
	id: "memory",
	register(api) {
		for (const tool of createMemoryTools(api.context.memories)) api.registerTool(tool);
	},
};
