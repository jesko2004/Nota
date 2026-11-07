import type { SearchProvider, SearchResult } from "./providers.ts";

const ENDPOINT = "https://api.deepseek.com/v1/tools/search";
// DeepSeek 官方价格：每 1000 次成功搜索 0.75 美元，失败和没结果的不收费。
const COST_PER_SEARCH = 0.75 / 1000;
const MAX_QUERY_LENGTH = 128;
const MAX_COUNT = 50;
const MAX_SUMMARY_LENGTH = 600;
const TIMEOUT_MS = 20_000;

/** DeepSeek 的搜索接口，和聊天用同一个 key。返回的是搜索结果，不是模型写的回答。 */
export function createDeepSeekSearch(apiKey: string, fetchImpl: typeof fetch = fetch): SearchProvider {
	return {
		id: "deepseek",
		costPerSearch: COST_PER_SEARCH,
		async search(query, count) {
			const response = await fetchImpl(ENDPOINT, {
				method: "POST",
				headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
				body: JSON.stringify({ query: query.slice(0, MAX_QUERY_LENGTH), count: Math.min(Math.max(1, count), MAX_COUNT) }),
				signal: AbortSignal.timeout(TIMEOUT_MS),
			}).catch((error: unknown) => {
				throw new Error(error instanceof Error && error.name === "TimeoutError" ? "太久没有响应" : `连不上：${String(error)}`);
			});
			if (!response.ok) throw new Error(describeStatus(response.status));
			const data = (await response.json()) as { results?: unknown[] };
			return (data.results ?? []).flatMap((item): SearchResult[] => {
				if (typeof item !== "object" || item === null) return [];
				const record = item as Record<string, unknown>;
				if (typeof record.url !== "string") return [];
				// summary 是给模型读的长摘要，snippet 是给人看的短摘要。
				const text =
					typeof record.summary === "string" && record.summary ? record.summary : typeof record.snippet === "string" ? record.snippet : "";
				return [
					{
						title: typeof record.title === "string" ? record.title.trim() : "",
						url: record.url,
						date: typeof record.date === "string" ? record.date.slice(0, 10) : undefined,
						summary: text.replace(/\s+/g, " ").trim().slice(0, MAX_SUMMARY_LENGTH),
					},
				];
			});
		},
	};
}

function describeStatus(status: number): string {
	if (status === 401) return "key 不对";
	if (status === 402) return "账户余额不足";
	if (status === 429) return "搜索太频繁";
	return `出错，状态码 ${status}`;
}
