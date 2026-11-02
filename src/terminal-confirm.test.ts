import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";
import { createTerminalConfirm } from "./terminal-confirm.ts";

// 模拟真实终端（terminal: true），和用户的 PowerShell 一样会重绘提示符。
let input: PassThrough;
let screen: string;
let rl: ReturnType<typeof createInterface>;

const call = { name: "send_message", args: { text: "你好", password: "hunter2" }, tier: "L2" as const };

function createScreen() {
	const output = new Writable({
		write(chunk, _encoding, done) {
			screen += chunk;
			done();
		},
	}) as Writable & { isTTY: boolean; columns: number; rows: number };
	output.isTTY = true;
	output.columns = 80;
	output.rows = 24;
	return output;
}

beforeEach(() => {
	input = new PassThrough();
	screen = "";
	rl = createInterface({ input, output: createScreen(), prompt: "你：", terminal: true });
});

afterEach(() => {
	rl.close();
});

for (const [answer, expected] of [
	["y", "approved"],
	["Y", "approved"],
	["同意", "approved"],
	["n", "rejected"],
	["", "rejected"],
	["随便说点什么", "rejected"],
] as const) {
	test(`回答“${answer}”算 ${expected}`, async (t) => {
		t.mock.method(console, "log", () => undefined);
		const result = createTerminalConfirm(rl)(call);
		await new Promise((resolve) => setImmediate(resolve));
		input.write(`${answer}\n`);
		assert.equal(await result, expected);
	});
}

test("说清要做什么，参数里的密码打码", async (t) => {
	const log = t.mock.method(console, "log", () => undefined);
	const result = createTerminalConfirm(rl)(call);
	await new Promise((resolve) => setImmediate(resolve));
	input.write("n\n");
	await result;
	const printed = log.mock.calls.map((item) => String(item.arguments[0])).join("\n");
	assert.match(printed, /send_message（L2）/);
	assert.match(printed, /"text":"你好"/);
	assert.doesNotMatch(printed, /hunter2/);
	assert.match(screen, /同意执行吗/);
});

test("重绘问题时不会把上面的内容擦掉", async (t) => {
	t.mock.method(console, "log", () => undefined);
	const result = createTerminalConfirm(rl)(call);
	await new Promise((resolve) => setImmediate(resolve));
	assert.doesNotMatch(screen, /\x1b\[\d*A/);
	input.write("n\n");
	await result;
});

test("超时算超时，之后还能继续用", async (t) => {
	t.mock.method(console, "log", () => undefined);
	assert.equal(await createTerminalConfirm(rl, 20)(call), "timeout");
	const result = createTerminalConfirm(rl)(call);
	await new Promise((resolve) => setImmediate(resolve));
	input.write("y\n");
	assert.equal(await result, "approved");
});

test("输入流关闭算拒绝", async (t) => {
	t.mock.method(console, "log", () => undefined);
	const result = createTerminalConfirm(rl)(call);
	await new Promise((resolve) => setImmediate(resolve));
	rl.close();
	assert.equal(await result, "rejected");
});

test("同时来两个确认，一个一个问", async (t) => {
	t.mock.method(console, "log", () => undefined);
	const confirm = createTerminalConfirm(rl);
	const first = confirm(call);
	const second = confirm({ ...call, name: "send_email" });
	await new Promise((resolve) => setImmediate(resolve));
	input.write("y\n");
	assert.equal(await first, "approved");
	await new Promise((resolve) => setImmediate(resolve));
	input.write("n\n");
	assert.equal(await second, "rejected");
});

test("循环读输入时，确认的回答不会被当成普通消息", async (t) => {
	t.mock.method(console, "log", () => undefined);
	const lines: string[] = [];
	const reading = (async () => {
		for await (const line of rl) {
			lines.push(line);
			if (line === "exit") break;
		}
	})();
	const result = createTerminalConfirm(rl)(call);
	await new Promise((resolve) => setImmediate(resolve));
	input.write("y\n");
	assert.equal(await result, "approved");
	input.write("exit\n");
	await reading;
	assert.deepEqual(lines, ["exit"]);
});
