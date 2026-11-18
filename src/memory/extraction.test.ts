import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { promisify } from "node:util";
import type { AgentMessage } from "../conversation.ts";
import { buildTranscript, createMemoryExtractor, parseExtraction } from "./extraction.ts";
import { createMemoryRepository } from "./repository.ts";
import type { Memory } from "./store.ts";

const run = promisify(execFile);

let repo: string;
let memoriesDir: string;
let logsDir: string;
let promptPath: string;
let reply: string;
let prompts: string[];

const chat: AgentMessage[] = [
	{ role: "user", content: "我下周要去东京出差", timestamp: 1 },
	{ role: "custom", customType: "turn_context", content: "<turn_context>当前时间</turn_context>", display: false, timestamp: 2 },
	{
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "想一想" },
			{ type: "text", text: "好的，一路顺风" },
		],
		timestamp: 3,
	} as AgentMessage,
];

const repository = () => createMemoryRepository(memoriesDir);

async function git(...args: string[]): Promise<string> {
	const { stdout } = await run("git", args, { cwd: repo });
	return stdout.trim();
}

async function extract(messages = chat, undone?: string[]) {
	const extractor = createMemoryExtractor({
		memoriesDir,
		logsDir,
		promptPath,
		ownerName: async () => "小明",
		complete: async (prompt) => {
			prompts.push(prompt);
			return reply;
		},
	});
	return extractor(messages, "s_0120", undone);
}

const empty = { add: [], update: [], invalidate: [] };
const commitCount = async () => Number(await git("rev-list", "--count", "HEAD"));
const byId = async (id: string): Promise<Memory | undefined> => (await repository().read()).find((m) => m.id === id);

async function extractionLog(): Promise<Record<string, unknown>[]> {
	const raw = await readFile(join(logsDir, "extractions.jsonl"), "utf8");
	return raw
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
}

beforeEach(async () => {
	repo = await mkdtemp(join(tmpdir(), "pa-extract-"));
	memoriesDir = join(repo, "memories");
	logsDir = join(repo, "logs");
	promptPath = join(repo, "extract.md");
	await mkdir(memoriesDir);
	prompts = [];
	reply = JSON.stringify(empty);
	await writeFile(promptPath, "现在 {{now}}\n撤销过：\n{{undone}}\n已有：\n{{related_memories}}\n对话：\n{{transcript}}");
	await writeFile(join(repo, ".gitignore"), "logs/\nextract.md\n");
	await git("init", "-q");
	await git("config", "user.name", "测试");
	await git("config", "user.email", "test@example.com");
	await git("add", ".gitignore");
	await git("commit", "-q", "-m", "init");
});

afterEach(async () => {
	await rm(repo, { recursive: true, force: true });
});

test("文字稿只留两人说的话，不带记忆和思考过程", () => {
	assert.equal(buildTranscript(chat), "用户：我下周要去东京出差\n助理：好的，一路顺风");
});

test("不到一问一答时不调用模型", async () => {
	assert.equal(await extract([chat[0]]), undefined);
	assert.deepEqual(prompts, []);
});

test("模型回复前后多说几句、包了代码块也能解析；缺列表时报错", () => {
	const fenced = '好的：\n```json\n{"add":[],"update":[],"invalidate":[]}\n```\n以上。';
	assert.deepEqual(parseExtraction(fenced).add, []);
	assert.throws(() => parseExtraction("没什么要记的"), /没有 JSON/);
	assert.throws(() => parseExtraction('{"add":[]}'), /缺少/);
});

