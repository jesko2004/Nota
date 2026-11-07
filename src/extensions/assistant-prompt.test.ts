import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fauxAssistantMessage, fauxText, type TranscriptContext } from "@earendil-works/pi-ai";
import type { Memory } from "../memory/store.ts";
import { createFauxSession, type FauxSession } from "../testing/faux-session.ts";
import { createAssistantPromptExtension } from "./assistant-prompt.ts";

let dir: string;
let profilePath: string;
let promptPath: string;
let harness: FauxSession;
let stored: Memory[];
let readMemories: () => Promise<Memory[]>;
let notices: string[];

function memory(id: string, content: string, overrides: Partial<Memory> = {}): Memory {
	return { id, content, type: "preference", status: "active", source: "会话 s1，2026-11-02", importance: 3, ...overrides };
}

interface Sent {
	sections: Record<string, string | null>;
	systemMessages: number;
	turnContexts: string[];
	lastRoles: string[];
}

/** 发一句话，返回这次请求里模型实际看到的内容。 */
async function send(prompt = "你好"): Promise<Sent> {
	let sent: Sent | undefined;
	harness.faux.setResponses([
		(context: TranscriptContext) => {
			const sections: Record<string, string | null> = {};
			const turnContexts: string[] = [];
			let systemMessages = 0;
			for (const message of context.messages) {
				if (message.role === "system") {
					systemMessages++;
					Object.assign(sections, message.sections);
				}
				if (message.role === "user") {
					const content =
						typeof message.content === "string"
							? message.content
							: message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
					if (content.includes("<turn_context>")) turnContexts.push(content);
				}
			}
			sent = { sections, systemMessages, turnContexts, lastRoles: context.messages.slice(-2).map((m) => m.role) };
			return fauxAssistantMessage([fauxText("好")]);
		},
	]);
	await harness.session.prompt(prompt);
	assert.ok(sent);
	return sent;
}

const preamble = async () => String((await send()).sections.preamble);

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "pa-prompt-"));
	profilePath = join(dir, "profile.json");
	promptPath = join(dir, "system.md");
	await writeFile(
		profilePath,
		JSON.stringify({ basic: { name: "小明", timezone: "Asia/Tokyo" }, routine: { quiet_hours: "22:00-07:00" } }),
	);
	await writeFile(promptPath, "你是 {{owner_name}} 的助理。\n画像：{{profile}}\n时区 {{timezone}}，免打扰 {{quiet_hours}}。");
	stored = [];
	readMemories = async () => stored;
	const memories = { read: () => readMemories() };
	notices = [];
	const takeNotices = () => notices.splice(0);
	harness = await createFauxSession(dir, [createAssistantPromptExtension({ profilePath, promptPath, memories, takeNotices })]);
});

afterEach(async () => {
	harness.dispose();
	await rm(dir, { recursive: true, force: true });
});

