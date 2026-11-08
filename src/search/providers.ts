import type { AppConfig } from "../config.ts";
import { createDeepSeekSearch } from "./deepseek.ts";

export interface SearchResult {
	title: string;
	url: string;
	date?: string;
	summary: string;
}

/** 一家搜索服务。新增一家：写一个文件实现它，再加进下面的 SEARCH_PROVIDERS。 */
export interface SearchProvider {
	id: string;
	/** 每次成功搜索的花费（美元），记进 /status 的花费。 */
	costPerSearch: number;
	/** 搜不到返回空数组；出错就抛出，会换下一家。 */
	search(query: string, count: number): Promise<SearchResult[]>;
}

/** 按配置创建搜索服务。缺 key 时返回说明，启动时报出来。 */
export type SearchProviderFactory = (config: AppConfig) => SearchProvider | string;

export const SEARCH_PROVIDERS: Record<string, SearchProviderFactory> = {
	deepseek: (config) =>
		config.deepseekApiKey
			? createDeepSeekSearch(config.deepseekApiKey)
			: "要有 DeepSeek 的 key（设置页选 DeepSeek，或在 .env 写 DEEPSEEK_API_KEY）",
};
