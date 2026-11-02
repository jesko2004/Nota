import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxText, fauxToolCall, Type } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { createToolSecurityExtension } from "../extensions/tool-security.ts";
import { createFauxSession } from "../testing/faux-session.ts";
import type { AuditEntry } from "./audit.ts";
import type { TieredTool, ToolTier } from "./tiers.ts";

// 用假模型依次调用各级工具：不花钱、不联网，也不碰真实的 data 仓库。
function demoTool(name: string, tier: ToolTier): TieredTool {
	return {
		tier,
		definition: defineTool({
			name,
			label: name,
			description: "演示用工具",
			parameters: Type.Object({ text: Type.Optional(Type.String()), password: Type.Optional(Type.String()) }),
			async execute() {
				return { content: [{ type: "text", text: "已执行" }], details: {} };
			},
		}),
	};
}

const tools = [
	demoTool("read_note", "L0"),
	demoTool("save_note", "L1"),
	demoTool("send_message", "L2"),
	demoTool("pay", "L3"),
];
const script: [string, Record<string, string>][] = [
	["read_note", { text: "今天的待办" }],
	["save_note", { text: "周三交报告", password: "hunter2" }],
	["send_message", { text: "发给同事的消息" }],
	["pay", { text: "付款 100 元" }],
	// Pi 内置的 read，这里故意误开，它没有级别。
	["read", { path: ".env" }],
];

const dir = await mkdtemp(join(tmpdir(), "pa-security-demo-"));
const logsDir = join(dir, "logs");
const extension = createToolSecurityExtension({ tools, logsDir });
const active = [...tools.map((tool) => tool.definition.name), "read"];
const harness = await createFauxSession(dir, [extension], active);

try {
	harness.faux.setResponses([
		...script.map(([name, args]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" })),
		fauxAssistantMessage([fauxText("演示结束")]),
	]);
	await harness.session.prompt("开始演示");

	const [file] = await readdir(logsDir);
	const raw = await readFile(join(logsDir, file), "utf8");
	const entries: AuditEntry[] = raw.trim().split("\n").map((line) => JSON.parse(line));

	console.log("===== 每次调用的结果 =====");
	for (const entry of entries) {
		const ran = entry.durationMs === null ? "没执行" : "执行了";
		console.log(`${entry.tool}（${entry.tier ?? "无级别"}）：${entry.decision}，${ran}`);
		if (entry.isError) console.log(`    告诉模型：${entry.result}`);
	}

	console.log(`\n===== 审计日志原文 ${file} 的前两行（看 password 是否打码）=====`);
	console.log(raw.trim().split("\n").slice(0, 2).join("\n"));
} finally {
	harness.dispose();
	await rm(dir, { recursive: true, force: true });
}
