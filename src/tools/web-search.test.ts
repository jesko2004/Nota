import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../config.ts";
import { createPluginRegistry } from "../plugins/registry.ts";
import { webSearchPlugin } from "../plugins/web-search.ts";
import { createDeepSeekSearch } from "../search/deepseek.ts";
import type { SearchProvider, SearchResult } from "../search/providers.ts";
import { createWebSearchTool, searchWithFallback } from "./web-search.ts";

const result = (title: string): SearchResult => ({ title, url: `https://example.com/${title}`, summary: `${title}的摘要` });

function provider(id: string, behave: () => SearchResult[] | Promise<SearchResult[]>): SearchProvider & { calls: string[] } {
	const calls: string[] = [];
	return {
		id,
		costPerSearch: 0.001,
		calls,
		async search(query) {
			calls.push(query);
			return behave();
		},
	};
}

const textOf = (output: { content: { type: string; text?: string }[] }) => output.content.map((block) => block.text ?? "").join("");

test("第一家有结果就用它，后面的不调用，并记一次账", async () => {
	const first = provider("a", () => [result("甲")]);
	const second = provider("b", () => [result("乙")]);
	const charged: string[] = [];
	const found = await searchWithFallback("茶", 5, {
		providers: [first, second],
		onSearch: async (used) => void charged.push(used.id),
	});
	assert.equal(found.provider?.id, "a");
	assert.deepEqual(second.calls, []);
	assert.deepEqual(charged, ["a"]);
});

test("前一家出错或搜不到，自动换下一家", async () => {
	const broken = provider("a", () => {
		throw new Error("连不上");
	});
	const empty = provider("b", () => []);
	const good = provider("c", () => [result("丙")]);
	const found = await searchWithFallback("茶", 5, { providers: [broken, empty, good] });
	assert.equal(found.provider?.id, "c");
	assert.deepEqual(empty.calls, ["茶"]);
});

test("有一家正常回答但没结果，就是真的没搜到；全都出错才报错，并说出每家的原因", async () => {
	const broken = provider("a", () => {
		throw new Error("余额不足");
	});
	assert.deepEqual((await searchWithFallback("茶", 5, { providers: [broken, provider("b", () => [])] })).results, []);
	await assert.rejects(searchWithFallback("茶", 5, { providers: [broken] }), /a：余额不足/);
	await assert.rejects(searchWithFallback("  ", 5, { providers: [broken] }), /搜索词是空的/);
});

test("工具是只读的外部内容；结果按标题、链接、摘要列出", async () => {
	const tool = createWebSearchTool({ providers: [provider("a", () => [{ ...result("甲"), date: "2026-11-07" }])] });
	assert.equal(tool.tier, "L0");
	assert.equal(tool.external, true);
	const output = await tool.definition.execute("t", { query: "茶" }, undefined, undefined, undefined as never);
	assert.equal(textOf(output), "1. 甲\n链接：https://example.com/甲\n日期：2026-11-07\n摘要：甲的摘要");
});

test("没搜到和搜索失败都告诉模型", async () => {
	const none = createWebSearchTool({ providers: [provider("a", () => [])] });
	assert.match(textOf(await none.definition.execute("t", { query: "茶" }, undefined, undefined, undefined as never)), /没有搜到“茶”的结果/);
	const broken = createWebSearchTool({
		providers: [
			provider("a", () => {
				throw new Error("余额不足");
			}),
		],
	});
	const output = await broken.definition.execute("t", { query: "茶" }, undefined, undefined, undefined as never);
	assert.match(textOf(output), /搜索失败：a：余额不足/);
});

test("DeepSeek：按官方格式请求，取长摘要，没有时用短摘要，丢掉不完整的结果", async () => {
	let request: { url: string; init?: RequestInit } | undefined;
	const fakeFetch = (async (url: string, init?: RequestInit) => {
		request = { url, init };
		return new Response(
			JSON.stringify({
				results: [
					{ title: " 天气 ", url: "https://a.com", summary: "长  摘要", snippet: "短", date: "2026-11-07T16:00:00+00:00" },
					{ title: "只有短摘要", url: "https://b.com", snippet: "短摘要" },
					{ title: "没有链接" },
				],
			}),
		);
	}) as typeof fetch;
	const results = await createDeepSeekSearch("sk-test", fakeFetch).search("杭州天气", 3);
	assert.equal(request?.url, "https://api.deepseek.com/v1/tools/search");
	assert.equal((request?.init?.headers as Record<string, string> | undefined)?.Authorization, "Bearer sk-test");
	assert.deepEqual(JSON.parse(String(request?.init?.body)), { query: "杭州天气", count: 3 });
	assert.deepEqual(results, [
		{ title: "天气", url: "https://a.com", date: "2026-11-07", summary: "长 摘要" },
		{ title: "只有短摘要", url: "https://b.com", date: undefined, summary: "短摘要" },
	]);
});

test("DeepSeek 出错时说清原因，不带 key", async () => {
	for (const [status, reason] of [
		[401, /key 不对/],
		[402, /余额不足/],
		[429, /太频繁/],
		[500, /状态码 500/],
	] as const) {
		const fakeFetch = (async () => new Response("", { status })) as unknown as typeof fetch;
		await assert.rejects(
			createDeepSeekSearch("sk-secret", fakeFetch).search("茶", 3),
			(error: Error) => reason.test(error.message) && !error.message.includes("sk-secret"),
		);
	}
});

test("插件：默认用 DeepSeek；搜索服务写错时启动就报错；缺 key 时不报错，搜索关掉，/status 里说明", async () => {
	const context = (env: NodeJS.ProcessEnv) => ({
		config: loadConfig(env),
		memories: { read: async () => [] } as never,
		dataDir: "",
		logsDir: "",
		alert() {},
	});
	const registry = createPluginRegistry([webSearchPlugin], context({ DEEPSEEK_API_KEY: "sk-test" }));
	assert.deepEqual(
		registry.tools.map((tool) => tool.definition.name),
		["web_search"],
	);
	assert.throws(
		() => createPluginRegistry([webSearchPlugin], context({ DEEPSEEK_API_KEY: "sk", PA_SEARCH_PROVIDERS: "deepseek,google" })),
		/不认识搜索服务 google，可以用的有：deepseek/,
	);
	const withoutKey = createPluginRegistry([webSearchPlugin], context({}));
	assert.deepEqual(withoutKey.tools, []);
	assert.deepEqual(await withoutKey.statusLines(), [
		"搜索：没开，要有 DeepSeek 的 key（设置页选 DeepSeek，或在 .env 写 DEEPSEEK_API_KEY）",
	]);
});
