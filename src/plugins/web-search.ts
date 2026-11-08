import { SEARCH_PROVIDERS, type SearchProvider } from "../search/providers.ts";
import { createWebSearchTool } from "../tools/web-search.ts";
import { recordUsage } from "../usage.ts";
import type { Plugin } from "./api.ts";

/** 网页搜索：按 PA_SEARCH_PROVIDERS 的顺序用各家服务，默认只有 DeepSeek。结果是外部内容，会打标记。 */
export const webSearchPlugin: Plugin = {
	id: "web-search",
	register(api) {
		const { config, logsDir } = api.context;
		const providers: SearchProvider[] = [];
		const missing: string[] = [];
		for (const id of config.searchProviders) {
			const factory = SEARCH_PROVIDERS[id];
			if (!factory) throw new Error(`不认识搜索服务 ${id}，可以用的有：${Object.keys(SEARCH_PROVIDERS).join("、")}`);
			const provider = factory(config);
			// 缺 key 不算错：用别家模型的人没有 DeepSeek 的 key，搜索关掉就好，在 /status 里说明。
			if (typeof provider === "string") missing.push(provider);
			else providers.push(provider);
		}
		if (providers.length === 0) {
			const reason = missing.length > 0 ? missing.join("；") : "PA_SEARCH_PROVIDERS 里没有搜索服务";
			api.registerService({ id: "web-search", start() {}, status: () => `搜索：没开，${reason}` });
			return;
		}
		api.registerTool(
			createWebSearchTool({
				providers,
				onSearch: (provider) =>
					recordUsage(logsDir, {
						kind: "search",
						model: provider.id,
						input: 0,
						output: 0,
						cacheRead: 0,
						cost: provider.costPerSearch,
						durationMs: 0,
					}),
			}),
		);
	},
};
