import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText, type TranscriptContext } from "@earendil-works/pi-ai";
import { registerFauxProvider } from "@earendil-works/pi-ai/compat";
import {
	type AgentSession,
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createProfileExtension } from "./profile.ts";

// 用假模型跑真实的 Pi 会话，不花钱、不联网，直接检查发给模型的系统提示词。
const faux = registerFauxProvider();
let dir: string;
let profilePath: string;
let session: AgentSession;

/** 发一句话，返回这次请求里模型实际看到的 owner_profile（后面的补丁覆盖前面的）。 */
async function sentProfile(): Promise<string | undefined> {
	let seen: string | undefined;
	faux.setResponses([
		(context: TranscriptContext) => {
			for (const message of context.messages) {
				const section = message.role === "system" ? message.sections?.owner_profile : undefined;
				if (section) seen = section;
			}
			return fauxAssistantMessage([fauxText("好")]);
		},
	]);
	await session.prompt("你好");
	return seen;
}

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "pa-profile-"));
	profilePath = join(dir, "profile.json");

	const model = faux.getModel();
	const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null });
	modelRuntime.registerProvider(model.provider, {
		baseUrl: model.baseUrl,
		apiKey: "faux-key",
		api: faux.api,
		models: faux.models.map((m) => ({
			id: m.id,
			name: m.name,
			api: m.api,
			reasoning: m.reasoning,
			input: m.input,
			inputLimits: m.inputLimits,
			cost: m.cost,
			contextWindow: m.contextWindow,
			maxTokens: m.maxTokens,
			baseUrl: m.baseUrl,
		})),
	});

	const settingsManager = SettingsManager.inMemory();
	const resourceLoader = new DefaultResourceLoader({
		cwd: dir,
		agentDir: dir,
		settingsManager,
		extensionFactories: [createProfileExtension(profilePath)],
	});
	await resourceLoader.reload();

	({ session } = await createAgentSession({
		cwd: dir,
		agentDir: dir,
		model,
		modelRuntime,
		resourceLoader,
		settingsManager,
		noTools: "all",
		sessionManager: SessionManager.inMemory(dir),
	}));
});

after(async () => {
	session.dispose();
	faux.unregister();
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
