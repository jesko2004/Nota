import assert from "node:assert/strict";
import { test } from "node:test";
import { describeConflict } from "./conflicts.ts";
import type { Memory } from "./store.ts";
import { findTidySuggestions, lastDateIn } from "./tidy.ts";

const memory = (id: string, content: string, type: Memory["type"] = "preference", source = "会话 s，2026-11-02"): Memory => ({
	id,
	content,
	type,
	status: "active",
	source,
	importance: 3,
});

const NOW = new Date(2026, 10, 19, 12, 0);

test("几乎一样的两条：留较新的，作废较早的；问题写成人话", () => {
	const [suggestion, ...rest] = findTidySuggestions(
		[memory("m001", "用户喜欢喝乌龙茶"), memory("m002", "住在杭州", "fact"), memory("m005", "用户喜欢喝乌龙茶。")],
		NOW,
	);
	assert.equal(rest.length, 0);
	assert.equal(suggestion.kind, "duplicate");
	assert.equal(suggestion.oldId, "m001");
	assert.equal(suggestion.replacedBy, "m005");
	assert.equal(describeConflict(suggestion).question, "“用户喜欢喝乌龙茶”和“用户喜欢喝乌龙茶。”说的是一回事，要只留下后面这条吗？");
});

test("意思相反、类型不同、只是有点像的，都不算重复", () => {
	const suggestions = findTidySuggestions(
		[
			memory("m001", "用户喜欢喝乌龙茶"),
			memory("m002", "用户不喜欢喝乌龙茶"),
			memory("m003", "用户喜欢喝乌龙茶", "fact"),
			memory("m004", "用户喜欢喝绿茶"),
		],
		NOW,
	);
	assert.deepEqual(
		suggestions.map((item) => item.kind),
		[],
	);
});

test("事件写着明确日期、已经过了：建议作废；没过、没写日期、每年都有的不管", () => {
	const suggestions = findTidySuggestions(
		[
			memory("m001", "用户这周末（11月7-8日）去爬山", "event"),
			memory("m002", "用户 2026-12-01 交年终报告", "event"),
			memory("m003", "用户下周三交季度总结", "event"),
			memory("m004", "用户每年 3 月 5 日过生日", "event"),
			memory("m005", "用户 11 月 7 日爱吃火锅", "preference"),
		],
		NOW,
	);
	assert.deepEqual(
		suggestions.map((item) => [item.kind, item.oldId]),
		[["expired", "m001"]],
	);
	assert.equal(suggestions[0].reason, "日期 11 月 8 日已经过了");
	assert.equal(describeConflict(suggestions[0]).question, "“用户这周末（11月7-8日）去爬山”的日期已经过了，要作废吗？");
});

test("认得几种写法的日期，范围取后一天，没写年份用给的年份", () => {
	const day = (date: Date | undefined) => date?.toLocaleDateString("sv");
	assert.equal(day(lastDateIn("2026-11-07 出发", 2025)), "2026-11-07");
	assert.equal(day(lastDateIn("2027年1月3日开会", 2026)), "2027-01-03");
	assert.equal(day(lastDateIn("11月7-8日去爬山", 2026)), "2026-11-08");
	assert.equal(day(lastDateIn("12 月 25 号聚餐", 2026)), "2026-12-25");
	assert.equal(lastDateIn("下周三交", 2026), undefined);
	assert.equal(lastDateIn("13月40日", 2026), undefined);
});
