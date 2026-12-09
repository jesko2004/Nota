import assert from "node:assert/strict";
import { test } from "node:test";
import { createCitationFilter, formatCitations, resolveCitations, shownMemoryIds } from "./citations.ts";
import type { AgentMessage } from "./conversation.ts";
import type { Memory } from "./memory/store.ts";

/** 把文字切成每段 n 个字喂进去，模拟流式输出。 */
function run(text: string, size = 1) {
	const filter = createCitationFilter();
	let shown = "";
	for (let i = 0; i < text.length; i += size) shown += filter.feed(text.slice(i, i + size));
	shown += filter.flush();
	return { shown, citations: filter.citations() };
}

function memory(id: string, content: string, overrides: Partial<Memory> = {}): Memory {
	return { id, content, type: "fact", status: "active", source: "会话 s，2026-11-02", importance: 3, ...overrides };
}

test("扣下依据行和它前面的空行，正文原样显示", () => {
	for (const size of [1, 3, 1000]) {
		const { shown, citations } = run("别放花生。\n\n依据：m001, p.preferences.food", size);
		assert.equal(shown, "别放花生。\n");
		assert.deepEqual(citations, ["m001", "p.preferences.food"]);
	}
});

test("依据行的各种写法：半角冒号、加粗、顿号、结尾换行", () => {
	for (const text of ["好\n依据: m001、m002\n", "好\n**依据：m001，m002**", "好\n依据：m001 m002"]) {
		const { shown, citations } = run(text);
		assert.equal(shown, "好\n");
		assert.deepEqual(citations, ["m001", "m002"]);
	}
});

test("空的依据行也去掉", () => {
	const { shown, citations } = run("查不到天气。\n\n依据：");
	assert.equal(shown, "查不到天气。\n");
	assert.deepEqual(citations, []);
});

test("“依据：无”也去掉", () => {
	for (const text of ["查不到。\n\n依据：无", "查不到。\n\n依据：无（m002 已撤销）"]) {
		const { shown, citations } = run(text);
		assert.equal(shown, "查不到。\n");
		assert.deepEqual(citations, []);
	}
});

test("不是依据行的话不受影响", () => {
	for (const text of ["依据这份报告来看还行", "依据：这份报告来看还行", "依法办事", "第一行\n\n第二行"]) {
		const { shown, citations } = run(text);
		assert.equal(shown, text);
		assert.deepEqual(citations, []);
	}
});

test("正文一边生成一边显示，不会攒到最后", () => {
	const filter = createCitationFilter();
	assert.equal(filter.feed("今天"), "今天");
	assert.equal(filter.feed("星期一"), "星期一");
	assert.equal(filter.feed("\n"), "\n");
	assert.equal(filter.feed("依"), "");
	assert.equal(filter.feed("法"), "依法");
});

test("中间的空行保留，只有结尾的空行去掉", () => {
	assert.equal(run("第一段\n\n第二段\n\n\n").shown, "第一段\n\n第二段\n");
});

test("只显示这段对话真见过的记忆，编造的去掉", () => {
	const memories = [memory("m001", "不吃香菜"), memory("m002", "没见过的")];
	const citations = resolveCitations(["m001", "m002", "m999"], memories, new Set(["m001", "m999"]));
	assert.deepEqual(citations, [{ label: "不吃香菜（11 月 2 日记）", memoryId: "m001" }]);
	assert.equal(formatCitations(citations), "依据：不吃香菜（11 月 2 日记）");
});

test("全是编造的时候没有依据", () => {
	assert.deepEqual(resolveCitations(["m999"], [], new Set()), []);
	assert.deepEqual(resolveCitations([], [], new Set()), []);
});