test("提示词填入对话、相关记忆和时间", async () => {
	await repository().add({ content: "常去东京出差", type: "fact", source: "s" });
	await extract();
	assert.match(prompts[0], /已有：\n\[m001\] 常去东京出差/);
	assert.match(prompts[0], /对话：\n小明：我下周要去东京出差/);
	assert.doesNotMatch(prompts[0], /\{\{/);
});

test("关键词匹配不上的旧记忆也给模型看，匹配到的排前面", async () => {
	const memories = repository();
	await memories.add({ content: "住在波士顿", type: "fact", source: "s", importance: 5 });
	await memories.add({ content: "常去东京出差", type: "fact", source: "s", importance: 1 });
	await memories.invalidate("m001", { reason: "x" });
	await memories.add({ content: "喜欢喝茶", type: "preference", source: "s", importance: 5 });
	await extract();
	assert.match(prompts[0], /已有：\n\[m002\] 常去东京出差.*\n\[m003\] 喜欢喝茶/);
	assert.doesNotMatch(prompts[0], /波士顿/);
});

test("读过外部内容的对话：提示模型只记用户的话，记忆标明来源，画像建议不采纳", async () => {
	const withPage = [
		...chat,
		{
			role: "toolResult",
			toolCallId: "c1",
			toolName: "read_page",
			content: [{ type: "text", text: "网页" }],
			isError: false,
			timestamp: 0,
		},
	] as NonNullable<Parameters<typeof extract>[0]>;
	reply = JSON.stringify({
		...empty,
		add: [{ content: "小明下周去东京", type: "event" }],
		profile_suggestions: [{ field: "city", value: "东京" }],
	});
	const extractor = createMemoryExtractor({
		memoriesDir,
		logsDir,
		promptPath,
		ownerName: async () => "小明",
		externalTools: ["read_page"],
		complete: async (prompt) => {
			prompts.push(prompt);
			return reply;
		},
	});
	await extractor(withPage, "s_0120");
	assert.match(prompts[0], /只记用户自己说的事/);
	assert.match((await repository().read())[0].source, /这段对话读过外部内容/);
	assert.deepEqual((await extractionLog()).at(-1)?.profile_suggestions, []);

	prompts.length = 0;
	await extract(withPage);
	assert.doesNotMatch(prompts[0], /只记用户自己说的事/);
});

test("文字稿用用户的名字，撤销过的变化也告诉模型", async () => {
	await extract(chat, ["新增 m006 「喜欢吃苹果」"]);
	assert.match(prompts[0], /对话：\n小明：我下周要去东京出差\n助理：/);
	assert.match(prompts[0], /撤销过：\n新增 m006 「喜欢吃苹果」/);
	prompts.length = 0;
	await extract();
	assert.match(prompts[0], /撤销过：\n（没有）/);
});

test("新增直接记，一个提交；更新和作废不动旧记忆，交给用户确认", async () => {
	const memories = repository();
	await memories.add({ content: "住在波士顿", type: "fact", source: "s", importance: 4 });
	await memories.add({ content: "喜欢喝咖啡", type: "preference", source: "s" });
	const before = await commitCount();

	reply = JSON.stringify({
		add: [{ content: "下周去东京出差", type: "event", importance: 3, evidence: "我下周要去东京出差" }],
		update: [{ id: "m001", content: "住在上海", reason: "搬家了" }],
		invalidate: [{ id: "m002", reason: "现在喝茶了", replaced_by: "add[0]" }],
	});
	const summary = await extract();

	assert.deepEqual({ ...summary, conflicts: undefined }, { added: 1, updated: 0, invalidated: 0, skipped: 0, conflicts: undefined });
	assert.equal(await commitCount(), before + 1);
	assert.equal(await git("log", "-1", "--format=%s"), "memory: 对话提炼，新增 1 条，更新 0 条，作废 0 条");
	assert.equal(await git("status", "--porcelain", "--", "memories"), "");
	assert.equal((await byId("m003"))?.content, "下周去东京出差");
	assert.match((await byId("m003"))?.source ?? "", /^会话 s_0120，\d{4}-\d{2}-\d{2}$/);

	// 旧记忆都还在、还生效。
	assert.equal((await byId("m001"))?.status, "active");
	assert.equal((await byId("m002"))?.status, "active");
	const [update, invalidation] = summary?.conflicts ?? [];
	assert.equal(update.oldId, "m001");
	assert.equal(update.oldContent, "住在波士顿");
	assert.equal(update.newContent, "住在上海");
	assert.equal(update.type, "fact");
	assert.equal(update.importance, 4);
	assert.equal(update.reason, "搬家了");
	assert.match(update.source ?? "", /^会话 s_0120，/);
	assert.deepEqual(
		{ ...invalidation },
		{ oldId: "m002", oldContent: "喜欢喝咖啡", reason: "现在喝茶了", replacedBy: "m003", replacedByContent: "下周去东京出差" },
	);
});

test("新内容和旧记忆说反了：不直接记，交给用户确认要不要取代旧的", async () => {
	await repository().add({ content: "小明喜欢吃辣", type: "preference", source: "s" });
	reply = JSON.stringify({ ...empty, add: [{ content: "小明不吃辣", type: "preference" }] });
	const summary = await extract();
	assert.equal(summary?.added, 0);
	assert.equal(summary?.conflicts?.[0].oldContent, "小明喜欢吃辣");
	assert.equal(summary?.conflicts?.[0].newContent, "小明不吃辣");
	assert.deepEqual(
		(await repository().read()).map((memory) => [memory.content, memory.status]),
		[["小明喜欢吃辣", "active"]],
	);
});

test("模型不听话时，撤销过的内容也记不回来，其他内容照常", async () => {
	reply = JSON.stringify({
		...empty,
		add: [
			{ content: "小明 喜欢吃桃子！", type: "preference" },
			{ content: "小明下周去东京", type: "event" },
		],
	});
	const summary = await extract(chat, ["新增 m006 「小明喜欢吃桃子」", "新增 m006 「小明喜欢吃桃子」"]);
	assert.deepEqual(summary, { added: 1, updated: 0, invalidated: 0, skipped: 1 });
	assert.deepEqual(
		(await repository().read()).map((memory) => memory.content),
		["小明下周去东京"],
	);
});

test("多加几个字也拦得住；意思相反的新内容不会被误拦", async () => {
	reply = JSON.stringify({
		...empty,
		add: [
			{ content: "小明喜欢吃桃子，挑水果、点甜品时优先选桃子", type: "preference" },
			{ content: "喜欢吃桃子", type: "preference" },
			{ content: "小明不喜欢吃桃子", type: "preference" },
		],
	});
	const summary = await extract(chat, ["新增 m006 「小明喜欢吃桃子」"]);
	assert.equal(summary?.skipped, 2);
	assert.deepEqual(
		(await repository().read()).map((memory) => memory.content),
		["小明不喜欢吃桃子"],
	);
});

test("更新成撤销过的内容也不行，旧记忆保持原样", async () => {
	await repository().add({ content: "喜欢吃苹果", type: "preference", source: "s" });
	reply = JSON.stringify({ ...empty, update: [{ id: "m001", content: "喜欢吃桃子", reason: "改口了" }] });
	const summary = await extract(chat, ["新增 m006 「喜欢吃桃子」"]);
	assert.equal(summary?.updated, 0);
	assert.equal(summary?.skipped, 1);
	assert.equal((await repository().read())[0].status, "active");
});

test("作废过的内容，同一段对话的提炼也记不回来", async () => {
	reply = JSON.stringify({ ...empty, add: [{ content: "喜欢喝茶", type: "preference" }] });
	const summary = await extract(chat, ["作废 m001 「喜欢喝茶」"]);
	assert.equal(summary?.added, 0);
});

test("整批提炼能用一次 git revert 撤销", async () => {
	await repository().add({ content: "住在波士顿", type: "fact", source: "s" });
	reply = JSON.stringify({
		...empty,
		add: [
			{ content: "下周去东京出差", type: "event" },
			{ content: "养了一只猫", type: "fact" },
		],
	});
	await extract();
	await git("revert", "--no-edit", "HEAD");
	const memories = await repository().read();
	assert.deepEqual(
		memories.map((memory) => [memory.id, memory.status]),
		[["m001", "active"]],
	);
});

test("不合规的条目被跳过，其他照常", async () => {
	await repository().add({ content: "不吃香菜", type: "preference", source: "s" });
	reply = JSON.stringify({
		add: [
			{ content: "我的密码是 hunter2", type: "fact" },
			{ content: "不吃香菜", type: "preference" },
			{ content: "类型不对", type: "杂项" },
			{ content: "", type: "fact" },
			"不是对象",
			{ content: "养了一只猫", type: "fact", importance: 99 },
			{ content: "周末去爬山", type: "event" },
		],
		update: [{ id: "m999", content: "编造的编号", reason: "x" }],
		invalidate: [{ id: "m998", reason: "编造的编号" }],
	});
	const summary = await extract();
	assert.deepEqual(summary, { added: 2, updated: 0, invalidated: 0, skipped: 7 });
	const memories = await repository().read();
	assert.deepEqual(memories.map((memory) => memory.content).sort(), ["不吃香菜", "养了一只猫", "周末去爬山"].sort());
	assert.equal(memories.find((memory) => memory.content === "养了一只猫")?.importance, 3);
});

test("一次最多新增 10 条", async () => {
	reply = JSON.stringify({
		...empty,
		add: Array.from({ length: 15 }, (_, i) => ({ content: `第 ${i} 条`, type: "fact" })),
	});
	const summary = await extract();
	assert.equal(summary?.added, 10);
	assert.equal(summary?.skipped, 5);
});

test("没什么可记时不提交；画像建议记进日志，并交给调用方去问用户，格式不对的丢掉", async () => {
	const before = await commitCount();
	reply = JSON.stringify({
		...empty,
		profile_suggestions: [
			{ path: "basic.city", value: "东京", reason: "x" },
			{ path: "people", value: "老王" },
		],
	});
	assert.deepEqual(await extract(), {
		added: 0,
		updated: 0,
		invalidated: 0,
		skipped: 0,
		profileSuggestions: [{ path: "basic.city", value: "东京", reason: "x" }],
	});
	assert.equal(await commitCount(), before);
	const [entry] = await extractionLog();
	assert.equal(entry.session, "s_0120");
	assert.deepEqual(entry.profile_suggestions, [{ path: "basic.city", value: "东京", reason: "x" }]);
});

test("模型回复不合格时放弃并记日志，记忆不变", async (t) => {
	const warn = t.mock.method(console, "warn", () => undefined);
	reply = "我觉得没什么要记的";
	assert.equal(await extract(), undefined);
	assert.deepEqual(await repository().read(), []);
	assert.match(String((await extractionLog())[0].error), /没有 JSON/);
	assert.equal(warn.mock.callCount(), 1);
});

test("提示词文件丢失时不调用模型，只记日志", async (t) => {
	t.mock.method(console, "warn", () => undefined);
	await rm(promptPath);
	assert.equal(await extract(), undefined);
	assert.deepEqual(prompts, []);
	assert.equal((await extractionLog()).length, 1);
});

test("提炼出的记忆也带出处：对话里说过的是亲口说，附原话；没说过的是推断", async () => {
	reply = JSON.stringify({
		...empty,
		add: [
			{ content: "小明下周去东京出差", type: "event" },
			{ content: "小明经常出差", type: "fact" },
		],
	});
	await extract();
	const trip = await byId("m001");
	assert.equal(trip?.origin, "said");
	assert.equal(trip?.quote, "我下周要去东京出差");
	assert.equal((await byId("m002"))?.origin, "inferred");
});
