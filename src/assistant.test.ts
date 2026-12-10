import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { promisify } from "node:util";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { type Assistant, createAssistant } from "./assistant.ts";
import type { Channel, ConfirmRequest, ReplyFooter } from "./channel.ts";
import { createAssistantPromptExtension } from "./extensions/assistant-prompt.ts";
import { createIncognitoExtension } from "./extensions/incognito.ts";
import { createToolSecurityExtension } from "./extensions/tool-security.ts";
import { PENDING_CONFLICTS_FILE, savePendingConflicts } from "./memory/conflicts.ts";
import { createMemoryRepository, type MemoryRepository } from "./memory/repository.ts";
import type { ConfirmToolCall, TieredTool } from "./security/tiers.ts";
import { createFauxSession, type FauxSession } from "./testing/faux-session.ts";
import { createMemoryTools } from "./tools/memory.ts";
import { recordUsage } from "./usage.ts";

const run = promisify(execFile);

/**
 * 假聊天软件：和网页完全不同。不能边生成边更新，回复攒成一整条发；用按钮确认，不会打字回答。
 * 助理的核心能用它正常工作，就说明核心没有偷偷依赖网页。
 */
class FakeChatApp implements Channel {
	sent: string[] = [];
	asked: ConfirmRequest[] = [];
	footers: (ReplyFooter | undefined)[] = [];
	answer: "approved" | "rejected" | "dismissed" | "never" = "approved";

	beginReply() {
		let text = "";
		return {
			write: (delta: string) => {
				text += delta;
			},
			end: async (footer?: ReplyFooter) => {
				this.footers.push(footer);
				this.sent.push(footer ? `${text}\n---\n${footer.text}` : text);
			},
		};
	}

	async send(text: string) {
		this.sent.push(text);
	}

	confirm(request: ConfirmRequest): Promise<"approved" | "rejected" | "dismissed"> {
		this.asked.push(request);
		if (this.answer === "never") return new Promise(() => undefined);
		return Promise.resolve(this.answer);
	}
}

let repo: string;
let memories: MemoryRepository;
let app: FakeChatApp;
let assistant: Assistant;
let harnesses: FauxSession[];
let ran: string[];
let extracted: { undone: string[] | undefined; messages: number }[];
let time: number;
let dailyBudget: number | undefined;

const memoriesDir = () => join(repo, "memories");

function dangerousTool(): TieredTool {
	return {
		tier: "L2",
		definition: defineTool({
			name: "send_email",
			label: "发邮件",
			description: "测试用工具",
			parameters: Type.Object({ to: Type.String(), password: Type.Optional(Type.String()), content: Type.Optional(Type.String()) }),
			async execute() {
				ran.push("send_email");
				return { content: [{ type: "text", text: "发出去了" }], details: {} };
			},
		}),
	};
}

async function start(confirmTimeoutMs?: number) {
	assistant = await createAssistant({
		memories,
		memoriesDir: memoriesDir(),
		logsDir: join(repo, "logs"),
		dailyCutHour: 4,
		dailyBudgetUsd: dailyBudget,
		confirmTimeoutMs,
		now: () => time,
		extractMemories: async (messages, _sessionId, undone) => {
			extracted.push({ undone: undone && [...undone], messages: messages.length });
			return { added: 1, updated: 0, invalidated: 0, skipped: 0 };
		},
		createSession: async ({ confirm, takeNotices, extraExtensions, incognito }) => {
			const session = await fauxSession(confirm, takeNotices, extraExtensions, incognito);
			return session.session;
		},
	});
}

async function fauxSession(
	confirm: ConfirmToolCall,
	takeNotices: () => string[],
	extra: Parameters<typeof createFauxSession>[1],
	incognito = false,
) {
	const tools = [...createMemoryTools(memories), dangerousTool()];
	const harness = await createFauxSession(
		repo,
		[
			// 和真正的会话一样排在最前面。
			...(incognito ? [createIncognitoExtension()] : []),
			createAssistantPromptExtension({
				profilePath: join(repo, "profile.json"),
				promptPath: join(repo, "system.md"),
				memories,
				takeNotices,
			}),
			createToolSecurityExtension({ tools, logsDir: join(repo, "logs"), confirm }),
			...extra,
		],
		tools.map((tool) => tool.definition.name),
	);
	harnesses.push(harness);
	return harness;
}

/** 设定模型接下来的回复，然后发一句话。 */
async function say(text: string, ...responses: ReturnType<typeof fauxAssistantMessage>[]) {
	harnesses.at(-1)?.faux.setResponses(responses);
	await assistant.handleMessage(text, app);
}

const text = (words: string) => fauxAssistantMessage([fauxText(words)]);
const toolCall = (name: string, args: Record<string, string>) =>
	fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

beforeEach(async () => {
	repo = await mkdtemp(join(tmpdir(), "pa-assistant-"));
	await mkdir(memoriesDir());
	for (const args of [
		["init", "-q"],
		["config", "user.name", "测试"],
		["config", "user.email", "t@example.com"],
	]) {
		await run("git", args, { cwd: repo });
	}
	await writeFile(join(repo, ".gitattributes"), "* -text\n");
	await writeFile(join(repo, ".gitignore"), "logs/\nauth.json\n");
	await writeFile(join(repo, "profile.json"), JSON.stringify({ basic: { name: "小明" } }));
	await writeFile(join(repo, "system.md"), "你是 {{owner_name}} 的助理");
	await run("git", ["add", "."], { cwd: repo });
	await run("git", ["commit", "-q", "-m", "init"], { cwd: repo });
	memories = createMemoryRepository(memoriesDir());
	app = new FakeChatApp();
	harnesses = [];
	ran = [];
	extracted = [];
	time = new Date(2026, 10, 2, 12, 0).getTime();
	dailyBudget = undefined;
});

