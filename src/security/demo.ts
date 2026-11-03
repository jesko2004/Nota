import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createToolConfirm } from "../channel.ts";
import { createTerminalChannel } from "../channels/terminal.ts";
import { createToolSecurityExtension } from "../extensions/tool-security.ts";
import { createFauxSession } from "../testing/faux-session.ts";
import type { AuditEntry } from "./audit.ts";
import type { TieredTool, ToolTier } from "./tiers.ts";

// 用假模型调用工具：不花钱、不联网，也不碰真实的 data 仓库。
// 不加参数：各级工具走一遍。加 --confirm：只演示一次 L2 确认，由你回答 y 或 n。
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

const confirmOnly = process.argv.includes("--confirm");
const tools = [demoTool("read_note", "L0"), demoTool("save_note", "L1"), demoTool("send_message", "L2"), demoTool("pay", "L3")];
const sendMessage: [string, Record<string, string>] = ["send_message", { text: "发给同事的消息" }];
const script: [string, Record<string, string>][] = confirmOnly
	? [sendMessage]
	: [
			["read_note", { text: "今天的待办" }],
			["save_note", { text: "周三交报告", password: "hunter2" }],
			sendMessage,
			["pay", { text: "付款 100 元" }],
			// Pi 内置的 read，这里故意误开，它没有级别。
			["read", { path: ".env" }],
		];

const dir = await mkdtemp(join(tmpdir(), "pa-security-demo-"));
const logsDir = join(dir, "logs");
const terminal = confirmOnly ? createTerminalChannel() : undefined;
const extension = createToolSecurityExtension({ tools, logsDir, confirm: terminal && createToolConfirm(() => terminal) });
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
	const lines = raw.trim().split("\n");
	const entries: AuditEntry[] = lines.map((line) => JSON.parse(line));

	if (confirmOnly) {
		const [entry] = entries;
		const ran = entry.durationMs === null ? "没有执行" : "已经执行";
		console.log(`\n结果：${entry.decision}，send_message ${ran}。`);
	} else {
		console.log("===== 每次调用的结果 =====");
		for (const entry of entries) {
			const ran = entry.durationMs === null ? "没执行" : "执行了";
			console.log(`${entry.tool}（${entry.tier ?? "无级别"}）：${entry.decision}，${ran}`);
			if (entry.isError) console.log(`    告诉模型：${entry.result}`);
		}
		console.log(`\n===== 审计日志原文 ${file} 的前两行（看 password 是否打码）=====`);
		console.log(lines.slice(0, 2).join("\n"));
	}
} finally {
	terminal?.close();
	harness.dispose();
	await rm(dir, { recursive: true, force: true });
}
