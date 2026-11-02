import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fauxAssistantMessage, fauxText, type TranscriptContext } from "@earendil-works/pi-ai";
import { createFauxSession, type FauxSession } from "../testing/faux-session.ts";
import { createAssistantPromptExtension } from "./assistant-prompt.ts";

let dir: string;
let profilePath: string;
let promptPath: string;
let harness: FauxSession;

interface Sent {
	sections: Record<string, string | null>;
	systemMessages: number;
	turnContexts: string[];
	lastRoles: string[];
}

/** 发一句话，返回这次请求里模型实际看到的内容。 */
async function send(): Promise<Sent> {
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
					const content = typeof message.content === "string" ? message.content : JSON.stringify(message.content);
					if (content.includes("<turn_context>")) turnContexts.push(content);
				}
			}
			sent = { sections, systemMessages, turnContexts, lastRoles: context.messages.slice(-2).map((m) => m.role) };
			return fauxAssistantMessage([fauxText("好")]);
		},
	]);
	await harness.session.prompt("你好");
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
	harness = await createFauxSession(dir, [createAssistantPromptExtension({ profilePath, promptPath })]);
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
	await writeFile(promptPath, "新提示词，主人是 {{owner_name}}");
	assert.match(await preamble(), /^新提示词，主人是 小明/);
	await writeFile(profilePath, JSON.stringify({ basic: { name: "小红" } }));
	assert.match(await preamble(), /^新提示词，主人是 小红/);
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
	assert.match(text, /^你是 主人 的私人助理/);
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

test("画像里的文字不会被当成占位符再替换", async () => {
	await writeFile(profilePath, JSON.stringify({ basic: { name: "{{timezone}}", timezone: "Asia/Tokyo" } }));
	await writeFile(promptPath, "{{owner_name}}");
	assert.equal(await preamble(), "{{timezone}}");
});

test("当前时间按主人的时区跟在这句话后面，不进系统提示词", async () => {
	const { sections, turnContexts, lastRoles } = await send();
	assert.equal(turnContexts.length, 1);
	assert.match(turnContexts[0], /当前时间：\d{4}年.*\d{2}:\d{2}（Asia\/Tokyo）/);
	assert.deepEqual(lastRoles, ["user", "user"]);
	assert.doesNotMatch(JSON.stringify(sections), /当前时间/);
});

test("文件没改时系统提示词不变，缓存不会失效；改了才多一条系统消息", async () => {
	const first = await send();
	const second = await send();
	assert.equal(second.systemMessages, first.systemMessages);
	assert.equal(second.turnContexts.length, 2);

	await writeFile(profilePath, JSON.stringify({ basic: { name: "小红", timezone: "Asia/Tokyo" } }));
	assert.equal((await send()).systemMessages, first.systemMessages + 1);
});
