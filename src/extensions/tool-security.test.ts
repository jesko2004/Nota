import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { AuditEntry } from "../security/audit.ts";
import type { ConfirmToolCall, TieredTool, ToolTier } from "../security/tiers.ts";
import { createFauxSession } from "../testing/faux-session.ts";
import { createToolSecurityExtension } from "./tool-security.ts";

let dir: string;
let logsDir: string;
let ran: string[];

function probe(name: string, tier: ToolTier): TieredTool {
	return {
		tier,
		definition: defineTool({
			name,
			label: name,
			description: "测试用工具",
			parameters: Type.Object({ note: Type.Optional(Type.String()), password: Type.Optional(Type.String()) }),
			async execute() {
				ran.push(name);
				return { content: [{ type: "text", text: `${name} 做完了` }], details: {} };
			},
		}),
	};
}

/** 让假模型调用一次 name，返回写下的审计日志。 */
async function callTool(
	tools: TieredTool[],
	name: string,
	args: Record<string, string> = {},
	options: { confirm?: ConfirmToolCall; active?: string[] } = {},
): Promise<AuditEntry[]> {
	const active = options.active ?? tools.map((tool) => tool.definition.name);
	const extension = createToolSecurityExtension({ tools, logsDir, confirm: options.confirm });
	const harness = await createFauxSession(dir, [extension], active);
	try {
		harness.faux.setResponses([
			fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("好")]),
		]);
		await harness.session.prompt("试一下");
	} finally {
		harness.dispose();
	}
	const [file] = await readdir(logsDir);
	const raw = await readFile(join(logsDir, file), "utf8");
	return raw
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
}

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "pa-security-"));
	logsDir = join(dir, "logs");
	ran = [];
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

for (const tier of ["L0", "L1"] as const) {
	test(`${tier} 自动执行并记日志`, async () => {
		const [entry] = await callTool([probe("tool", tier)], "tool");
		assert.deepEqual(ran, ["tool"]);
		assert.equal(entry.tool, "tool");
		assert.equal(entry.tier, tier);
		assert.equal(entry.decision, "自动放行");
		assert.equal(entry.result, "tool 做完了");
		assert.equal(entry.isError, false);
		assert.equal(typeof entry.durationMs, "number");
		assert.ok(!Number.isNaN(Date.parse(entry.time)));
	});
}

test("L2 没有确认渠道时不执行", async () => {
	const [entry] = await callTool([probe("send", "L2")], "send");
	assert.deepEqual(ran, []);
	assert.equal(entry.decision, "规则拦截");
	assert.equal(entry.isError, true);
	assert.equal(entry.durationMs, null);
	assert.match(entry.result, /需要用户确认/);
});

test("L2 用户同意才执行", async () => {
	const [entry] = await callTool([probe("send", "L2")], "send", {}, { confirm: async () => "approved" });
	assert.deepEqual(ran, ["send"]);
	assert.equal(entry.decision, "你同意");
});

test("L2 用户拒绝、超时、确认出错都不执行", async () => {
	const fail: ConfirmToolCall = async () => {
		throw new Error("飞书断线");
	};
	const cases: [ConfirmToolCall, string][] = [
		[async () => "rejected", "你拒绝"],
		[async () => "timeout", "超时"],
		[fail, "规则拦截"],
	];
	for (const [confirm, decision] of cases) {
		const entries = await callTool([probe("send", "L2")], "send", {}, { confirm });
		assert.equal(entries.at(-1)?.decision, decision);
	}
	assert.deepEqual(ran, []);
});

test("L3 直接拦截，并把原因告诉模型", async () => {
	const [entry] = await callTool([probe("pay", "L3")], "pay");
	assert.deepEqual(ran, []);
	assert.equal(entry.decision, "规则拦截");
	assert.match(entry.result, /被禁止使用/);
});

test("没标级别的工具被拦截，比如误开的 Pi 内置 read", async () => {
	const [entry] = await callTool([], "read", { path: "secret.txt" }, { active: ["read"] });
	assert.equal(entry.tier, null);
	assert.equal(entry.decision, "规则拦截");
	assert.match(entry.result, /没有标明级别/);
});

test("模型调用不存在的工具也记日志", async () => {
	const [entry] = await callTool([probe("tool", "L0")], "fabricated");
	assert.deepEqual(ran, []);
	assert.equal(entry.decision, "未执行");
	assert.equal(entry.isError, true);
});

test("工具列表为空时，模型拿不到任何工具，包括 Pi 内置的 bash", async () => {
	const extension = createToolSecurityExtension({ tools: [], logsDir });
	const harness = await createFauxSession(dir, [extension], []);
	try {
		assert.deepEqual(harness.session.getActiveToolNames(), []);
	} finally {
		harness.dispose();
	}
});

test("日志里的密码被打码", async () => {
	const [entry] = await callTool([probe("tool", "L1")], "tool", { note: "明文备注", password: "hunter2" });
	assert.deepEqual(entry.args, { note: "明文备注", password: "***" });
});
