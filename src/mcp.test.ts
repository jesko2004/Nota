import assert from "node:assert/strict";
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";

// 真的启动 MCP 服务进程，像客户端一样发消息。用临时数据，不碰真实记忆。
let dataDir: string;
let server: ChildProcessWithoutNullStreams;
const replies = new Map<number, Record<string, unknown>>();
const stdoutLines: string[] = [];
let nextId = 1;

before(async () => {
	dataDir = await mkdtemp(join(tmpdir(), "pa-mcp-"));
	server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(import.meta.dirname, "mcp.ts")], {
		env: { ...process.env, PA_DATA_DIR: dataDir },
	});
	createInterface({ input: server.stdout }).on("line", (line) => {
		stdoutLines.push(line);
		const message = JSON.parse(line);
		replies.set(message.id, message);
	});
});

after(async () => {
	server.stdin.end();
	await new Promise((resolve) => server.once("exit", resolve));
	await rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
});

async function request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
	const id = nextId++;
	server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
	for (let waited = 0; waited < 15_000; waited += 20) {
		const reply = replies.get(id);
		if (reply) return reply;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error(`等不到 ${method} 的回复`);
}

async function callTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
	const reply = await request("tools/call", { name, arguments: args });
	const result = reply.result as { content: { text: string }[]; isError: boolean };
	return { text: result.content[0].text, isError: result.isError };
}

test("握手：说明自己是谁、支持工具和资源，沿用客户端要的协议版本", async () => {
	const reply = await request("initialize", {
		protocolVersion: "2025-03-26",
		capabilities: {},
		clientInfo: { name: "测试客户端", version: "1.0" },
	});
	const result = reply.result as Record<string, unknown>;
	assert.equal(result.protocolVersion, "2025-03-26");
	assert.deepEqual(result.capabilities, { tools: { listChanged: false }, resources: { listChanged: false } });
	assert.equal((result.serverInfo as { name: string }).name, "assistant-memory");
	assert.match(String(result.instructions), /先用 get_profile 或 recall 查/);
	// 通知不用回复。
	server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
});

test("列出 7 个工具和 nota://about 资源，每个工具都有说明和参数格式", async () => {
	const reply = await request("tools/list");
	const tools = (reply.result as { tools: { name: string; inputSchema: { type: string } }[] }).tools;
	assert.deepEqual(
		tools.map((tool) => tool.name),
		["get_profile", "remember", "recall", "memory_timeline", "forget", "memory_history", "undo_change"],
	);
	for (const tool of tools) assert.equal(tool.inputSchema.type, "object");

	const resources = ((await request("resources/list")).result as { resources: { uri: string }[] }).resources;
	assert.equal(resources.length, 1);
	assert.equal(resources[0].uri, "nota://about");
});

test("记住时带上用户原话：标成亲口说；来源写明是哪个应用通过 MCP 记的", async () => {
	const said = await callTool("remember", { content: "用户喜欢喝乌龙茶", type: "preference", user_words: "我最喜欢乌龙茶了" });
	assert.equal(said.isError, false);
	assert.match(said.text, /^已记住：\[m001\] 用户喜欢喝乌龙茶（preference，\d{4}-\d{2}-\d{2}）（亲口说）$/);
	const file = await readFile(join(dataDir, "memories", "preference.md"), "utf8");
	assert.match(file, /- source: 测试客户端 通过 MCP，\d{4}-\d{2}-\d{2}/);
	assert.match(file, /- quote: 我最喜欢乌龙茶了/);

	// 没给原话就不贴标签。
	const plain = await callTool("remember", { content: "用户住在杭州", type: "fact" });
	assert.doesNotMatch(plain.text, /亲口说|推断/);
	assert.match((await callTool("remember", { content: "用户住在杭州", type: "fact" })).text, /^已经记过了/);
	assert.equal((await callTool("remember", { content: "密码是 sk-1234567890abcdef1234", type: "fact" })).isError, true);
});

test("get_profile 工具和 nota://about 资源都能一次返回用户背景与生效记忆", async () => {
	const profile = await callTool("get_profile", {});
	assert.equal(profile.isError, false);
	assert.match(profile.text, /用户喜欢喝乌龙茶/);
	assert.match(profile.text, /用户住在杭州/);

	const resource = (await request("resources/read", { uri: "nota://about" })).result as {
		contents: { uri: string; text: string }[];
	};
	assert.equal(resource.contents[0].uri, "nota://about");
	assert.match(resource.contents[0].text, /用户喜欢喝乌龙茶/);
	assert.equal(((await request("resources/read", { uri: "nota://unknown" })).error as { code: number }).code, -32602);
});

test("查记忆、看修改记录、撤销某一次、作废：和助理用的是同一套", async () => {
	assert.match((await callTool("recall", { query: "乌龙茶" })).text, /\[m001\] 用户喜欢喝乌龙茶/);
	assert.match((await callTool("recall", {})).text, /m002/);

	const history = (await callTool("memory_history", { limit: 5 })).text.split("\n");
	assert.equal(history.length, 2);
	assert.match(history[0], /^[0-9a-f]{7} .* 新增 m002 「用户住在杭州」$/);
	const sha = history[1].slice(0, 7);

	assert.equal((await callTool("undo_change", { change: sha })).text, "已撤销：新增 m001 「用户喜欢喝乌龙茶」");
	assert.match((await callTool("undo_change", { change: sha })).text, /已经撤销过了/);
	assert.match((await callTool("recall", { query: "乌龙茶" })).text, /没有匹配/);

	assert.match((await callTool("forget", { id: "m002", reason: "搬走了" })).text, /^已作废：\[m002\]/);
	assert.match((await callTool("recall", { query: "杭州", include_invalidated: true })).text, /已作废，原因：搬走了/);
	assert.equal((await callTool("forget", { id: "m999", reason: "x" })).isError, true);
});

test("不认识的方法和工具、坏掉的 JSON 都回错误，服务不会挂；输出里只有协议消息", async () => {
	assert.equal(((await request("prompts/list")).error as { code: number }).code, -32601);
	assert.equal(((await request("tools/call", { name: "rm_rf" })).error as { code: number }).code, -32602);
	server.stdin.write("这不是 JSON\n");
	assert.deepEqual((await request("ping")).result, {});
	for (const line of stdoutLines) assert.equal(JSON.parse(line).jsonrpc, "2.0");
});