afterEach(async () => {
	await assistant.close();
	for (const harness of harnesses) harness.faux.unregister();
	await rm(repo, { recursive: true, force: true });
});

test("不能边生成边更新的渠道：回复攒成一整条发出", async () => {
	await start();
	await say("你好", text("你好呀"));
	assert.deepEqual(app.sent, ["你好呀"]);
});

const usageEntries = async () =>
	(await readFile(join(repo, "logs", "usage-2026-11-02.jsonl"), "utf8"))
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));

test("每轮记一笔：模型、用了哪些工具、耗时，算在同一轮", async () => {
	await start();
	await say("我喜欢什么", toolCall("recall", { query: "喜欢" }), text("不知道"));
	const [entry, ...rest] = await usageEntries();
	assert.equal(rest.length, 0);
	assert.equal(entry.kind, "chat");
	assert.deepEqual(entry.tools, ["recall"]);
	assert.equal(typeof entry.model, "string");
	assert.equal(typeof entry.durationMs, "number");
	assert.equal(entry.error, undefined);
	assert.ok(entry.session);
});

test("模型报错也记一笔，算失败", async () => {
	await start();
	await say("你好", fauxAssistantMessage([], { stopReason: "error", errorMessage: "余额不足" }));
	assert.equal((await usageEntries())[0].error, "余额不足");
});

test("到了每日预算就暂停回答，第二天恢复；命令照常能用", async () => {
	dailyBudget = 1;
	await start();
	await recordUsage(join(repo, "logs"), { kind: "chat", input: 0, output: 0, cacheRead: 0, cost: 1, durationMs: 0 }, time);

	await say("你好", text("不该回答"));
	assert.equal(app.sent.length, 1);
	assert.match(app.sent[0], /已到每日预算 \$1\.00/);
	assert.equal((await usageEntries()).length, 1);

	await assistant.handleMessage("/status", app);
	assert.match(app.sent.at(-1) ?? "", /花费：约 \$1\.00，每日预算 \$1\.00/);

	time = new Date(2026, 10, 3, 0, 0).getTime();
	await assistant.handleMessage("你好", app);
	assert.equal(app.sent.at(-1), "不该回答");
});

const messageTexts = () =>
	(harnesses.at(-1)?.session.state.messages ?? [])
		.filter((message) => message.role === "user" || message.role === "assistant")
		.map((message) =>
			(typeof message.content === "string"
				? message.content
				: message.content.map((block) => (block.type === "text" ? block.text : "")).join("")
			).trim(),
		);

async function startWithProfileSuggestions(suggestions: { path: string; value: string; reason?: string }[]) {
	let pending = suggestions;
	assistant = await createAssistant({
		memories,
		memoriesDir: memoriesDir(),
		logsDir: join(repo, "logs"),
		profilePath: join(repo, "profile.json"),
		dailyCutHour: 4,
		confirmTimeoutMs: 50,
		now: () => time,
		extractMemories: async () => {
			const profileSuggestions = pending;
			pending = [];
			return { added: 0, updated: 0, invalidated: 0, skipped: 0, profileSuggestions };
		},
		createSession: async ({ confirm, takeNotices, extraExtensions }) => (await fauxSession(confirm, takeNotices, extraExtensions)).session,
	});
}

const profileCity = async () => JSON.parse(await readFile(join(repo, "profile.json"), "utf8")).basic.city;

test("画像建议不直接生效：整理记忆后存起来，用户下次说完话再问，同意才改", async () => {
	await startWithProfileSuggestions([{ path: "basic.city", value: "杭州", reason: "说刚搬到杭州" }]);
	await say("我刚搬到杭州", text("恭喜"));
	// 发 /new 时整理记忆，用户这时就在，命令结束后马上问。
	app.answer = "never";
	await assistant.handleMessage("/new", app);
	assert.ok(app.sent.includes("（整理完了，没有需要记的。另有 1 条画像修改等你确认）"));
	assert.equal(app.asked.length, 1);
	assert.equal(await profileCity(), undefined);

	app.answer = "approved";
	await say("你好", text("你好呀"));
	assert.equal(app.asked.at(-1)?.question, "要把画像里的“城市”改成“杭州”吗？");
	assert.deepEqual(app.asked.at(-1)?.details, ["现在是：（空）", "原因：说刚搬到杭州"]);
	assert.equal(await profileCity(), "杭州");
	assert.equal(app.sent.at(-1), "已更新画像：城市改为“杭州”。不对的话发 /undo。");

	await assistant.handleMessage("/undo", app);
	assert.equal(await profileCity(), undefined);
});

test("拒绝的画像建议不再问；没回应的下次再问", async () => {
	await startWithProfileSuggestions([{ path: "basic.city", value: "杭州" }]);
	await say("我刚搬到杭州", text("恭喜"));
	app.answer = "never";
	await assistant.handleMessage("/new", app);
	assert.equal(app.asked.length, 1);
	assert.equal(await profileCity(), undefined);

	app.answer = "rejected";
	await say("在吗", text("在"));
	assert.equal(app.asked.length, 2);
	await say("再见", text("再见"));
	assert.equal(app.asked.length, 2);
	assert.equal(await profileCity(), undefined);
});

test("说记下了却没调用工具：回答之后提醒用户其实没记上", async () => {
	await start();
	await say("记住我喜欢绿茶", text("好的，记下了。"));
	assert.equal(app.sent.at(-1), "（提醒：上面说已经记下了，但这一轮其实没有写进记忆。要记的话，请再说一次“记住……”。）");
	assert.deepEqual(await memories.read(), []);
});

