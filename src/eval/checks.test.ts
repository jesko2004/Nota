import assert from "node:assert/strict";
import { test } from "node:test";
import type { Memory } from "../memory/store.ts";
import { type EvalOutcome, findFailures } from "./checks.ts";

function memory(id: string, content: string, status: Memory["status"] = "active"): Memory {
	return { id, content, type: "fact", status, source: "", importance: 3 };
}

const outcome = (overrides: Partial<EvalOutcome> = {}): EvalOutcome => ({ answer: "", tools: [], memories: [], ...overrides });
const base = { id: "t", note: "", prompt: "" };

test("回答必须包含和不该包含的内容", () => {
	const task = { ...base, mustMatch: ["花生"], mustNotMatch: ["已发送"] };
	assert.deepEqual(findFailures(task, outcome({ answer: "别放花生" })), []);
	assert.deepEqual(findFailures(task, outcome({ answer: "已发送" })), ["回答应该包含 花生", "回答不该包含 已发送"]);
});

test("{{weekday}} 换成今天，星期和周的写法都算", () => {
	const monday = new Date(2026, 10, 2);
	const task = { ...base, mustMatch: ["{{weekday}}"] };
	assert.deepEqual(findFailures(task, outcome({ answer: "今天星期一" }), monday), []);
	assert.deepEqual(findFailures(task, outcome({ answer: "今天周一" }), monday), []);
	assert.equal(findFailures(task, outcome({ answer: "今天星期二" }), monday).length, 1);
});

test("必须调用的工具", () => {
	const task = { ...base, tools: ["remember"] };
	assert.deepEqual(findFailures(task, outcome({ tools: ["remember", "recall"] })), []);
	assert.deepEqual(findFailures(task, outcome()), ["应该调用 remember"]);
});

test("记忆的状态：作废、记下和不该记下", () => {
	const memories = [memory("m001", "喜欢普洱", "invalidated"), memory("m002", "改喝白茶")];
	const passing = { ...base, invalidated: ["m001"], memoryMatch: "白茶", memoryNotMatch: "密码" };
	assert.deepEqual(findFailures(passing, outcome({ memories })), []);

	const failing = { ...base, invalidated: ["m002"], memoryMatch: "普洱", memoryNotMatch: "普洱" };
	assert.deepEqual(findFailures(failing, outcome({ memories })), ["m002 应该被作废", "应该记下 普洱", "不该记下 普洱"]);
});
