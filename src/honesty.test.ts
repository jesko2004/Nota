import assert from "node:assert/strict";
import { test } from "node:test";
import { unbackedClaims } from "./honesty.ts";

test("说记下了却没成功调用 remember，要提醒", () => {
	for (const answer of ["好，记下了。", "记住了：你喜欢绿茶", "已经帮你记好了", "这件事我存下来了", "记录下来啦"]) {
		assert.match(unbackedClaims(answer, [])[0] ?? "", /其实没有写进记忆/, answer);
	}
});

test("真的记了就不提醒", () => {
	assert.deepEqual(unbackedClaims("记下了", ["recall", "remember"]), []);
});

test("否定、提问和以前的事不算承诺", () => {
	for (const answer of ["这条没记下了", "要我记下吗？", "需要记住了吗", "这个我之前已经记下了", "你早就让我记住了", "密码这类我不能记。"]) {
		assert.deepEqual(unbackedClaims(answer, []), [], answer);
	}
});

test("说作废了却没成功调用 forget，也要提醒；两件都说了就两条", () => {
	assert.match(unbackedClaims("旧的那条已经作废了", [])[0] ?? "", /其实没有作废任何记忆/);
	assert.equal(unbackedClaims("记下了，旧的也删掉了", []).length, 2);
	assert.deepEqual(unbackedClaims("不用作废了", []), []);
});