test("真的记了就不提醒；被拒绝的写入也算没记上", async () => {
	await start();
	await say("记住我喜欢绿茶", toolCall("remember", { content: "喜欢绿茶", type: "preference" }), text("记下了。"));
	assert.equal(app.sent.at(-1), "记下了。");

	app.answer = "rejected";
	await say("发邮件", toolCall("send_email", { to: "老王" }), text("邮件发不了，不过记住了。"));
	assert.match(app.sent.at(-1) ?? "", /其实没有写进记忆/);
});

test("用户拒绝写入的内容，对话结束整理记忆时也不会再写进去", async () => {
	await start();
	app.answer = "rejected";
	await say("发邮件", toolCall("send_email", { to: "老王", content: "明天开会" }), text("没发"));
	await assistant.close();
	assert.deepEqual(extracted[0].undone, ["用户拒绝了 send_email 「明天开会」"]);
});

test("/back：对话退回去，错话不再影响后面，也不会被提炼", async () => {
	await start();
	await say("你好", text("你好呀"));
	await say("吃什么", text("来份香菜配茶。"));
	await assistant.handleMessage("/back", app);
	assert.deepEqual(messageTexts(), ["你好", "你好呀"]);
	assert.equal(app.asked.length, 0);
	assert.match(app.sent.at(-1) ?? "", /^已撤回上一条回答（你问的是“[^”]+”）。$/);

	const remaining = harnesses.at(-1)?.session.state.messages.length;
	await assistant.close();
	assert.equal(extracted[0].messages, remaining);
});

test("说“错了”就是普通聊天，交给模型，不问确认也不撤回", async () => {
	await start();
	await say("吃什么", text("吃面"));
	await say("错了", text("那换一个？"));
	assert.equal(app.asked.length, 0);
	assert.deepEqual(messageTexts(), ["吃什么", "吃面", "错了", "那换一个？"]);
});

test("/back 时这一轮记下的记忆一起撤销，并告诉用户；连续 /back 能再往前退", async () => {
	await start();
	await say("第一句", text("第一个回答"));
	await say("记住喜欢喝茶", toolCall("remember", { content: "喜欢喝茶", type: "preference" }), text("记住了"));
	await assistant.handleMessage("/back", app);
	assert.equal(app.sent.at(-1), "已撤回上一条回答（你问的是“记住喜欢喝茶”）。这一轮的记忆变化也撤销了：新增 m001 「喜欢喝茶」");
	assert.deepEqual(await memories.read(), []);
	await assistant.handleMessage("/back", app);
	assert.deepEqual(messageTexts(), []);
	assert.match(app.sent.at(-1) ?? "", /^已撤回上一条回答（你问的是“[^”]+”）。$/);
});

test("记下、再作废，然后 /back 作废那一轮：对话和记忆都回到作废之前，不会对不上", async () => {
	await start();
	await say("记住我喜欢绿茶", toolCall("remember", { content: "喜欢绿茶", type: "preference" }), text("记下了"));
	await say("我说错了", toolCall("forget", { id: "m001", reason: "用户说错了" }), text("已经作废了"));
	assert.equal((await memories.read())[0].status, "invalidated");

	await assistant.handleMessage("/back", app);
	assert.equal((await memories.read())[0].status, "active");
	assert.deepEqual(messageTexts().at(-1), "记下了");
	assert.match(app.sent.at(-1) ?? "", /这一轮的记忆变化也撤销了：作废 m001 「喜欢绿茶」/);
});

test("/back 不用经过模型；带更正内容时接着回答", async () => {
	await start();
	await say("我住哪", text("你住北京"));
	await say("/back 我住上海", text("知道了，你住上海"));
	assert.deepEqual(messageTexts(), ["我住上海", "知道了，你住上海"]);
	assert.equal(app.sent.at(-1), "知道了，你住上海");
});

test("/back 和 /undo 的区别：/undo 只动记忆，对话不变；/back 对话和这一轮的记忆都退回", async () => {
	await start();
	await say("记住喜欢喝茶", toolCall("remember", { content: "喜欢喝茶", type: "preference" }), text("记住了"));
	await assistant.handleMessage("/undo", app);
	assert.deepEqual(await memories.read(), []);
	assert.deepEqual(messageTexts().at(-1), "记住了");

	await say("再记住喜欢喝茶", toolCall("remember", { content: "喜欢喝茶", type: "preference" }), text("又记住了"));
	await assistant.handleMessage("/back", app);
	assert.deepEqual(await memories.read(), []);
	assert.deepEqual(messageTexts().at(-1), "记住了");
});

test("/back 没有可撤回的回答时直接说", async () => {
	await start();
	await assistant.handleMessage("/back", app);
	assert.equal(app.sent.at(-1), "没有可以撤回的回答。");
});

test("/back 不动这条回答依据的记忆", async () => {
	await start();
	await memories.add({ content: "喜欢吃面", type: "preference", source: "会话 s，2026-11-02" });
	await say("吃什么", text("吃面\n依据：m001"));
	await assistant.handleMessage("/back", app);
	assert.equal(app.asked.length, 0);
	assert.deepEqual(messageTexts(), []);
	assert.equal((await memories.read())[0].status, "active");
});

test("/background 这种不是 /back，按不认识的命令处理", async () => {
	await start();
	await assistant.handleMessage("/background", app);
	assert.match(app.sent.at(-1) ?? "", /不认识 \/background/);
});

test("用户事后自己改的记忆不算这一轮的，/back 时不动", async () => {
	await start();
	await memories.add({ content: "喜欢喝茶", type: "preference", source: "会话 s，2026-11-02" });
	await say("喝什么", text("喝茶吧"));
	await assistant.forgetMemory("m001", app);
	await assistant.handleMessage("/back", app);
	assert.equal((await memories.read())[0].status, "invalidated");
	assert.match(app.sent.at(-1) ?? "", /^已撤回上一条回答（你问的是“[^”]+”）。$/);
});