test("画像、已作废和没有日期的记忆都有合适的写法，重复的只显示一次", () => {
	const memories = [memory("m001", "住在波士顿", { status: "invalidated" }), memory("m002", "手写的", { source: "" })];
	const citations = resolveCitations(["m001", "m001", "m002", "p.basic.name"], memories, new Set(["m001", "m002"]));
	assert.equal(formatCitations(citations), "依据：住在波士顿（11 月 2 日记，已作废）；手写的；画像 basic.name");
	assert.deepEqual(
		citations.map((citation) => citation.memoryId),
		[undefined, "m002", undefined],
	);
});

test("见过的编号来自每句话带上的记忆和工具结果", () => {
	const messages = [
		{ role: "user", content: "你好", timestamp: 1 },
		{ role: "custom", customType: "turn_context", content: "", display: false, details: { memoryIds: ["m001"] }, timestamp: 2 },
		{ role: "custom", customType: "别的", content: "", display: false, details: { memoryIds: ["m009"] }, timestamp: 3 },
		{
			role: "toolResult",
			toolCallId: "1",
			toolName: "recall",
			content: [{ type: "text", text: "[m002] 甲\n[m003] 乙" }],
			isError: false,
			timestamp: 4,
		},
	] as AgentMessage[];
	assert.deepEqual([...shownMemoryIds(messages)].sort(), ["m001", "m002", "m003"]);
});

test("旧对话也能当依据：只认这次真翻到过的那天，编造的日期去掉", () => {
	assert.deepEqual(run("叫橘子。\n依据：c20261107, m001").citations, ["c20261107", "m001"]);
	const shown = shownMemoryIds([
		{
			role: "toolResult",
			toolCallId: "1",
			toolName: "search_conversations",
			content: [{ type: "text", text: "[c20261107] 2026-11-07\n用户：起名字\n助理：橘子" }],
			isError: false,
			timestamp: 1,
		},
	] as AgentMessage[]);
	assert.deepEqual([...shown], ["c20261107"]);
	assert.deepEqual(resolveCitations(["c20261107", "c20250101"], [], shown), [{ label: "11 月 7 日的对话" }]);
	assert.equal(formatCitations(resolveCitations(["c20261107"], [], shown)), "依据：11 月 7 日的对话");
});

test("依据里写明出处：亲口说、来自网页、推断；早期没有出处的不写", () => {
	const memories = [
		memory("m001", "喜欢喝茶", { origin: "said" }),
		memory("m002", "那家店周一休息", { origin: "external" }),
		memory("m003", "工作压力大", { origin: "inferred" }),
		memory("m004", "住在上海"),
	];
	const labels = resolveCitations(["m001", "m002", "m003", "m004"], memories, new Set(["m001", "m002", "m003", "m004"])).map(
		(citation) => citation.label,
	);
	assert.match(labels[0], /^喜欢喝茶（.*亲口说）$/);
	assert.match(labels[1], /来自网页）$/);
	assert.match(labels[2], /推断，待核实）$/);
	assert.doesNotMatch(labels[3], /亲口说|来自网页|推断/);
});

test("依据写在句子末尾也收得下：正文里不留编号，逐字输出和一次输出结果一样", () => {
	for (const size of [1, 3, 100]) {
		const { shown, citations } = run("乌龙茶留到明天上午喝，那时候正合适。依据：m001", size);
		assert.equal(shown, "乌龙茶留到明天上午喝，那时候正合适。");
		assert.deepEqual(citations, ["m001"]);
	}
	const several = run("推荐乌龙茶。依据：m001, m002\n");
	assert.equal(several.shown, "推荐乌龙茶。\n");
	assert.deepEqual(several.citations, ["m001", "m002"]);
});

test("句中的“依”不一定是依据：依然、依据我的经验、依据后面还有话，都原样显示", () => {
	for (const text of ["我依然推荐乌龙茶", "依据我的经验，乌龙茶好", "这是依据：我的经验", "依据：m001。另外再说一句"]) {
		const { shown, citations } = run(`开头。${text}`);
		assert.equal(shown, `开头。${text}`);
		assert.deepEqual(citations, []);
	}
});
