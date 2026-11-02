import assert from "node:assert/strict";
import { test } from "node:test";
import { formatMemory, searchMemories, topMemories } from "./search.ts";
import type { Memory } from "./store.ts";

function memory(id: string, content: string, importance = 3): Memory {
	return { id, content, type: "fact", status: "active", source: "会话 s1，2026-11-02", importance };
}

const ids = (memories: Memory[]) => memories.map((item) => item.id);

test("中文按两个字一组匹配，句子里带上关键词就能找到", () => {
	const all = [memory("m001", "不吃香菜"), memory("m002", "住在上海")];
	assert.deepEqual(ids(searchMemories(all, "我还吃香菜吗", 5)), ["m001"]);
	assert.deepEqual(ids(searchMemories(all, "完全无关的话", 5)), []);
});

test("匹配到的词越多越靠前，一样多时重要的靠前", () => {
	const all = [memory("m001", "喜欢喝茶", 1), memory("m002", "喜欢喝茶和咖啡", 2), memory("m003", "喜欢喝茶", 5)];
	assert.deepEqual(ids(searchMemories(all, "喝茶 咖啡", 5)), ["m002", "m003", "m001"]);
});

test("英文和数字不分大小写，单个汉字也能查", () => {
	const all = [memory("m001", "Works at Acme 2026"), memory("m002", "养了一只猫")];
	assert.deepEqual(ids(searchMemories(all, "acme", 5)), ["m001"]);
	assert.deepEqual(ids(searchMemories(all, "2026", 5)), ["m001"]);
	assert.deepEqual(ids(searchMemories(all, "猫", 5)), ["m002"]);
});

test("结果不超过上限，只有标点时不匹配", () => {
	const all = [memory("m001", "喜欢喝茶"), memory("m002", "爱喝茶")];
	assert.equal(searchMemories(all, "喝茶", 1).length, 1);
	assert.deepEqual(searchMemories(all, "？！…", 5), []);
});

test("topMemories 按重要性取前几条，不改动原数组", () => {
	const all = [memory("m001", "a", 1), memory("m002", "b", 5)];
	assert.deepEqual(ids(topMemories(all, 1)), ["m002"]);
	assert.deepEqual(ids(all), ["m001", "m002"]);
});

test("formatMemory 带编号、类型和日期；已作废的写明原因和取代关系", () => {
	assert.equal(formatMemory(memory("m001", "住在上海")), "[m001] 住在上海（fact，2026-11-02）");
	assert.equal(
		formatMemory({ ...memory("m002", "住在波士顿"), status: "invalidated", reason: "搬家了", replacedBy: "m001" }),
		"[m002] 住在波士顿（fact，2026-11-02） 已作废，由 m001 取代，原因：搬家了",
	);
	assert.equal(formatMemory({ ...memory("m003", "手写的"), source: "" }), "[m003] 手写的（fact）");
});