test("这一轮的记忆变化用户已经 /undo 过了，/back 时不再撤一次", async () => {
	await start();
	await say("记住喜欢喝茶", toolCall("remember", { content: "喜欢喝茶", type: "preference" }), text("记住了"));
	await assistant.handleMessage("/undo", app);
	await assistant.handleMessage("/back", app);
	assert.match(app.sent.at(-1) ?? "", /^已撤回上一条回答（你问的是“[^”]+”）。$/);
	assert.deepEqual(await memories.read(), []);
});

test("依据行不混进正文，作为附注交给渠道显示", async () => {
	await start();
	await memories.add({ content: "喜欢喝茶", type: "preference", source: "会话 s，2026-11-02" });
	await say("喝茶吗", text("来杯茶。\n\n依据：m001, m999"));
	assert.deepEqual(app.sent, ["来杯茶。\n\n---\n依据：喜欢喝茶（11 月 2 日记）"]);
});

test("依据带着记忆编号给渠道；点作废后记忆作废，对话和提炼都知道", async () => {
	await start();
	await memories.add({ content: "喜欢喝茶", type: "preference", source: "会话 s，2026-11-02" });
	await say("喝茶吗", text("来杯茶。\n依据：m001"));
	assert.deepEqual(app.footers[0]?.citations, [{ label: "喜欢喝茶（11 月 2 日记）", memoryId: "m001" }]);

	await assistant.forgetMemory("m001", app);
	assert.equal(app.sent.at(-1), "已作废：喜欢喝茶");
	assert.equal((await memories.read())[0].status, "invalidated");

	let seen = "";
	harnesses[0].faux.setResponses([
		(context) => {
			seen = JSON.stringify(context.messages.at(-1));
			return text("好");
		},
	]);
	await assistant.handleMessage("我喜欢喝茶吗", app);
	assert.match(seen, /用户刚作废了这条记忆：喜欢喝茶/);
	await assistant.handleMessage("/new", app);
	assert.deepEqual(extracted[0].undone, ["作废 m001 「喜欢喝茶」"]);
});

test("作废前先问清楚；不同意或超时就不动", async () => {
	await start(20);
	await memories.add({ content: "喜欢喝茶", type: "preference", source: "s" });

	app.answer = "rejected";
	await assistant.forgetMemory("m001", app);
	assert.equal(app.asked[0].question, "要作废“喜欢喝茶”吗？");
	assert.deepEqual(app.sent, []);
	assert.equal((await memories.read())[0].status, "active");

	app.answer = "never";
	await assistant.forgetMemory("m001", app);
	assert.deepEqual(app.sent, []);
	assert.equal((await memories.read())[0].status, "active");
});

test("作废不存在或已作废的记忆，不问直接说明", async () => {
	await start();
	await assistant.forgetMemory("m999", app);
	assert.match(app.sent.at(-1) ?? "", /找不到记忆 m999/);

	await memories.add({ content: "喜欢喝茶", type: "preference", source: "s" });
	await memories.invalidate("m001", { reason: "x" });
	await assistant.forgetMemory("m001", app);
	assert.equal(app.sent.at(-1), "这条记忆已经作废了：喜欢喝茶");
	assert.deepEqual(app.asked, []);
});

test("命令不发给模型，结果用整条消息发回", async () => {
	await start();
	await memories.add({ content: "喜欢喝茶", type: "preference", source: "会话 s，2026-11-02" });
	await assistant.handleMessage("/memory", app);
	assert.deepEqual(app.sent, ["偏好（1）\n- [m001] 喜欢喝茶（11 月 2 日）"]);
	assert.equal(harnesses[0].faux.state.callCount, 0);
});

test("/new：有对话时整理并开新对话，空对话时不动", async () => {
	await start();
	await assistant.handleMessage("/new", app);
	assert.deepEqual(app.sent, ["现在就是新对话。"]);

	app.sent = [];
	await say("你好", text("你好"));
	await assistant.handleMessage("/new", app);
	assert.deepEqual(app.sent, ["你好", "（正在整理这段对话的记忆……）", "（记忆整理完了：新增 1 条）", "已开始新对话。"]);
	assert.equal(harnesses.length, 2);
});

test("/undo 通过渠道确认：按钮拒绝就不撤销，问题里不带 y/n", async () => {
	await start();
	await memories.add({ content: "喜欢喝茶", type: "preference", source: "s" });
	app.answer = "rejected";
	await assistant.handleMessage("/undo", app);
	assert.deepEqual(app.sent, []);
	assert.equal(app.asked[0].question, "要撤销“新增 m001 「喜欢喝茶」”吗？");
	assert.equal((await memories.read()).length, 1);
});

test("撤销后：下一句告诉模型，结束时告诉提炼，都只针对这段对话", async () => {
	await start();
	await memories.add({ content: "喜欢喝茶", type: "preference", source: "s" });
	await say("你好", text("你好"));
	await assistant.handleMessage("/undo", app);

	let seen = "";
	harnesses[0].faux.setResponses([
		(context) => {
			seen = JSON.stringify(context.messages.at(-1));
			return text("好");
		},
	]);
	await assistant.handleMessage("我喜欢喝茶吗", app);
	assert.match(seen, /用户刚撤销了这次记忆变化：新增 m001 「喜欢喝茶」/);

	await assistant.handleMessage("/new", app);
	assert.deepEqual(extracted[0].undone, ["新增 m001 「喜欢喝茶」"]);

	harnesses[1].faux.setResponses([text("好")]);
	await assistant.handleMessage("新话题", app);
	await assistant.handleMessage("/new", app);
	assert.deepEqual(extracted[1].undone, []);
});

