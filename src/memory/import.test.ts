import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { parsePastedMemories, scanAgentMemories } from "./import.ts";
import type { Memory } from "./store.ts";

let tempDir: string;

beforeEach(async () => {
	tempDir = await mkdtemp(join(tmpdir(), "nota-import-"));
});

afterEach(async () => {
	await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
});

const mem = (content: string): Memory => ({
	id: "m001",
	content,
	type: "preference",
	status: "active",
	source: "手动记下，2026-12-10",
	importance: 3,
});

test("只读扫描 Claude Code、Codex、Cursor 记忆：防污染分类、自动去重、跳过密钥且不改动原文件", async () => {
	const claudeMemDir = join(tempDir, ".claude", "projects", "demo-proj", "memory");
	const codexDir = join(tempDir, ".codex");
	const cursorDir = join(tempDir, ".cursor", "rules");
	await mkdir(claudeMemDir, { recursive: true });
	await mkdir(codexDir, { recursive: true });
	await mkdir(cursorDir, { recursive: true });

	const claudeFile = join(claudeMemDir, "user_style.md");
	const originalClaude = [
		"---",
		"name: 用户沟通偏好",
		"type: feedback",
		"---",
		"- 回答问题先给结论，不要迎合",
		"- 不吃香菜",
		"- API key 是 sk-1234567890abcdef1234567890",
		"```bash",
		"npm run secret-code-block",
		"```",
	].join("\n");
	await writeFile(claudeFile, originalClaude, "utf8");

	const codexFile = join(codexDir, "AGENTS.md");
	await writeFile(
		codexFile,
		["# Rules", "- 运行 npm run test 检查 D:\\repo\\src\\index.ts 的构建命令", "- 偏好极简无重依赖方案"].join("\n"),
		"utf8",
	);

	await writeFile(join(cursorDir, "style.mdc"), "- 喜欢温暖纸面风格的界面", "utf8");

	const result = await scanAgentMemories([mem("不吃香菜")], { homeDir: tempDir });
	assert.equal(result.sources.length, 3);

	const contents = result.candidates.map((item) => item.content);
	// 密钥和代码块内容绝不会出现在候选列表中
	assert.equal(
		contents.some((text) => text.includes("sk-1234567890")),
		false,
	);
	assert.equal(
		contents.some((text) => text.includes("secret-code-block")),
		false,
	);

	// 个人习惯默认推荐勾选
	const styleItem = result.candidates.find((item) => item.content.includes("先给结论"));
	assert.equal(styleItem?.recommended, true);
	assert.equal(styleItem?.sourceLabel, "Claude Code");

	// 已有记忆标记 alreadyExists 且不默认勾选
	const dupItem = result.candidates.find((item) => item.content === "不吃香菜");
	assert.equal(dupItem?.alreadyExists, true);
	assert.equal(dupItem?.recommended, false);

	// 单项目构建命令默认不勾选（防污染全局）
	const projItem = result.candidates.find((item) => item.content.includes("npm run test"));
	assert.equal(projItem?.recommended, false);
	assert.match(projItem?.reason ?? "", /防污染/);

	// 100% 只读：原文件一字节未变
	assert.equal(await readFile(claudeFile, "utf8"), originalClaude);
});

test("支持解析粘贴的 JSON 与 Markdown 记忆内容", () => {
	const jsonRaw = JSON.stringify({
		memories: [
			{ content: "用户叫 Andy，平时主要在 Windows 上开发", type: "fact" },
			{ content: "偏好简洁中文沟通，先说结论", type: "preference" },
		],
	});
	const parsed = parsePastedMemories(jsonRaw, "Claude Code JSON", []);
	assert.equal(parsed.length, 2);
	assert.equal(parsed[0].type, "fact");
	assert.equal(parsed[1].type, "preference");
	assert.equal(parsed[0].sourceLabel, "Claude Code JSON");
});

test("防深层嵌套 JSON 栈溢出、跳过 Claude Code 的 Why/How to apply 说明行，并将 type: project 标为不默认勾选", () => {
	// 1. 深层嵌套 JSON 不应栈溢出
	const deepJson = `${"[".repeat(3000)}"深度嵌套文本"${"]".repeat(3000)}`;
	assert.doesNotThrow(() => parsePastedMemories(deepJson, "Deep", []));

	// 2. Claude Code project frontmatter + Why / How to apply 辅助说明行
	const claudeProjectNote = [
		"---",
		"name: video-plan",
		"type: project",
		"---",
		"第一集片长定为 14 秒，偏好先用中文对白。",
		"**Why:** 这是 2026-11-03 讨论时临时定的方向。",
		"**How to apply:** 每次写剧本前先核对片长。",
	].join("\n");
	const parsed = parsePastedMemories(claudeProjectNote, "Claude Code", []);
	assert.equal(parsed.length, 1);
	assert.equal(parsed[0].recommended, false);
	assert.match(parsed[0].reason ?? "", /防污染/);

	// 3. 含密钥的 sourceLabel 自动回退为默认来源名
	const scrubbed = parsePastedMemories("- 喜欢简洁中文回复", "sk-1234567890abcdef1234", []);
	assert.equal(scrubbed[0].sourceLabel, "手动粘贴");

	// 4. 即使在“全局习惯”标题下，明确含 npm run 命令的条目也必须默认不勾选防污染
	const underGlobalHeading = "# 全局习惯\n- 运行 npm run test 验证代码改动\n- 回答问题先给结论\n";
	const mixed = parsePastedMemories(underGlobalHeading, "Claude Code", []);
	assert.equal(mixed.find((item) => item.content.includes("npm run test"))?.recommended, false);
	assert.equal(mixed.find((item) => item.content.includes("先给结论"))?.recommended, true);
});
