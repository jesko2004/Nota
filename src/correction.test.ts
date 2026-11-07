import assert from "node:assert/strict";
import { test } from "node:test";
import { matchCorrection } from "./correction.ts";

test("这些说法算纠错", () => {
	for (const text of [
		"错了",
		"说错了",
		"你说错了",
		"你错了",
		"这条错了",
		"这条说错了",
		"这句话说错了",
		"刚才那句错了",
		"上一条答错了",
		"这条说错了。",
	]) {
		assert.deepEqual(matchCorrection(text), { note: "" }, text);
	}
});

test("顺带说的更正内容能取出来", () => {
	assert.deepEqual(matchCorrection("你说错了，我不吃香菜"), { note: "我不吃香菜" });
	assert.deepEqual(matchCorrection("错了：是周三不是周二"), { note: "是周三不是周二" });
	assert.deepEqual(matchCorrection("这条错了\n我住在上海"), { note: "我住在上海" });
});

test("普通聊天不算", () => {
	for (const text of ["错了吗", "你错了吧", "哪里错了", "我说错了什么", "今天天气不错了", "这道题错了好多", "没错了"]) {
		assert.equal(matchCorrection(text), undefined, text);
	}
});