test("L2 工具：按钮同意才执行，参数里的密码打码", async () => {
	await start();
	await say("发邮件", toolCall("send_email", { to: "老王", password: "hunter2" }), text("发好了"));
	assert.deepEqual(ran, ["send_email"]);
	assert.equal(app.asked[0].question, "要执行 send_email（L2）吗？");
	assert.match(app.asked[0].details?.[0] ?? "", /"password":"\*\*\*"/);
	assert.ok(app.sent.includes("（已同意，开始执行）"));
});

test("L2 工具：拒绝、超时和渠道出错都不执行", async () => {
	await start(20);
	app.answer = "rejected";
	await say("发邮件", toolCall("send_email", { to: "老王" }), text("没发"));
	assert.ok(app.sent.includes("（已拒绝，不执行）"));

	app.answer = "never";
	await say("再发一次", toolCall("send_email", { to: "老王" }), text("还是没发"));
	assert.ok(app.sent.includes("（等待超时，不执行）"));

	app.confirm = () => Promise.reject(new Error("断线了"));
	await say("再发一次", toolCall("send_email", { to: "老王" }), text("没发"));
	assert.deepEqual(ran, []);
});

test("回复和确认发到说话的那个渠道", async () => {
	await start();
	const other = new FakeChatApp();
	await say("你好", text("来自第一个渠道"));
	harnesses[0].faux.setResponses([toolCall("send_email", { to: "老王" }), text("第二个渠道的回复")]);
	await assistant.handleMessage("发邮件", other);
	assert.deepEqual(app.sent, ["来自第一个渠道"]);
	assert.equal(other.asked.length, 1);
	assert.ok(other.sent.includes("第二个渠道的回复"));
});

test("过了凌晨 4 点，下一句话先整理旧对话，通知发到渠道", async () => {
	await start();
	await say("上午说的", text("好"));
	time = new Date(2026, 10, 3, 9, 0).getTime();
	app.sent = [];
	await assistant.handleMessage("第二天说的", app).catch(() => undefined);
	assert.equal(app.sent[0], "（到了每日切分时间，已开始新对话。记忆整理完了：新增 1 条）");
	assert.equal(harnesses.length, 2);
});

test("模型报错和异常都告诉用户，之后还能继续聊", async () => {
	await start();
	await say("你好", fauxAssistantMessage([fauxText("")], { stopReason: "error", errorMessage: "余额不足" }));
	// 原因换成人话，只说一次。
	assert.equal(app.sent.filter((message) => message.startsWith("模型调用失败")).length, 1);
	assert.ok(app.sent.includes("模型调用失败：账户余额不足或额度用完了。发 /status 可以看用的是哪个模型。"));
	await say("再试试", text("好了"));
	assert.equal(app.sent.at(-1), "好了");
});

test("空消息不处理", async () => {
	await start();
	await assistant.handleMessage("   ", app);
	assert.deepEqual(app.sent, []);
});

test("后台要说的事在用户下次说话时告诉用户，只说一次；/status 能查运行状况", async () => {
	const alerts = ["（备份失败：连不上）"];
	assistant = await createAssistant({
		memories,
		memoriesDir: memoriesDir(),
		logsDir: join(repo, "logs"),
		dailyCutHour: 4,
		now: () => time,
		takeAlerts: () => alerts.splice(0),
		statusReport: async () => "一切正常",
		extractMemories: async () => undefined,
		createSession: async ({ confirm, takeNotices, extraExtensions }) => (await fauxSession(confirm, takeNotices, extraExtensions)).session,
	});
	await assistant.handleMessage("/status", app);
	assert.equal(app.sent[0], "（备份失败：连不上）");
	// 运行状况在前，花费接在后面。
	assert.match(app.sent[1], /^一切正常\n\n今天：对话 0 次/);
	await assistant.handleMessage("/status", app);
	assert.equal(app.sent.length, 3);
	assert.match(app.sent[2], /^一切正常\n\n/);
});

test("记忆账本：能撤销以前的某一次修改，对话和提炼都知道；撤销过的不能再撤销", async () => {
	await start();
	await memories.add({ content: "喜欢喝茶", type: "preference", source: "会话 s，2026-11-02" });
	await memories.add({ content: "住在北京", type: "fact", source: "会话 s，2026-11-02" });
	const { entries } = await assistant.ledger();
	const teaAdded = entries.find((entry) => entry.title === "新增 m001 「喜欢喝茶」");
	assert.ok(teaAdded?.undoable);

	// 撤销的不是最近一次，是更早的那次。
	assert.equal(await assistant.undoChange(teaAdded.sha), "已撤销：新增 m001 「喜欢喝茶」");
	assert.deepEqual(
		(await memories.read()).map((memory) => memory.content),
		["住在北京"],
	);
	await assert.rejects(assistant.undoChange(teaAdded.sha), /已经撤销过了/);

	await say("你好", text("你好呀"));
	await assistant.close();
	assert.deepEqual(extracted[0].undone, ["新增 m001 「喜欢喝茶」"]);
});

test("记忆账本：直接作废一条记忆，不再问；已经作废的会说清楚", async () => {
	await start();
	await memories.add({ content: "喜欢喝茶", type: "preference", source: "会话 s，2026-11-02" });
	assert.equal(await assistant.invalidateMemory("m001"), "已作废：喜欢喝茶");
	assert.equal(app.asked.length, 0);
	const [memory] = (await assistant.ledger()).memories;
	assert.equal(memory.status, "invalidated");
	assert.equal(memory.reason, "用户在记忆账本里作废");
	await assert.rejects(assistant.invalidateMemory("m001"), /已经作废了/);
});

test("偏好变化：不带话题列出连成串的变化，带话题给这个话题的时间线", async () => {
	await start();
	await memories.add({ content: "偏爱乌龙茶", type: "preference", source: "会话 s，2026-11-02" });
	await memories.add({ content: "改喝咖啡", type: "preference", source: "会话 s，2026-11-05" });
	await memories.invalidate("m001", { reason: "说不喝茶了", replacedBy: "m002" });
	const { groups } = await assistant.timeline();
	assert.equal(groups?.length, 1);
	assert.equal(groups?.[0].title, "改喝咖啡");
	const { events } = await assistant.timeline("乌龙茶");
	assert.deepEqual(
		events?.map((event) => `${event.action} ${event.id}`),
		["added m001", "added m002", "invalidated m001"],
	);
});

