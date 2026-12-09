import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { promisify } from "node:util";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createToolSecurityExtension } from "../extensions/tool-security.ts";
import { createMemoryRepository } from "../memory/repository.ts";
import type { AuditEntry } from "../security/audit.ts";
import type { ConfirmationResult, ToolCallRequest } from "../security/tiers.ts";
import { createFauxSession } from "../testing/faux-session.ts";
import { createMemoryTools } from "./memory.ts";

const run = promisify(execFile);

let repo: string;
let memoriesDir: string;
let logsDir: string;
// 作废和记下相反的话会先问用户。测试里默认同意，并记下问了什么。
let asked: ToolCallRequest[];
let confirmAnswer: ConfirmationResult;

async function git(...args: string[]): Promise<string> {
	const { stdout } = await run("git", args, { cwd: repo });
	return stdout.trim();
}

interface ToolOutcome {
	text: string;
	isError: boolean;
}

/** 让假模型依次调用工具，走完真实的分级、记忆写入和 Git 提交，返回每次调用的结果。 */
async function callTools(...calls: [string, Record<string, string | number | boolean>][]): Promise<ToolOutcome[]> {
	const tools = createMemoryTools(createMemoryRepository(memoriesDir));
	const names = tools.map((tool) => tool.definition.name);
	const confirm = async (call: ToolCallRequest) => {
		asked.push(call);
		return confirmAnswer;
	};
	const harness = await createFauxSession(repo, [createToolSecurityExtension({ tools, logsDir, confirm })], names);
	try {
		harness.faux.setResponses([
			...calls.map(([name, args]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" })),
			fauxAssistantMessage([fauxText("好")]),
		]);
		await harness.session.prompt("试一下");
		const outcomes: ToolOutcome[] = [];
		for (const message of harness.session.state.messages) {
			if (message.role !== "toolResult") continue;
			const text = message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
			outcomes.push({ text, isError: message.isError });
		}
		return outcomes;
	} finally {
		harness.dispose();
	}
}

const memoryCommits = async () => (await git("log", "--format=%s", "--grep=^memory:")).split("\n").filter(Boolean);

beforeEach(async () => {
	asked = [];
	confirmAnswer = "approved";
	repo = await mkdtemp(join(tmpdir(), "pa-tools-"));
	memoriesDir = join(repo, "memories");
	logsDir = join(repo, "logs");
	await mkdir(memoriesDir);
	await git("init", "-q");
	await git("config", "user.name", "测试");
	await git("config", "user.email", "test@example.com");
	await writeFile(join(repo, ".gitignore"), "auth.json\nlogs/\n");
	await git("add", ".gitignore");
	await git("commit", "-q", "-m", "init");
});

afterEach(async () => {
	await rm(repo, { recursive: true, force: true });
});

test("remember 写进文件并生成提交，来源带会话编号和日期", async () => {
	const [result] = await callTools(["remember", { content: "不吃香菜", type: "preference", importance: 4 }]);
	assert.equal(result.isError, false);
	// 测试里的会话没有用户说过这句话，所以出处是“推断”。
	assert.match(result.text, /^已记住：\[m001\] 不吃香菜（preference，\d{4}-\d{2}-\d{2}，推断，待核实）$/);

	const raw = await readFile(join(memoriesDir, "preference.md"), "utf8");
	assert.match(raw, /- source: 会话 \S+，\d{4}-\d{2}-\d{2}\n- importance: 4\n- origin: inferred\n/);
	const commits = await memoryCommits();
	assert.equal(commits.length, 1);
	assert.match(commits[0], /^memory: 新增 m001 「不吃香菜」（来自会话 /);
});

test("重复的内容不新增、不提交", async () => {
	const [, second] = await callTools(
		["remember", { content: "不吃香菜", type: "preference" }],
		["remember", { content: "不吃香菜", type: "preference" }],
	);
	assert.match(second.text, /^已经记过了：\[m001\]/);
	assert.equal((await memoryCommits()).length, 1);
});

test("作废后再记同样的内容，算新的一条", async () => {
	const results = await callTools(
		["remember", { content: "不吃香菜", type: "preference" }],
		["forget", { id: "m001", reason: "现在吃了" }],
		["remember", { content: "不吃香菜", type: "preference" }],
	);
	assert.match(results[2].text, /^已记住：\[m002\]/);
});

test("密码和密钥记不进去，也不留下提交", async () => {
	const results = await callTools(
		["remember", { content: "我的密码是 hunter2", type: "fact" }],
		["remember", { content: "key 是 sk-abcdefgh12345678", type: "fact" }],
	);
	for (const result of results) {
		assert.equal(result.isError, true);
		assert.match(result.text, /不能记住/);
	}
	assert.deepEqual(await readdir(memoriesDir), []);
	assert.deepEqual(await memoryCommits(), []);
});

test("recall 只查生效的；要求时连已作废的一起查", async () => {
	const results = await callTools(
		["remember", { content: "住在波士顿", type: "fact" }],
		["remember", { content: "住在上海", type: "fact" }],
		["forget", { id: "m001", reason: "搬家了", replaced_by: "m002" }],
		["recall", { query: "住在" }],
		["recall", { query: "住在", include_invalidated: true }],
	);
	assert.match(results[3].text, /^\[m002\] 住在上海/);
	assert.doesNotMatch(results[3].text, /波士顿/);
	assert.match(results[4].text, /\[m001\] 住在波士顿.* 已作废，由 m002 取代，原因：搬家了/);
});

test("recall 没匹配时给出最重要的几条，记忆库为空时如实说", async () => {
	const [empty, , fallback] = await callTools(
		["recall", { query: "忌口" }],
		["remember", { content: "不吃香菜", type: "preference" }],
		["recall", { query: "忌口" }],
	);
	assert.equal(empty.text, "记忆库里还没有内容。");
	assert.match(fallback.text, /没有匹配“忌口”的记忆。最重要的几条是：\n\[m001\] 不吃香菜/);
});

test("forget 作废记忆并生成提交；编号不存在时报错", async () => {
	const results = await callTools(
		["remember", { content: "住在波士顿", type: "fact" }],
		["forget", { id: "m001", reason: "搬家了" }],
		["forget", { id: "m999", reason: "瞎猜的" }],
	);
	assert.match(results[1].text, /^已作废：\[m001\]/);
	assert.equal(results[2].isError, true);
	assert.match(results[2].text, /找不到记忆 m999/);
	assert.match((await memoryCommits())[0], /^memory: 作废 m001 「住在波士顿」，原因：搬家了/);
});

test("每次调用都进审计日志，级别正确", async () => {
	await callTools(
		["remember", { content: "不吃香菜", type: "preference" }],
		["recall", { query: "香菜" }],
		["forget", { id: "m001", reason: "现在吃了" }],
	);
	const [file] = await readdir(logsDir);
	const entries: AuditEntry[] = (await readFile(join(logsDir, file), "utf8"))
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.deepEqual(
		entries.map((entry) => [entry.tool, entry.tier, entry.decision]),
		[
			["remember", "L1", "自动放行"],
			["recall", "L0", "自动放行"],
			["forget", "L1", "你同意"],
		],
	);
});

test("记忆提交不带上日志和会话等其他文件", async () => {
	await writeFile(join(repo, "profile.json"), "{}");
	await callTools(["remember", { content: "不吃香菜", type: "preference" }]);
	assert.equal(await git("show", "--format=", "--name-only", "HEAD"), "memories/preference.md");
});

test("看偏好变化：按时间列出相关记忆、作废原因和取代者，最后写现在生效的", async () => {
	const results = await callTools(
		["remember", { content: "偏爱乌龙茶", type: "preference" }],
		["remember", { content: "改喝咖啡", type: "preference" }],
		["forget", { id: "m001", reason: "说不喝茶了", replaced_by: "m002" }],
		["preference_timeline", { topic: "乌龙茶" }],
		["preference_timeline", { topic: "滑雪" }],
	);
	const lines = results[3].text.split("\n");
	assert.equal(lines[0], "“乌龙茶”的变化，从早到晚：");
	assert.match(lines[1], /记下 \[m001\] 偏爱乌龙茶/);
	assert.match(results[3].text, /作废 \[m001\] 偏爱乌龙茶，由 m002 取代，原因：说不喝茶了/);
	assert.match(results[3].text, /记下 \[m002\] 改喝咖啡/);
	assert.equal(lines.at(-1), "现在生效：[m002] 改喝咖啡");
	assert.match(results[4].text, /没有和“滑雪”有关的记忆/);
});

test("作废前先问，问题写成人话：作废哪一条、为什么、被谁取代；拒绝就不动", async () => {
	await callTools(["remember", { content: "喜欢喝茶", type: "preference" }], ["remember", { content: "改喝咖啡", type: "preference" }]);
	confirmAnswer = "rejected";
	await callTools(["forget", { id: "m001", reason: "说不喝茶了", replaced_by: "m002" }]);
	assert.equal(asked.at(-1)?.confirmation?.question, "要作废“喜欢喝茶”吗？");
	assert.deepEqual(asked.at(-1)?.confirmation?.details, ["原因：说不喝茶了", "由 m002「改喝咖啡」取代"]);
	const [tea] = await createMemoryRepository(memoriesDir).read();
	assert.equal(tea.status, "active");
});

test("记下和旧记忆相反的话：先问要不要取代；同意就记新的、作废旧的，拒绝就都不动", async () => {
	await callTools(["remember", { content: "喜欢喝茶", type: "preference" }]);
	assert.equal(asked.length, 0);

	confirmAnswer = "rejected";
	await callTools(["remember", { content: "不喜欢喝茶", type: "preference" }]);
	assert.equal(asked.at(-1)?.confirmation?.question, "以前记的是“喜欢喝茶”，和要记的“不喜欢喝茶”说法相反。要记下新的、作废旧的吗？");
	assert.deepEqual(
		(await createMemoryRepository(memoriesDir).read()).map((memory) => memory.content),
		["喜欢喝茶"],
	);

	confirmAnswer = "approved";
	const [result] = await callTools(["remember", { content: "不喜欢喝茶", type: "preference" }]);
	assert.match(result.text, /并作废了相反的旧记忆 \[m001\] 喜欢喝茶/);
	const [old, next] = await createMemoryRepository(memoriesDir).read();
	assert.equal(old.status, "invalidated");
	assert.equal(old.replacedBy, next.id);
	assert.equal(next.content, "不喜欢喝茶");
});
