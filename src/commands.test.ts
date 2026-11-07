import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { promisify } from "node:util";
import { type CommandContext, runCommand } from "./commands.ts";
import { createMemoryRepository, type MemoryRepository } from "./memory/repository.ts";

const run = promisify(execFile);

let repo: string;
let dir: string;
let memories: MemoryRepository;
let context: CommandContext;
let answer: boolean;
let questions: string[];
let undone: string[];

async function git(...args: string[]): Promise<string> {
	const { stdout } = await run("git", args, { cwd: repo });
	return stdout.trim();
}

const add = (content: string, type: "fact" | "preference" = "preference") => memories.add({ content, type, source: "会话 s，2026-11-02" });

beforeEach(async () => {
	repo = await mkdtemp(join(tmpdir(), "pa-commands-"));
	dir = join(repo, "memories");
	await mkdir(dir);
	await git("init", "-q");
	await git("config", "user.name", "测试");
	await git("config", "user.email", "test@example.com");
	await writeFile(join(repo, ".gitignore"), "logs/\n");
	// 和真实的 data 仓库一样不转换换行，否则在 Windows 上 revert 后文件会变成 CRLF。
	await writeFile(join(repo, ".gitattributes"), "* -text\n");
	await git("add", ".gitignore", ".gitattributes");
	await git("commit", "-q", "-m", "init");
	memories = createMemoryRepository(dir);
	answer = true;
	questions = [];
	undone = [];
	context = {
		memoriesDir: dir,
		readMemories: () => memories.read(),
		confirm: async (question) => {
			questions.push(question);
			return answer;
		},
		onUndone: (description) => undone.push(description),
		usageReport: async () => "今天花了很少",
		statusReport: async () => "一切正常",
	};
});

test("/help 分层：三个特色指令在最上面，合并掉的 /history 不再列出", async () => {
	const help = await runCommand("/help", context);
	assert.match(help, /^特色指令\n\/memory .*\n\/back .*\n\/undo /);
	assert.doesNotMatch(help, /\/history/);
	assert.match(await runCommand("/nope", context), /^不认识 \/nope。\n\n特色指令/);
});

test("撤销后，修改记录里能看到撤销了哪一条", async () => {
	await add("喜欢喝茶");
	await runCommand("/undo", context);
	assert.match(await runCommand("/memory 喝茶", context), /撤销了：新增 m001 「喜欢喝茶」/);
});

test("/cost 和 /status 显示对应内容，/help 里都有", async () => {
	assert.equal(await runCommand("/cost", context), "今天花了很少");
	assert.equal(await runCommand("/status", context), "一切正常");
	assert.match(await runCommand("/help", context), /\/cost/);
	assert.match(await runCommand("/help", context), /\/status/);
});

afterEach(async () => {
	await rm(repo, { recursive: true, force: true });
});

test("/memory 列出生效的记忆，已作废的不算；带关键词时只列相关的", async () => {
	assert.equal(await runCommand("/memory", context), "还没有记忆。");
	await add("喜欢喝茶");
	await add("住在上海", "fact");
	await add("爱吃辣");
	await memories.invalidate("m003", { reason: "x" });

	assert.equal(
		await runCommand("/memory", context),
		"偏好（1）\n- [m001] 喜欢喝茶（11 月 2 日）\n\n事实（1）\n- [m002] 住在上海（11 月 2 日）",
	);

	const tea = await runCommand("/memory 喝茶", context);
	assert.match(tea, /^相关记忆\n- \[m001\] 喜欢喝茶（11 月 2 日）\n\n修改记录\n\d{4}-\d{2}-\d{2} 新增 m001 「喜欢喝茶」$/);
	assert.equal(await runCommand("/memory 跑步", context), "没有和“跑步”相关的记忆。");

	const spicy = await runCommand("/memory 爱吃辣", context);
	assert.match(spicy, /^现在没有生效的相关记忆。\n\n修改记录\n/);
	assert.match(spicy, /作废 m003 「爱吃辣」/);
});

test("/history 最新的在前，只看记忆的改动；带关键词时查内容变化", async () => {
	assert.equal(await runCommand("/history", context), "还没有修改历史。");
	await add("喜欢喝茶");
	await add("住在上海", "fact");
	await writeFile(join(repo, "profile.json"), "{}");
	await git("add", "profile.json");
	await git("commit", "-q", "-m", "profile: 改画像");

	const lines = (await runCommand("/history", context)).split("\n");
	assert.equal(lines.length, 2);
	assert.match(lines[0], /^\d{4}-\d{2}-\d{2} 新增 m002 「住在上海」$/);
	assert.match(lines[1], /新增 m001 「喜欢喝茶」/);

	const filtered = await runCommand("/history 喝茶", context);
	assert.match(filtered, /m001/);
	assert.doesNotMatch(filtered, /m002/);
	assert.equal(await runCommand("/history 跑步", context), "没有和“跑步”相关的修改。");
});

test("/undo 让文件恢复原样，并留下一条撤销记录", async () => {
	await add("喜欢喝茶");
	const before = await readFile(join(dir, "preference.md"), "utf8");
	await add("爱吃辣");

	assert.match(await runCommand("/undo", context), /^已撤销：新增 m002 「爱吃辣」/);
	assert.equal(await readFile(join(dir, "preference.md"), "utf8"), before);
	assert.match(await git("log", "-1", "--format=%s"), /^Revert "memory: 新增 m002/);
});

test("/undo 先问清撤销哪一条，说法去掉会话编号；不同意就不动", async () => {
	await add("喜欢喝茶");
	answer = false;
	assert.equal(await runCommand("/undo", context), "");
	assert.deepEqual(questions, ["要撤销“新增 m001 「喜欢喝茶」”吗？"]);
	assert.equal((await memories.read()).length, 1);
	assert.deepEqual(undone, []);

	answer = true;
	assert.equal(await runCommand("/undo", context), "已撤销：新增 m001 「喜欢喝茶」");
	assert.deepEqual(await memories.read(), []);
	assert.deepEqual(undone, ["新增 m001 「喜欢喝茶」"]);
});

test("连续 /undo 一步步往前退，不会撤销上一次撤销；退到头会说明", async () => {
	await add("第一条");
	await add("第二条");
	await memories.invalidate("m001", { reason: "x" });

	assert.match(await runCommand("/undo", context), /作废 m001/);
	assert.equal((await memories.read()).find((m) => m.id === "m001")?.status, "active");
	assert.match(await runCommand("/undo", context), /新增 m002/);
	assert.match(await runCommand("/undo", context), /新增 m001/);
	assert.deepEqual(await memories.read(), []);
	assert.equal(await runCommand("/undo", context), "没有可以撤销的记忆变化。");
});

test("撤销之后再记的新内容，也能撤销", async () => {
	await add("第一条");
	await runCommand("/undo", context);
	await add("第二条");
	assert.match(await runCommand("/undo", context), /第二条/);
});

test("文件有没提交的手动修改时不撤销，文件保持原样", async () => {
	await add("喜欢喝茶");
	const path = join(dir, "preference.md");
	const edited = `${await readFile(path, "utf8")}\n用户手写的一行\n`;
	await writeFile(path, edited);

	await assert.rejects(runCommand("/undo", context), /撤销不了/);
	assert.equal(await readFile(path, "utf8"), edited);
	assert.equal(await git("rev-list", "--count", "HEAD"), "2");
});

test("/help 和不认识的命令", async () => {
	assert.match(await runCommand("/help", context), /\/undo/);
	assert.match(await runCommand("/oops", context), /不认识 \/oops/);
});