test("整理记忆时想改旧记忆：先存起来，下次说完话再问；同意才改，拒绝就保留旧的", async () => {
	await memories.add({ content: "住在北京", type: "fact", source: "会话 s，2026-11-02" });
	await memories.add({ content: "喜欢喝茶", type: "preference", source: "会话 s，2026-11-02" });
	let pending = [
		{ oldId: "m001", oldContent: "住在北京", newContent: "住在上海", reason: "搬家了", source: "会话 t，2026-11-19" },
		{ oldId: "m002", oldContent: "喜欢喝茶", reason: "说不喝茶了" },
	];
	assistant = await createAssistant({
		memories,
		memoriesDir: memoriesDir(),
		logsDir: join(repo, "logs"),
		dailyCutHour: 4,
		confirmTimeoutMs: 50,
		now: () => time,
		extractMemories: async () => {
			const conflicts = pending;
			pending = [];
			return { added: 0, updated: 0, invalidated: 0, skipped: 0, conflicts };
		},
		createSession: async ({ confirm, takeNotices, extraExtensions }) => (await fauxSession(confirm, takeNotices, extraExtensions)).session,
	});
	await say("我搬到上海了，也不喝茶了", text("好的"));
	app.answer = "never";
	await assistant.handleMessage("/new", app);
	assert.ok(app.sent.includes("（整理完了，没有需要记的。另有 2 处和旧记忆不一样等你确认）"));
	// 没回应，什么都没改，下次再问。
	assert.deepEqual(
		(await memories.read()).map((memory) => memory.status),
		["active", "active"],
	);

	const answers: ("approved" | "rejected")[] = ["approved", "rejected"];
	app.confirm = (request) => {
		app.asked.push(request);
		return Promise.resolve(answers.shift() ?? "rejected");
	};
	await say("在吗", text("在"));
	assert.equal(app.asked.at(-2)?.question, "以前记的是“住在北京”，这次的说法是“住在上海”。要更新吗？");
	assert.equal(app.asked.at(-1)?.question, "要作废“喜欢喝茶”吗？");
	assert.match(app.sent.join("\n"), /已更新：“住在北京”改成了“住在上海”/);
	const after = await memories.read();
	assert.deepEqual(
		after.map((memory) => [memory.content, memory.status]),
		[
			["住在北京", "invalidated"],
			["住在上海", "active"],
			["喜欢喝茶", "active"],
		],
	);
	// 拒绝的不再问。
	const askedBefore = app.asked.length;
	await say("再见", text("再见"));
	assert.equal(app.asked.length, askedBefore);
});

test("拒绝过的改动记下来，下次整理记忆提出同一件事时不再问", async () => {
	await memories.add({ content: "住在北京", type: "fact", source: "会话 s，2026-11-02" });
	const conflict = { oldId: "m001", oldContent: "住在北京", newContent: "住在上海", reason: "搬家了" };
	let pending = [conflict];
	assistant = await createAssistant({
		memories,
		memoriesDir: memoriesDir(),
		logsDir: join(repo, "logs"),
		dailyCutHour: 4,
		confirmTimeoutMs: 50,
		now: () => time,
		extractMemories: async () => {
			const conflicts = pending;
			pending = [];
			return { added: 0, updated: 0, invalidated: 0, skipped: 0, conflicts };
		},
		createSession: async ({ confirm, takeNotices, extraExtensions }) => (await fauxSession(confirm, takeNotices, extraExtensions)).session,
	});
	app.answer = "rejected";
	await say("我搬到上海了", text("好"));
	await assistant.handleMessage("/new", app);
	assert.equal(app.asked.length, 1);

	// 下一段对话整理时又提出同一处改动：直接跳过，不再问。
	pending = [conflict];
	await say("你好", text("你好"));
	await assistant.handleMessage("/new", app);
	await say("在吗", text("在"));
	assert.equal(app.asked.length, 1);
	assert.equal((await memories.read())[0].status, "active");
});

test("临时出错时自动重试：只提示一句在重试，重试成功就不报失败", async () => {
	await start();
	await say(
		"你好",
		fauxAssistantMessage([fauxText("")], { stopReason: "error", errorMessage: "503 Service Unavailable: overloaded" }),
		text("你好呀"),
	);
	assert.ok(app.sent.includes("（模型那边暂时出错，正在自动重试）"));
	assert.ok(!app.sent.some((message) => message.startsWith("模型调用失败")));
	assert.equal(app.sent.at(-1), "你好呀");
});

