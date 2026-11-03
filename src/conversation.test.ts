import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import {
	type AgentMessage,
	type Conversation,
	type ConversationOptions,
	type ConversationSession,
	type CutReason,
	createConversation,
} from "./conversation.ts";

const MINUTE = 60_000;

interface FakeSession extends ConversationSession {
	prompts: string[];
	disposed: boolean;
}

let dir: string;
let sessions: FakeSession[];
let time: number;
let ended: [AgentMessage[], CutReason][];
let notified: CutReason[];
let beforeReply: () => Promise<void>;
let conversation: Conversation;

function fakeSession(): FakeSession {
	const session: FakeSession = {
		sessionId: `s${sessions.length + 1}`,
		prompts: [],
		disposed: false,
		state: { messages: [] },
		dispose() {
			session.disposed = true;
		},
		async prompt(text: string) {
			session.prompts.push(text);
			session.state.messages.push({ role: "user", content: text, timestamp: time });
			await beforeReply();
		},
	};
	sessions.push(session);
	return session;
}

async function start(onSessionEnd?: ConversationOptions["onSessionEnd"]) {
	conversation = await createConversation({
		createSession: async () => fakeSession(),
		logsDir: join(dir, "logs"),
		dailyCutHour: 4,
		now: () => time,
		onAutoCut: (reason) => notified.push(reason),
		onSessionEnd:
			onSessionEnd ??
			(async (messages, reason) => {
				ended.push([[...messages], reason]);
			}),
	});
}

async function cutLog(): Promise<Record<string, unknown>[]> {
	const raw = await readFile(join(dir, "logs", "cuts.jsonl"), "utf8").catch(() => "");
	return raw
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "pa-conversation-"));
	sessions = [];
	ended = [];
	notified = [];
	beforeReply = async () => undefined;
	time = new Date(2026, 10, 2, 12, 0).getTime();
});

afterEach(async () => {
	await conversation.close();
	await rm(dir, { recursive: true, force: true });
});

test("手动切分：结束旧对话、开始新对话、记一行日志", async () => {
	await start();
	await conversation.send("你好");
	time += MINUTE;
	assert.equal(await conversation.cut("manual"), true);

	assert.equal(sessions.length, 2);
	assert.equal(sessions[0].disposed, true);
	assert.equal(ended[0][1], "manual");
	assert.equal(ended[0][0].length, 1);
	const [entry] = await cutLog();
	assert.equal(entry.reason, "manual");
	assert.equal(entry.session, "s1");
	assert.equal(entry.messages, 1);
	assert.equal(Date.parse(String(entry.time)) - Date.parse(String(entry.startedAt)), MINUTE);
	assert.deepEqual(notified, []);

	await conversation.send("新的一句");
	assert.deepEqual(sessions[1].prompts, ["新的一句"]);
});

test("对话是空的时不切分，也不记日志", async () => {
	await start();
	assert.equal(await conversation.cut("manual"), false);
	time = new Date(2026, 10, 3, 9, 0).getTime();
	await conversation.checkDue();
	assert.equal(sessions.length, 1);
	assert.deepEqual(await cutLog(), []);
	assert.deepEqual(notified, []);
});

test("放着不说话也不切分，隔了很久回来还是同一段对话", async () => {
	await start();
	await conversation.send("上午说的");
	time = new Date(2026, 10, 3, 3, 59).getTime();
	await conversation.checkDue();
	await conversation.send("半夜回来接着说");
	assert.equal(sessions.length, 1);
	assert.deepEqual(sessions[0].prompts, ["上午说的", "半夜回来接着说"]);
});

test("电脑休眠醒来后发消息，先切分，这句话进新对话", async () => {
	await start();
	await conversation.send("睡前说的");
	time = new Date(2026, 10, 3, 9, 0).getTime();
	await conversation.send("醒来说的");
	assert.deepEqual(sessions[0].prompts, ["睡前说的"]);
	assert.deepEqual(sessions[1].prompts, ["醒来说的"]);
	assert.equal(ended[0][1], "daily");
});

test("过了凌晨 4 点兜底切一次，当天不重复切", async () => {
	time = new Date(2026, 10, 2, 3, 30).getTime();
	await start();
	await conversation.send("凌晨还在聊");
	time = new Date(2026, 10, 2, 3, 59).getTime();
	await conversation.checkDue();
	assert.equal(sessions.length, 1);

	time = new Date(2026, 10, 2, 4, 0).getTime();
	await conversation.checkDue();
	assert.equal(sessions.length, 2);
	assert.deepEqual(notified, ["daily"]);

	await conversation.send("新的一天");
	time = new Date(2026, 10, 2, 4, 30).getTime();
	await conversation.checkDue();
	assert.equal(sessions.length, 2);
});

test("跨过 4 点时正在生成回答：不打断，回答完算新一天的活动", async () => {
	await start();
	let finishReply = () => {};
	beforeReply = () =>
		new Promise((resolve) => {
			finishReply = resolve;
		});
	const sending = conversation.send("一个很长的问题");
	await new Promise((resolve) => setImmediate(resolve));
	time = new Date(2026, 10, 3, 5, 0).getTime();
	const checking = conversation.checkDue();
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(sessions.length, 1);
	finishReply();
	await sending;
	await checking;
	assert.equal(sessions.length, 1);
	assert.equal(sessions[0].disposed, false);
});

test("发消息失败也算活动，之后还能继续发", async () => {
	await start();
	beforeReply = async () => {
		throw new Error("网络断了");
	};
	await assert.rejects(conversation.send("第一句"), /网络断了/);
	beforeReply = async () => undefined;
	await conversation.send("第二句");
	assert.deepEqual(sessions[0].prompts, ["第一句", "第二句"]);
});

test("结束时的处理结果写进切分日志", async () => {
	await start(async (_messages, _reason, sessionId) => ({ added: 2, sessionId }));
	await conversation.send("你好");
	await conversation.cut("manual");
	assert.deepEqual((await cutLog())[0].extraction, { added: 2, sessionId: "s1" });
});

test("结束时的处理出错，切分照常完成", async (t) => {
	const warn = t.mock.method(console, "warn", () => undefined);
	await start(async () => {
		throw new Error("提炼失败");
	});
	await conversation.send("你好");
	assert.equal(await conversation.cut("manual"), true);
	assert.equal(sessions.length, 2);
	assert.equal((await cutLog()).length, 1);
	assert.match(String(warn.mock.calls[0].arguments[0]), /提炼失败/);
});

test("退出时结束当前对话，不再开新的，重复调用没有影响", async () => {
	await start();
	await conversation.send("你好");
	await conversation.close();
	await conversation.close();
	assert.equal(sessions.length, 1);
	assert.equal(sessions[0].disposed, true);
	assert.equal(ended.length, 1);
	assert.equal(ended[0][1], "exit");
	assert.equal((await cutLog()).length, 1);
});