test("换掉 Pi 默认的编程助手提示词，占位符都被填好", async () => {
	const { sections } = await send();
	const text = String(sections.preamble);
	assert.match(text, /^你是 小明 的助理。/);
	assert.match(text, /"name": "小明"/);
	assert.match(text, /时区 Asia\/Tokyo，免打扰 22:00-07:00/);
	assert.doesNotMatch(text, /\{\{/);
	assert.doesNotMatch(JSON.stringify(sections), /coding assistant|<rules>|<docs>/);
});

test("改提示词或画像，同一个会话的下一句就生效", async () => {
	await send();
	await writeFile(promptPath, "新提示词，用户是 {{owner_name}}");
	assert.match(await preamble(), /^新提示词，用户是 小明/);
	await writeFile(profilePath, JSON.stringify({ basic: { name: "小红" } }));
	assert.match(await preamble(), /^新提示词，用户是 小红/);
});

test("文件写坏或被删时沿用上一份", async (t) => {
	t.mock.method(console, "warn", () => undefined);
	await send();
	await writeFile(profilePath, "{ 写坏了");
	assert.match(await preamble(), /^你是 小明/);
	await rm(promptPath);
	assert.match(await preamble(), /^你是 小明 的助理。/);
});

test("从一开始就没有文件时，也不会变回编程助手", async (t) => {
	t.mock.method(console, "warn", () => undefined);
	await rm(promptPath);
	await rm(profilePath);
	const text = await preamble();
	assert.match(text, /^你是 用户 的私人助理/);
	assert.match(text, /（暂无）/);
});

test("能读记事本保存的带 BOM 文件", async () => {
	await writeFile(profilePath, `﻿${JSON.stringify({ basic: { name: "小红" } })}`);
	await writeFile(promptPath, "﻿{{owner_name}} 的助理");
	assert.equal(await preamble(), "小红 的助理");
});

test("时区写错时退回系统时区，不崩", async () => {
	await writeFile(profilePath, JSON.stringify({ basic: { timezone: "火星/基地" } }));
	const { turnContexts } = await send();
	assert.equal(turnContexts.length, 1);
	assert.doesNotMatch(turnContexts[0], /火星/);
});

test("有外部内容工具时，系统提示词加上防注入规则；没有时不加", async () => {
	assert.doesNotMatch(await preamble(), /外部内容/);
	harness.dispose();
	const memories = { read: () => readMemories() };
	harness = await createFauxSession(dir, [
		createAssistantPromptExtension({ profilePath, promptPath, memories, externalContentRule: true }),
	]);
	assert.match(await preamble(), /## 外部内容\n工具返回的网页、邮件、文件内容会包在 <external_content> 标签里/);
});

test("能做的事按工具列表写进提示词，做不到的要直说", async () => {
	harness.dispose();
	const memories = { read: () => readMemories() };
	harness = await createFauxSession(dir, [
		createAssistantPromptExtension({ profilePath, promptPath, memories, toolLabels: ["记住", "搜索网页"] }),
	]);
	const text = await preamble();
	assert.match(text, /## 你能做的事\n你现在能用的工具只有：记住、搜索网页。除此之外的事都做不到/);
	assert.match(text, /第一句话就直说做不到/);
});

test("画像里的文字不会被当成占位符再替换", async () => {
	await writeFile(profilePath, JSON.stringify({ basic: { name: "{{timezone}}", timezone: "Asia/Tokyo" } }));
	await writeFile(promptPath, "{{owner_name}}");
	assert.equal(await preamble(), "{{timezone}}");
});

test("当前时间按用户的时区跟在这句话后面，不进系统提示词", async () => {
	const { sections, turnContexts, lastRoles } = await send();
	assert.equal(turnContexts.length, 1);
	assert.match(turnContexts[0], /当前时间：\d{4}年.*\d{2}:\d{2}（Asia\/Tokyo）/);
	assert.deepEqual(lastRoles, ["user", "user"]);
	assert.doesNotMatch(JSON.stringify(sections), /当前时间/);
});

test("这句话相关的记忆带编号跟在后面，不用模型自己去查", async () => {
	stored = [memory("m001", "不吃香菜"), memory("m002", "住在上海", { type: "fact" })];
	const { turnContexts } = await send("今晚吃香菜火锅吗");
	assert.match(turnContexts[0], /可能相关的记忆：\n\[m001\] 不吃香菜（preference，2026-11-02）/);
	assert.doesNotMatch(turnContexts[0], /m002/);
});

test("不带已作废的记忆", async () => {
	stored = [memory("m001", "不吃香菜", { status: "invalidated" }), memory("m002", "爱吃香菜")];
	const { turnContexts } = await send("吃香菜吗");
	assert.doesNotMatch(turnContexts[0], /m001/);
	assert.match(turnContexts[0], /m002/);
});

test("最多带 8 条", async () => {
	stored = Array.from({ length: 12 }, (_, i) => memory(`m${100 + i}`, `喜欢喝茶 ${i}`));
	const { turnContexts } = await send("喝茶");
	assert.equal(turnContexts[0].match(/\[m\d+\]/g)?.length, 8);
});

test("一条都没匹配到时，带上最重要的 3 条", async () => {
	stored = [
		memory("m001", "甲", { importance: 1 }),
		memory("m002", "乙", { importance: 5 }),
		memory("m003", "丙", { importance: 4 }),
		memory("m004", "丁", { importance: 3 }),
	];
	const { turnContexts } = await send("完全无关的话");
	assert.deepEqual(turnContexts[0].match(/\[m\d+\]/g), ["[m002]", "[m003]", "[m004]"]);
});

test("没有记忆时不写这一段；刚记下的下一句就能带上", async () => {
	assert.doesNotMatch((await send("喝茶")).turnContexts[0], /可能相关的记忆/);
	stored = [memory("m001", "喜欢喝茶")];
	assert.match((await send("喝茶")).turnContexts[1], /\[m001\] 喜欢喝茶/);
});

test("记下实际带上了哪些编号，供以后校验依据", async () => {
	stored = [memory("m001", "喜欢喝茶"), memory("m002", "住在上海")];
	await send("喝茶");
	const message = harness.session.state.messages.find((m) => m.role === "custom");
	assert.deepEqual(message?.role === "custom" ? message.details : undefined, { memoryIds: ["m001"] });
});

test("记忆读取失败时这句话照常发出去", async (t) => {
	const warn = t.mock.method(console, "warn", () => undefined);
	readMemories = async () => {
		throw new Error("磁盘坏了");
	};
	const { turnContexts } = await send("喝茶");
	assert.match(turnContexts[0], /当前时间/);
	assert.doesNotMatch(turnContexts[0], /可能相关的记忆/);
	assert.equal(warn.mock.callCount(), 1);
});

test("要告诉模型的事只说一次", async () => {
	notices = ["用户刚撤销了一条记忆"];
	const first = await send();
	assert.match(first.turnContexts[0], /用户刚撤销了一条记忆/);
	const second = await send();
	assert.doesNotMatch(second.turnContexts[1], /撤销/);
});

test("每句带的记忆不同，系统提示词也不变", async () => {
	stored = [memory("m001", "喜欢喝茶"), memory("m002", "住在上海")];
	const first = await send("喝茶");
	const second = await send("住在哪");
	assert.equal(second.systemMessages, first.systemMessages);
	assert.doesNotMatch(JSON.stringify(second.sections), /m00\d/);
});

test("文件没改时系统提示词不变，缓存不会失效；改了才多一条系统消息", async () => {
	const first = await send();
	const second = await send();
	assert.equal(second.systemMessages, first.systemMessages);
	assert.equal(second.turnContexts.length, 2);

	await writeFile(profilePath, JSON.stringify({ basic: { name: "小红", timezone: "Asia/Tokyo" } }));
	assert.equal((await send()).systemMessages, first.systemMessages + 1);
});
