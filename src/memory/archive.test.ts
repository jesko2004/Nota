import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createConversationSearchTool } from "../tools/conversations.ts";
import { formatArchivedTurn, searchConversations } from "./archive.ts";

let dir: string;

/** 按 Pi 的会话文件格式写一段对话。turns 里每项是 [用户的话, 助理的话]，parent 可以指定分支。 */
async function writeSession(
	id: string,
	entries: { id: string; parent: string | null; role: "user" | "assistant"; text: string; time: string }[],
) {
	const lines = [
		{ type: "session", version: 3, id, timestamp: "2026-11-01T00:00:00.000Z" },
		{ type: "model_change", id: `${id}-m`, parentId: null, timestamp: "2026-11-01T00:00:00.000Z" },
		...entries.map((entry) => ({
			type: "message",
			id: entry.id,
			parentId: entry.parent ?? `${id}-m`,
			timestamp: entry.time,
			message: { role: entry.role, content: [{ type: "text", text: entry.text }] },
		})),
	];
	await writeFile(join(dir, `${id}.jsonl`), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
}

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "pa-archive-"));
	await mkdir(dir, { recursive: true });
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

test("在旧对话里找到一问一答，匹配多的靠前，一样多时新的靠前", async () => {
	await writeSession("s1", [
		{ id: "a", parent: null, role: "user", text: "推荐一家杭州的面馆", time: "2026-11-01T10:00:00Z" },
		{ id: "b", parent: "a", role: "assistant", text: "可以去奎元馆，片儿川很有名。\n依据：无", time: "2026-11-01T10:00:05Z" },
	]);
	await writeSession("s2", [
		{ id: "c", parent: null, role: "user", text: "今天天气怎么样", time: "2026-11-03T10:00:00Z" },
		{ id: "d", parent: "c", role: "assistant", text: "杭州下雨", time: "2026-11-03T10:00:05Z" },
	]);
	const turns = await searchConversations(dir, "杭州 面馆");
	// 两个词都匹配的排在只匹配“杭州”的前面。
	assert.equal(turns.length, 2);
	assert.equal(turns[0].question, "推荐一家杭州的面馆");
	assert.equal(turns[1].question, "今天天气怎么样");
	assert.equal(turns[0].answer, "可以去奎元馆，片儿川很有名。");
	assert.equal(
		formatArchivedTurn(turns[0], "小明"),
		"[c20261101] 2026-11-01\n小明：推荐一家杭州的面馆\n助理：可以去奎元馆，片儿川很有名。",
	);
});

test("用 /back 撤回的问答还在文件里，但不算数，找不到", async () => {
	await writeSession("s1", [
		{ id: "a", parent: null, role: "user", text: "我住哪", time: "2026-11-01T10:00:00Z" },
		{ id: "b", parent: "a", role: "assistant", text: "你住北京", time: "2026-11-01T10:00:05Z" },
		// 撤回后从开头重新问，新的分支接在最前面。
		{ id: "c", parent: null, role: "user", text: "我住上海", time: "2026-11-01T10:01:00Z" },
		{ id: "d", parent: "c", role: "assistant", text: "知道了，你住上海", time: "2026-11-01T10:01:05Z" },
	]);
	assert.deepEqual(await searchConversations(dir, "北京"), []);
	assert.equal((await searchConversations(dir, "上海"))[0].answer, "知道了，你住上海");
});

test("多个词时至少匹配一半，一个词也不沾边的不算；可以排除当前这段对话", async () => {
	await writeSession("s1", [
		{ id: "a", parent: null, role: "user", text: "那家咖啡店叫什么", time: "2026-11-01T10:00:00Z" },
		{ id: "b", parent: "a", role: "assistant", text: "叫蓝瓶", time: "2026-11-01T10:00:05Z" },
	]);
	assert.equal((await searchConversations(dir, "咖啡")).length, 1);
	assert.deepEqual(await searchConversations(dir, "火锅 饭店 预订"), []);
	assert.deepEqual(await searchConversations(dir, "咖啡", { excludeSession: "s1" }), []);
});

test("文件夹不存在或文件坏了也不报错", async () => {
	assert.deepEqual(await searchConversations(join(dir, "没有"), "茶"), []);
	await writeFile(join(dir, "bad.jsonl"), "不是 JSON\n");
	assert.deepEqual(await searchConversations(dir, "茶"), []);
});

test("工具：只读，找不到时如实说", async () => {
	const tool = createConversationSearchTool(dir);
	assert.equal(tool.tier, "L0");
	assert.equal(tool.external, undefined);
	const output = await tool.definition.execute("t", { query: "火锅" }, undefined, undefined, undefined as never);
	assert.match(output.content.map((block) => (block.type === "text" ? block.text : "")).join(""), /没有找到和“火锅”有关的内容/);
});
