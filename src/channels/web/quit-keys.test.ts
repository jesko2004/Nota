import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { type QuitKeyInput, watchQuitKeys } from "./quit-keys.ts";

function fakeTerminal() {
	const stream = new PassThrough() as PassThrough & QuitKeyInput;
	const modes: boolean[] = [];
	stream.isTTY = true;
	stream.setRawMode = (mode) => modes.push(mode);
	return { stream, modes };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

for (const [name, key] of [
	["Ctrl+C", "\x03"],
	["q", "q"],
	["Q", "Q"],
] as const) {
	test(`按 ${name} 退出，并切到直接读按键的模式`, async () => {
		const { stream, modes } = fakeTerminal();
		let quits = 0;
		watchQuitKeys(stream, () => quits++);
		assert.deepEqual(modes, [true]);
		stream.write(key);
		await tick();
		assert.equal(quits, 1);
	});
}

test("按别的键不退出", async () => {
	const { stream } = fakeTerminal();
	let quits = 0;
	watchQuitKeys(stream, () => quits++);
	stream.write("a");
	stream.write("\r");
	await tick();
	assert.equal(quits, 0);
});

test("连按两次都通知，由调用方决定第二次强制退出", async () => {
	const { stream } = fakeTerminal();
	let quits = 0;
	watchQuitKeys(stream, () => quits++);
	stream.write("\x03");
	await tick();
	stream.write("\x03");
	await tick();
	assert.equal(quits, 2);
});

test("不是真实终端时什么都不做", () => {
	const { stream, modes } = fakeTerminal();
	stream.isTTY = false;
	watchQuitKeys(stream, () => assert.fail("不该退出"));
	assert.deepEqual(modes, []);
});
