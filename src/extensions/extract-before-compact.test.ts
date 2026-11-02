import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import type { AgentMessage } from "../conversation.ts";
import { buildTranscript } from "../memory/extraction.ts";
import { createFauxSession } from "../testing/faux-session.ts";
import { createExtractBeforeCompactExtension } from "./extract-before-compact.ts";

test("压缩前提炼将被压缩掉的对话，然后压缩照常进行", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pa-compact-"));
	t.after(() => rm(dir, { recursive: true, force: true }));

	const calls: { transcript: string; sessionId: string }[] = [];
	const extension = createExtractBeforeCompactExtension(async (messages: AgentMessage[], sessionId) => {
		calls.push({ transcript: buildTranscript(messages), sessionId });
		return undefined;
	});
	const harness = await createFauxSession(dir, [extension]);
	t.after(() => harness.dispose());

	// 后一轮要够长，Pi 才会把前一轮压缩掉（默认保留最近约 2 万 token）。
	const long = "很长的内容".repeat(9_000);
	harness.faux.setResponses([fauxAssistantMessage([fauxText("第一轮回答")])]);
	await harness.session.prompt("最早说的话");
	harness.faux.setResponses([fauxAssistantMessage([fauxText(`第二轮回答${long}`)])]);
	await harness.session.prompt(`后来说的话${long}`);

	// 切点落在一轮中间时，Pi 会多要一份这一轮前半段的摘要。
	harness.faux.setResponses([
		fauxAssistantMessage([fauxText("压缩后的摘要")]),
		fauxAssistantMessage([fauxText("压缩后的摘要")]),
	]);
	const result = await harness.session.compact();

	assert.equal(calls.length, 1);
	assert.equal(calls[0].transcript, "主人：最早说的话\n助理：第一轮回答");
	assert.equal(calls[0].sessionId, harness.session.sessionId);
	assert.match(result.summary, /压缩后的摘要/);
});
