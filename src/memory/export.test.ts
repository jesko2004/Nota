import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readAboutProfile } from "./about.ts";
import { formatContextSnippet, formatExport } from "./export.ts";
import type { Memory } from "./store.ts";

test("“关于我”的基本信息：只列有中文名、填了的项，列表连起来；读不到时名字是“用户”", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pa-about-"));
	try {
		const path = join(dir, "profile.json");
		await writeFile(
			path,
			JSON.stringify({
				basic: { name: "小明", city: "杭州", timezone: "Asia/Shanghai", language: "zh-CN" },
				preferences: { food: ["不吃香菜", "少辣"], reply_style: "", hobby: "爬山" },
				routine: { quiet_hours: "23:00-08:00" },
			}),
		);
		assert.deepEqual(await readAboutProfile(path), {
			name: "小明",
			fields: [
				{ label: "城市", value: "杭州" },
				{ label: "饮食", value: "不吃香菜、少辣" },
				{ label: "免打扰时段", value: "23:00-08:00" },
			],
		});
		assert.deepEqual(await readAboutProfile(join(dir, "没有.json")), { name: "用户", fields: [] });
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

const memory = (fields: Partial<Memory> & Pick<Memory, "id" | "content">): Memory => ({
	type: "preference",
	status: "active",
	source: "会话 s，2026-11-02",
	importance: 3,
	...fields,
});

test("导出：按类型列出记得的事和出处，作废的写原因和取代者，修改记录标出撤销过的", () => {
	const markdown = formatExport({
		about: { name: "小明", fields: [{ label: "城市", value: "杭州" }] },
		memories: [
			memory({
				id: "m001",
				content: "喜欢喝绿茶",
				status: "invalidated",
				invalidatedAt: "2026-11-05",
				reason: "改喝乌龙茶了",
				replacedBy: "m002",
			}),
			memory({ id: "m002", content: "喜欢喝乌龙茶", origin: "said", quote: "我现在爱喝乌龙茶" }),
			memory({ id: "m003", content: "工作压力大", type: "fact", origin: "inferred" }),
			memory({ id: "m004", content: "常熬夜", type: "fact", origin: "inferred", confirmedAt: "2026-11-10" }),
		],
		entries: [
			{
				sha: "a".repeat(40),
				time: "2026-11-05T10:00:00.000Z",
				subject: "",
				title: "作废 m001 「喜欢喝绿茶」，原因：改喝乌龙茶了",
				kind: "change",
				items: [],
				reverted: true,
				undoable: false,
			},
		],
		now: "2026-11-19T08:00:00.000Z",
	});
	assert.match(markdown, /^# 小明 的记忆\n/);
	assert.match(markdown, /## 基本信息\n\n- 城市：杭州\n/);
	assert.match(markdown, /## 现在记得的（3 条）/);
	assert.match(markdown, /### 偏好\n\n- 喜欢喝乌龙茶（2026-11-02 记，亲口说：“我现在爱喝乌龙茶”，m002）\n/);
	assert.match(markdown, /- 工作压力大（2026-11-02 记，推断，待核实，m003）/);
	assert.match(markdown, /- 常熬夜（2026-11-02 记，推断，你 2026-11-10 确认过，m004）/);
	assert.match(markdown, /## 已作废（1 条）\n\n- 喜欢喝绿茶（2026-11-05 作废，原因：改喝乌龙茶了，由“喜欢喝乌龙茶”取代，m001）/);
	assert.match(
		markdown,
		/## 修改记录（1 次，新的在前）\n\n- 2026-11-05 \d{2}:00 作废 m001 「喜欢喝绿茶」，原因：改喝乌龙茶了（后来撤销了）/,
	);
});

test("复制个人上下文：只带生效记忆与基本画像，适合粘贴给网页版 AI", () => {
	const snippet = formatContextSnippet({
		about: { name: "Andy", fields: [{ label: "城市", value: "杭州" }] },
		memories: [
			memory({ id: "m001", content: "喜欢喝绿茶", status: "invalidated" }),
			memory({ id: "m002", content: "喜欢喝乌龙茶", origin: "said", importance: 4 }),
			memory({ id: "m003", content: "偏好简洁结论", type: "preference", origin: "inferred", importance: 3 }),
		],
	});
	assert.match(snippet, /称呼：Andy/);
	assert.match(snippet, /基本信息：城市：杭州/);
	assert.match(snippet, /- \[偏好\] 喜欢喝乌龙茶（亲口说）/);
	assert.match(snippet, /- \[偏好\] 偏好简洁结论（推断待核实）/);
	assert.doesNotMatch(snippet, /喜欢喝绿茶/);
});
