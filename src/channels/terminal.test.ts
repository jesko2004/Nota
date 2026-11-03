import assert from "node:assert/strict";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";
import type { Assistant } from "../assistant.ts";
import { createTerminalChannel, type TerminalChannel } from "./terminal.ts";

// 模拟真实终端（isTTY），和用户的 PowerShell 一样会重绘提示符。管道测试发现不了显示问题。
// biome-ignore lint/suspicious/noControlCharactersInRegex: 终端的转义序列就是以控制字符开头的。
const CURSOR_UP = /\x1b\[\d*A/;

let input: PassThrough;
let screen: string;
let channel: TerminalChannel;
let running: Promise<void> | undefined;
let handled: string[];
let onMessage: (text: string) => Promise<void>;
let closed: boolean;

const tick = () => new Promise((resolve) => setImmediate(resolve));

const assistant: Assistant = {
	async forgetMemory() {},
	exclusive: (task) => task(),
	async handleMessage(text) {
		handled.push(text);
		await onMessage(text);
	},
	async close() {
		closed = true;
	},
};

beforeEach(() => {
	input = new PassThrough();
	screen = "";
	handled = [];
	closed = false;
	onMessage = async () => undefined;
	const output = new Writable({
		write(chunk, _encoding, done) {
			screen += chunk;
			done();
		},
	}) as Writable & { isTTY: boolean; columns: number; rows: number };
	output.isTTY = true;
	output.columns = 80;
	output.rows = 24;
	channel = createTerminalChannel({ input, output });
	running = undefined;
});

afterEach(async () => {
	input.write("exit\n");
	input.end();
	await running;
});

function start() {
	running = channel.run(assistant, "已连接");
}

test("空闲时收到通知：显示出来，不会被重绘的提示符擦掉，提示符补回来", async () => {
	start();
	await tick();
	screen = "";
	await channel.send("（到了每日切分时间）");
	assert.match(screen, /（到了每日切分时间）/);
	assert.doesNotMatch(screen, CURSOR_UP);
	assert.match(screen, /你：/);
});

test("处理消息时收到通知：只显示，不插提示符", async () => {
	onMessage = async () => {
		screen = "";
		await channel.send("（正在整理）");
		assert.equal(screen, "（正在整理）\n");
	};
	start();
	input.write("/new\n");
	await tick();
	await tick();
	assert.deepEqual(handled, ["/new"]);
});

test("回复：第一个字来了才显示“助理：”，依据显示成浅色", async () => {
	const reply = channel.beginReply();
	assert.equal(screen, "");
	reply.write("");
	assert.equal(screen, "");
	reply.write("你好");
	reply.write("呀");
	await reply.end({ text: "依据：喜欢喝茶", citations: [] });
	assert.equal(screen, "助理：你好呀\n\x1b[2m依据：喜欢喝茶\x1b[0m\n");
});

test("没有依据时只换行；一个字都没有时什么都不显示", async () => {
	const first = channel.beginReply();
	first.write("好");
	await first.end();
	assert.equal(screen, "助理：好\n");
	screen = "";
	await channel.beginReply().end({ text: "依据：不该显示", citations: [] });
	assert.equal(screen, "");
});

test("确认：先显示细节，问题不擦掉上面的内容，操作提示由终端加上", async () => {
	const answer = channel.confirm({ question: "要执行 pay 吗？", details: ["参数：{}"] }, new AbortController().signal);
	await tick();
	assert.match(screen, /参数：\{\}\n/);
	assert.match(screen, /要执行 pay 吗？ \(y\/n\) /);
	assert.doesNotMatch(screen, CURSOR_UP);
	input.write("y\n");
	assert.equal(await answer, "approved");
});

for (const [typed, expected] of [
	["Y", "approved"],
	["同意", "approved"],
	["n", "rejected"],
	["", "rejected"],
	["随便说点什么", "rejected"],
] as const) {
	test(`回答“${typed}”算 ${expected}`, async () => {
		const answer = channel.confirm({ question: "好吗？" }, new AbortController().signal);
		await tick();
		input.write(`${typed}\n`);
		assert.equal(await answer, expected);
	});
}

test("循环读输入时，确认的回答不会被当成聊天消息", async () => {
	let confirmed: string | undefined;
	onMessage = async () => {
		confirmed = await channel.confirm({ question: "好吗？" }, new AbortController().signal);
	};
	start();
	input.write("/undo\n");
	await tick();
	await tick();
	input.write("y\n");
	await tick();
	await tick();
	assert.equal(confirmed, "approved");
	assert.deepEqual(handled, ["/undo"]);
});

test("超时后问题被收起，下一句话回到正常聊天", async () => {
	const controller = new AbortController();
	start();
	await tick();
	void channel.confirm({ question: "好吗？" }, controller.signal);
	await tick();
	controller.abort();
	await tick();
	input.write("你好\n");
	await tick();
	await tick();
	assert.deepEqual(handled, ["你好"]);
});

test("输入 exit 退出，并收尾这段对话", async () => {
	start();
	input.write("exit\n");
	await running;
	assert.equal(closed, true);
	assert.deepEqual(handled, []);
});

test("Ctrl+C 也会收尾这段对话，确认中按下算拒绝", async () => {
	start();
	await tick();
	const answer = channel.confirm({ question: "好吗？" }, new AbortController().signal);
	await tick();
	input.write("\x03");
	assert.equal(await answer, "rejected");
	await running;
	assert.equal(closed, true);
});
