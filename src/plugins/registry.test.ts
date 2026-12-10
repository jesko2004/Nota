import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { Assistant } from "../assistant.ts";
import { loadConfig } from "../config.ts";
import { createToolSecurityExtension } from "../extensions/tool-security.ts";
import { createMemoryRepository } from "../memory/repository.ts";
import type { TieredTool, ToolTier } from "../security/tiers.ts";
import { createFauxSession } from "../testing/faux-session.ts";
import type { Plugin, PluginContext } from "./api.ts";
import { BUILTIN_PLUGINS } from "./builtin.ts";
import { createPluginRegistry } from "./registry.ts";

let dir: string;
let context: PluginContext;
let alerts: string[];

const assistant: Assistant = {
	isChatReady: () => true,
	async handleMessage() {},
	async forgetMemory() {},
	ledger: async () => ({ memories: [], entries: [] }),
	timeline: async (topic) => (topic ? { events: [] } : { groups: [] }),
	undoChange: async () => "",
	invalidateMemory: async () => "",
	addMemory: async () => "",
	importMemories: async () => ({ added: 0, skipped: 0, message: "" }),
	stop: async () => false,
	async setIncognito() {},
	isIncognito: () => false,
	editMemory: async () => "",
	reviewMemory: async () => "",
	exportMemories: async () => "",
	contextSnippet: async () => "",
	exclusive: (task) => task(),
	async close() {},
};

const toolNamed = (name: string, tier: ToolTier, onRun: () => void = () => undefined): TieredTool => ({
	tier,
	definition: defineTool({
		name,
		label: name,
		description: "测试用工具",
		parameters: Type.Object({}),
		async execute() {
			onRun();
			return { content: [{ type: "text", text: "做完了" }], details: {} };
		},
	}),
});

const pluginWith = (id: string, register: Plugin["register"]): Plugin => ({ id, register });

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "pa-plugins-"));
	alerts = [];
	context = {
		config: loadConfig({ DEEPSEEK_API_KEY: "sk-test" }),
		memories: createMemoryRepository(join(dir, "memories")),
		dataDir: dir,
		logsDir: join(dir, "logs"),
		alert: (text) => alerts.push(text),
	};
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});

test("内置插件：工具、渠道和后台服务都登记上了，功能和以前一样", async () => {
	const registry = createPluginRegistry(BUILTIN_PLUGINS, context);
	const tiers = Object.fromEntries(registry.tools.map((tool) => [tool.definition.name, tool.tier]));
	assert.deepEqual(tiers, {
		remember: "L1",
		recall: "L0",
		forget: "L1",
		preference_timeline: "L0",
		search_conversations: "L0",
		web_search: "L0",
		read_page: "L0",
	});
	assert.equal(registry.tools.find((tool) => tool.definition.name === "read_page")?.external, true);
	assert.equal(registry.channel("web").id, "web");
	const lines = await registry.statusLines();
	assert.match(lines[0], /^备份：还没备份过/);
	assert.equal(lines[1], "心跳：没设置");
});

test("新工具只写一个插件，就能被模型调用，也照样按级别确认", async () => {
	let runs = 0;
	const plugin = pluginWith("weather", (api) => api.registerTool(toolNamed("get_weather", "L2", () => runs++)));
	const registry = createPluginRegistry([plugin], context);
	const asked: string[] = [];
	const harness = await createFauxSession(
		dir,
		[
			createToolSecurityExtension({
				tools: registry.tools,
				logsDir: context.logsDir,
				confirm: async (call) => {
					asked.push(call.name);
					return "approved";
				},
			}),
		],
		registry.tools.map((tool) => tool.definition.name),
	);
	harness.faux.setResponses([
		fauxAssistantMessage([fauxToolCall("get_weather", {})], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("晴")]),
	]);
	await harness.session.prompt("今天天气");
	assert.deepEqual(asked, ["get_weather"]);
	assert.equal(runs, 1);
	harness.dispose();
	harness.faux.unregister();
});

test("工具没标级别、名字重复，启动时就报错并说清是哪个插件", () => {
	const noTier = pluginWith("bad", (api) => api.registerTool({ ...toolNamed("x", "L0"), tier: undefined as never }));
	assert.throws(() => createPluginRegistry([noTier], context), /插件 bad 注册失败：工具 x 没有标明级别/);

	const first = pluginWith("first", (api) => api.registerTool(toolNamed("x", "L0")));
	const second = pluginWith("second", (api) => api.registerTool(toolNamed("x", "L1")));
	assert.throws(() => createPluginRegistry([first, second], context), /插件 second 注册失败：工具 x 重复了/);
});

test("插件编号、渠道、服务重复都报错", () => {
	const empty = pluginWith("same", () => undefined);
	assert.throws(() => createPluginRegistry([empty, empty], context), /插件 same 注册失败：编号重复了/);

	const channel = { id: "chat", start: async () => ({ stop() {} }) };
	const twoChannels = pluginWith("c", (api) => {
		api.registerChannel(channel);
		api.registerChannel(channel);
	});
	assert.throws(() => createPluginRegistry([twoChannels], context), /渠道 chat 重复了/);

	const service = { id: "job", start() {} };
	const twoServices = pluginWith("s", (api) => {
		api.registerService(service);
		api.registerService(service);
	});
	assert.throws(() => createPluginRegistry([twoServices], context), /服务 job 重复了/);
});

test("找不到渠道时说明有哪些可用", () => {
	const registry = createPluginRegistry(
		[pluginWith("c", (api) => api.registerChannel({ id: "chat", start: async () => ({ stop() {} }) }))],
		context,
	);
	assert.throws(() => registry.channel("feishu"), /没有渠道 feishu，可以用的有：chat/);
});

test("后台服务能启动，能发提醒，/status 按登记顺序显示，没有状况的不显示", async () => {
	const started: string[] = [];
	const plugin = pluginWith("jobs", (api) => {
		api.registerService({
			id: "a",
			start() {
				started.push("a");
				api.context.alert("出事了");
			},
			status: () => "甲：正常",
		});
		api.registerService({ id: "b", start: () => void started.push("b") });
		api.registerService({ id: "c", start: () => void started.push("c"), status: async () => "丙：正常" });
	});
	const registry = createPluginRegistry([plugin], context);
	assert.deepEqual(started, []);
	await registry.startServices(assistant);
	assert.deepEqual(started, ["a", "b", "c"]);
	assert.deepEqual(alerts, ["出事了"]);
	assert.deepEqual(await registry.statusLines(), ["甲：正常", "丙：正常"]);
});