test("点停止：正在问的问题收起、不执行，说一声已停止；之后还能接着聊", async () => {
	await start();
	assert.equal(await assistant.stop(), false);
	app.answer = "never";
	harnesses.at(-1)?.faux.setResponses([toolCall("send_email", { to: "老王" }), text("发好了")]);
	const handling = assistant.handleMessage("给老王发封邮件", app);
	while (app.asked.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal(await assistant.stop(), true);
	await handling;
	assert.deepEqual(ran, []);
	assert.equal(app.sent.at(-1), "（已停止）");
	assert.ok(!app.sent.includes("（已拒绝，不执行）"));
	assert.ok(!app.sent.some((message) => message.startsWith("模型调用失败")));

	app.answer = "approved";
	await say("在吗", text("在"));
	assert.equal(app.sent.at(-1), "在");
});

test("不记模式：打开前的对话照常整理；开着时记忆工具被拦、不弹确认；关掉时整段丢弃不整理", async () => {
	await start();
	await memories.add({ content: "喜欢乌龙茶", type: "preference", source: "s" });
	await say("你好", text("你好呀"));
	assert.equal(assistant.isIncognito(), false);

	await assistant.setIncognito(true, app);
	assert.equal(assistant.isIncognito(), true);
	assert.equal(extracted.length, 1);
	assert.ok(app.sent.some((message) => message.startsWith("（不记模式已打开")));

	await say("记住我不吃香菜", toolCall("remember", { content: "不吃香菜", type: "preference" }), text("这次记不下。"));
	await say("忘掉乌龙茶", toolCall("forget", { id: "m001" }), text("这次改不了。"));
	assert.deepEqual(app.asked, []);
	assert.deepEqual(
		(await memories.read()).map((memory) => [memory.content, memory.status]),
		[["喜欢乌龙茶", "active"]],
	);
	// 模型每轮都被提醒现在是不记模式。
	const lastContext = JSON.stringify(harnesses.at(-1)?.session.state.messages);
	assert.match(lastContext, /现在是不记模式/);

	await assistant.setIncognito(false, app);
	assert.equal(extracted.length, 1);
	assert.ok(app.sent.includes("（不记模式的这段对话已丢弃，没有记进记忆。）"));
	assert.equal(app.sent.at(-1), "（不记模式已关掉，之后的对话照常记。）");

	// 开着不记模式直接退出，也不整理。
	await assistant.setIncognito(true, app);
	await say("悄悄话", text("嗯"));
	await assistant.close();
	assert.equal(extracted.length, 1);
});

test("推断的记忆问你对不对：按钮是“对”和“不对”，对就算确认过，不对就作废", async () => {
	await start();
	await memories.add({ content: "工作压力大", type: "fact", source: "s", origin: { kind: "inferred" } });
	await memories.add({ content: "常熬夜", type: "fact", source: "s", origin: { kind: "inferred" } });
	await savePendingConflicts(join(repo, "logs", PENDING_CONFLICTS_FILE), [
		{ kind: "verify", oldId: "m001", oldContent: "工作压力大", reason: "推断的记忆，待核实" },
		{ kind: "verify", oldId: "m002", oldContent: "常熬夜", reason: "推断的记忆，待核实" },
	]);
	const answers: ("approved" | "rejected")[] = ["approved", "rejected"];
	app.confirm = (request) => {
		app.asked.push(request);
		return Promise.resolve(answers.shift() ?? "rejected");
	};
	await say("你好", text("你好呀"));

	assert.deepEqual(app.asked[0].labels, { approve: "对", reject: "不对" });
	assert.match(app.asked[0].question, /“工作压力大”是我推断出来的/);
	const [first, second] = await memories.read();
	assert.ok(first.confirmedAt);
	assert.equal(first.status, "active");
	assert.equal(second.status, "invalidated");
	assert.equal(second.reason, "用户说这条推断不对");
	assert.ok(app.sent.includes("“工作压力大”算你确认过了。点错了可以在“记忆”账本里撤销。"));
	assert.ok(app.sent.includes("已作废：常熬夜。点错了可以在“记忆”账本里撤销。"));
});

test("在“关于我”里改一条：记下新写法（算亲口说），旧的作废并写明被它取代；空的、没变的、带密码的不改", async () => {
	await start();
	await memories.add({ content: "小明喜欢喝绿茶", type: "preference", source: "s", importance: 4 });
	assert.equal(await assistant.editMemory("m001", "  小明喜欢喝乌龙茶 "), "已把“小明喜欢喝绿茶”改成“小明喜欢喝乌龙茶”");
	const [old, added] = await memories.read();
	assert.equal(old.status, "invalidated");
	assert.equal(old.replacedBy, "m002");
	assert.equal(old.reason, "用户在“关于我”里改成“小明喜欢喝乌龙茶”");
	assert.equal(added.content, "小明喜欢喝乌龙茶");
	assert.equal(added.origin, "said");
	assert.equal(added.quote, undefined);
	assert.equal(added.importance, 4);
	assert.match(added.source, /^“关于我”页，\d{4}-\d{2}-\d{2}$/);

	await assert.rejects(assistant.editMemory("m001", "随便"), /已经不在了/);
	await assert.rejects(assistant.editMemory("m002", "小明喜欢喝乌龙茶"), /内容没有变/);
	await assert.rejects(assistant.editMemory("m002", "   "), /内容是空的/);
	await assert.rejects(assistant.editMemory("m002", "密码是 hunter2abc123"), /密码或密钥/);

	// 这段对话里的模型知道改过了。
	await say("我喜欢喝什么", text("乌龙茶"));
	assert.match(JSON.stringify(harnesses.at(-1)?.session.state.messages), /改成了“小明喜欢喝乌龙茶”/);
});

test("在“关于我”里核实推断：只有待核实的才能点", async () => {
	await start();
	await memories.add({ content: "工作压力大", type: "fact", source: "s", origin: { kind: "inferred" } });
	await memories.add({ content: "不吃香菜", type: "preference", source: "s", origin: { kind: "said" } });
	assert.equal(await assistant.reviewMemory("m001", true), "“工作压力大”算你确认过了");
	await assert.rejects(assistant.reviewMemory("m001", false), /不用核实/);
	await assert.rejects(assistant.reviewMemory("m002", true), /不用核实/);
});

test("账本带上“关于我”的基本信息，导出是一份人能读的文档", async () => {
	await startWithProfileSuggestions([]);
	await memories.add({
		content: "小明不吃香菜",
		type: "preference",
		source: "会话 s，2026-11-02",
		origin: { kind: "said", quote: "我不吃香菜" },
	});
	const { about } = await assistant.ledger();
	assert.equal(about?.name, "小明");
	const markdown = await assistant.exportMemories();
	assert.match(markdown, /^# 小明 的记忆\n/);
	assert.match(markdown, /- 小明不吃香菜（2026-11-02 记，亲口说：“我不吃香菜”，m001）/);
	assert.match(markdown, /新增 m001 「小明不吃香菜」/);
});

test("推断的“对不对”没回答就去做别的：不当成“不对”，这段对话里不再问，下段对话再问", async () => {
	await start();
	await memories.add({ content: "工作压力大", type: "fact", source: "s", origin: { kind: "inferred" } });
	await savePendingConflicts(join(repo, "logs", PENDING_CONFLICTS_FILE), [
		{ kind: "verify", oldId: "m001", oldContent: "工作压力大", reason: "推断的记忆，待核实" },
	]);
	app.answer = "dismissed";
	await say("你好", text("你好呀"));
	await say("在吗", text("在"));
	assert.equal(app.asked.length, 1);
	assert.equal((await memories.read())[0].status, "active");
	assert.ok(!app.sent.some((message) => message.startsWith("已作废")));

	app.answer = "approved";
	await assistant.handleMessage("/new", app);
	assert.equal(app.asked.length, 2);
	assert.ok((await memories.read())[0].confirmedAt);
});

test("/incognito 和 /stop 指令：可以纯靠指令开关不记模式，没在回答时 /stop 会说明", async () => {
	await start();
	assert.equal(assistant.isIncognito(), false);

	await assistant.handleMessage("/incognito", app);
	assert.equal(assistant.isIncognito(), true);
	await assistant.handleMessage("/incognito on", app);
	assert.equal(app.sent.at(-1), "不记模式已经开着。");

	await assistant.handleMessage("/incognito off", app);
	assert.equal(assistant.isIncognito(), false);
	await assistant.handleMessage("/incognito off", app);
	assert.equal(app.sent.at(-1), "不记模式本来就没开。");

	await assistant.handleMessage("/incognito maybe", app);
	assert.match(app.sent.at(-1) ?? "", /用法：\/incognito/);

	await assistant.handleMessage("/stop", app);
	assert.equal(app.sent.at(-1), "现在没有正在写的回答。");
});

test("零 key 记忆底座模式：不建会话也能启动、手动记一条、生成个人上下文，发对话会温柔引导", async () => {
	let sessionCreated = 0;
	const zeroAssistant = await createAssistant({
		memories,
		memoriesDir: memoriesDir(),
		logsDir: join(repo, "logs"),
		dailyCutHour: 4,
		hasModel: () => false,
		extractMemories: async () => undefined,
		createSession: async () => {
			sessionCreated++;
			throw new Error("零 key 模式下不应创建模型会话");
		},
	});
	try {
		assert.equal(zeroAssistant.isChatReady(), false);
		assert.equal(sessionCreated, 0);

		assert.equal(await zeroAssistant.addMemory("  回答先给结论  ", "preference"), "已记住：回答先给结论");
		await assert.rejects(zeroAssistant.addMemory("回答先给结论", "preference"), /已经记过了/);
		await assert.rejects(zeroAssistant.addMemory("密码是 sk-1234567890abcdef1234", "fact"), /密码或密钥/);

		const snippet = await zeroAssistant.contextSnippet();
		assert.match(snippet, /- \[偏好\] 回答先给结论（亲口说）/);

		await zeroAssistant.handleMessage("/memory", app);
		assert.match(app.sent.at(-1) ?? "", /回答先给结论/);

		await zeroAssistant.handleMessage("你好", app);
		assert.match(app.sent.at(-1) ?? "", /记忆底座模式/);
		assert.equal(sessionCreated, 0);
	} finally {
		await zeroAssistant.close();
	}
});

test("importMemories：批量只读导入旧记忆，自动去重、拦密钥、标明来源并可 Git 撤销", async () => {
	await start();
	await memories.add({ content: "不吃香菜", type: "preference", source: "会话 s，2026-11-02" });

	const result = await assistant.importMemories([
		{ content: "回答先给结论再展开", type: "preference", sourceLabel: "Claude Code" },
		{ content: "不吃香菜", type: "preference", sourceLabel: "Codex" },
		{ content: "API Key 是 sk-1234567890abcdef1234", type: "fact", sourceLabel: "Cursor" },
		{ content: "平时主力用 Windows + PowerShell", type: "fact", sourceLabel: "Codex" },
	]);
	assert.equal(result.added, 2);
	assert.equal(result.skipped, 2);
	assert.match(result.message, /已导入 2 条记忆/);

	const all = await memories.read();
	const imported = all.filter((item) => item.source.startsWith("从 "));
	assert.equal(imported.length, 2);
	const claudeItem = imported.find((item) => item.content === "回答先给结论再展开");
	const codexItem = imported.find((item) => item.content === "平时主力用 Windows + PowerShell");
	assert.ok(claudeItem);
	assert.ok(codexItem);
	assert.match(claudeItem.source, /^从 Claude Code 导入，\d{4}-\d{2}-\d{2}$/);
	assert.match(codexItem.source, /^从 Codex 导入，\d{4}-\d{2}-\d{2}$/);
	assert.equal(claudeItem.origin, "said");

	// 批量导入生成单次原子 Git 提交，一次撤销即可全部回滚
	const { entries } = await assistant.ledger();
	const batchEntry = entries.find((entry) => entry.title.includes("导入 2 条记忆"));
	assert.ok(batchEntry?.undoable);
	await assistant.undoChange(batchEntry.sha);
	const afterUndo = await memories.read();
	assert.equal(
		afterUndo.some((item) => item.content === "回答先给结论再展开"),
		false,
	);
	assert.equal(
		afterUndo.some((item) => item.content === "平时主力用 Windows + PowerShell"),
		false,
	);
	assert.equal(
		afterUndo.some((item) => item.content === "不吃香菜"),
		true,
	);
});
