import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText, type TranscriptContext } from "@earendil-works/pi-ai";
import { createFauxSession, type FauxSession } from "../testing/faux-session.ts";
import { createProfileExtension } from "./profile.ts";

let dir: string;
let profilePath: string;
let harness: FauxSession;

/** 发一句话，返回这次请求里模型实际看到的 owner_profile（后面的补丁覆盖前面的）。 */
async function sentProfile(): Promise<string | undefined> {
	let seen: string | undefined;
	harness.faux.setResponses([
		(context: TranscriptContext) => {
			for (const message of context.messages) {
				const section = message.role === "system" ? message.sections?.owner_profile : undefined;
				if (section) seen = section;
			}
			return fauxAssistantMessage([fauxText("好")]);
		},
	]);
	await harness.session.prompt("你好");
	return seen;
}

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "pa-profile-"));
	profilePath = join(dir, "profile.json");
	harness = await createFauxSession(dir, [createProfileExtension(profilePath)]);
});

after(async () => {
	harness.dispose();
	await rm(dir, { recursive: true, force: true });
});

test("文件不存在时不崩，也不注入画像", async () => {
	assert.equal(await sentProfile(), undefined);
});

test("画像进入系统提示词", async () => {
	await writeFile(profilePath, JSON.stringify({ basic: { name: "小明" } }));
	assert.match((await sentProfile()) ?? "", /小明/);
});

test("改了文件，同一个会话的下一句立刻生效", async () => {
	await writeFile(profilePath, JSON.stringify({ basic: { name: "小明" }, preferences: { food: ["不吃香菜"] } }));
	assert.match((await sentProfile()) ?? "", /不吃香菜/);
});

test("文件写坏时沿用上一份", async () => {
	await writeFile(profilePath, "{ 写坏了");
	assert.match((await sentProfile()) ?? "", /不吃香菜/);
});

test("能读记事本保存的带 BOM 文件", async () => {
	await writeFile(profilePath, `﻿${JSON.stringify({ basic: { name: "小红" } })}`);
	assert.match((await sentProfile()) ?? "", /小红/);
});
