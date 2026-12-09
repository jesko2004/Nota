import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { git } from "../git.ts";
import { ensureDataRepo } from "../init-data.ts";
import { describeMemoryChange, findLastMemoryChange, undoMemoryChange } from "./history.ts";
import { parseItems, readLedger, undoLedgerEntry } from "./ledger.ts";
import { createMemoryRepository } from "./repository.ts";

let dir: string;
let memoriesDir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "pa-ledger-"));
	await ensureDataRepo(dir);
	memoriesDir = join(dir, "memories");
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

test("新增、作废、撤销都在账本里，最新的在前；撤销过的不能再撤销", async () => {
	const memories = createMemoryRepository(memoriesDir);
	await memories.add({ content: "喜欢喝茶", type: "preference", source: "会话 s，2026-11-02" });
	await memories.invalidate("m001", { reason: "改喝咖啡了" });
	const last = await findLastMemoryChange(memoriesDir);
	assert.ok(last);
	await undoMemoryChange(memoriesDir, last);

	const entries = await readLedger(memoriesDir);
	assert.deepEqual(
		entries.map((entry) => [entry.kind, entry.title, entry.reverted, entry.undoable]),
		[
			["revert", "撤销了：作废 m001 「喜欢喝茶」，原因：改喝咖啡了", false, false],
			["change", "作废 m001 「喜欢喝茶」，原因：改喝咖啡了", true, false],
			["change", "新增 m001 「喜欢喝茶」", false, true],
		],
	);
	assert.deepEqual(entries[1].items, [{ action: "invalidated", id: "m001", content: "喜欢喝茶", reason: "改喝咖啡了" }]);
	assert.deepEqual(entries[2].items, [{ action: "added", id: "m001", content: "喜欢喝茶" }]);
	assert.match(entries[0].time, /^\d{4}-\d{2}-\d{2}T/);
});

test("一次提交改了好几条（整段对话的提炼）：从改动内容里把每一条都找出来", async () => {
	const memories = createMemoryRepository(memoriesDir);
	await memories.add({ content: "住在北京", type: "fact", source: "s" });
	// 模拟提炼：同一个提交里新增一条、作废一条。
	await writeFile(
		join(memoriesDir, "fact.md"),
		[
			"## m001 住在北京",
			"- type: fact",
			"- status: invalidated",
			"- source: s",
			"- importance: 3",
			"- invalidated_at: 2026-11-08",
			"- reason: 搬家了",
			"- replaced_by: m002",
			"",
			"## m002 住在上海",
			"- type: fact",
			"- status: active",
			"- source: s",
			"- importance: 3",
			"",
		].join("\n"),
	);
	await git(dir, "add", "-A");
	await git(dir, "commit", "-q", "-m", "memory: 对话提炼，新增 1 条，更新 0 条，作废 1 条");

	const [entry] = await readLedger(memoriesDir);
	assert.equal(entry.title, "对话提炼，新增 1 条，更新 0 条，作废 1 条");
	assert.deepEqual(entry.items, [
		{ action: "added", id: "m002", content: "住在上海" },
		{ action: "invalidated", id: "m001", content: "住在北京", reason: "搬家了" },
	]);
});

test("画像修改也在账本里；建仓库、备份这类提交不算", async () => {
	await writeFile(join(dir, "profile.json"), '{"basic":{"city":"杭州"}}\n');
	await git(dir, "add", "-A");
	await git(dir, "commit", "-q", "-m", "memory: 画像 城市 改为“杭州”");
	await writeFile(join(dir, "logs", "x.txt"), "x");
	await git(dir, "add", "-A");
	await git(dir, "commit", "-q", "-m", "backup: 日志");

	const entries = await readLedger(memoriesDir);
	assert.deepEqual(
		entries.map((entry) => [entry.kind, entry.title]),
		[["profile", "画像 城市 改为“杭州”"]],
	);
});

test("同一个编号一减一加是改写，不是新记忆", () => {
	const patch = [
		"diff --git a/memories/fact.md b/memories/fact.md",
		"-## m001 主人住在北京",
		"+## m001 Andy 住在北京",
		" - type: fact",
	].join("\n");
	assert.deepEqual(parseItems(patch), [{ action: "edited", id: "m001", content: "Andy 住在北京" }]);
});

test("撤销较早的修改：Git 撤销冲突时按意思撤销，别的记忆不受影响，账本认得它撤销过了", async () => {
	const memories = createMemoryRepository(memoriesDir);
	await memories.add({ content: "喜欢喝乌龙茶", type: "preference", source: "s" });
	await memories.invalidate("m001", { reason: "改喝咖啡了" });
	await memories.add({ content: "喜欢喝咖啡", type: "preference", source: "s" });
	await memories.add({ content: "讨厌香菜", type: "preference", source: "s" });

	const find = async (title: string) => {
		const entry = (await readLedger(memoriesDir)).find((item) => item.title.startsWith(title));
		assert.ok(entry, title);
		return entry;
	};
	// 后面紧挨着加了两条，Git 直接撤销这两次都会冲突。
	await undoLedgerEntry(memoriesDir, await find("作废 m001"));
	await undoLedgerEntry(memoriesDir, await find("新增 m002"));

	assert.deepEqual(
		(await memories.read()).map((memory) => [memory.id, memory.content, memory.status, memory.reason]),
		[
			["m001", "喜欢喝乌龙茶", "active", undefined],
			["m003", "讨厌香菜", "active", undefined],
		],
	);
	const entries = await readLedger(memoriesDir);
	assert.equal(entries.find((entry) => entry.title.startsWith("作废 m001"))?.reverted, true);
	assert.equal(entries.find((entry) => entry.title.startsWith("新增 m002"))?.undoable, false);
	assert.equal(await git(dir, "status", "--porcelain").then((result) => result.stdout), "");
});

test("按意思撤销前先检查：那条记忆后来又被改过，就不动，说清楚原因", async () => {
	const memories = createMemoryRepository(memoriesDir);
	await memories.add({ content: "住在北京", type: "fact", source: "s" });
	await memories.invalidate("m001", { reason: "搬家了" });
	await memories.add({ content: "住在上海", type: "fact", source: "s" });
	const entries = await readLedger(memoriesDir);
	const invalidation = entries.find((entry) => entry.title.startsWith("作废 m001"));
	assert.ok(invalidation);
	await undoLedgerEntry(memoriesDir, invalidation);
	// 账本页面是旧的，又点了一次。
	await assert.rejects(undoLedgerEntry(memoriesDir, { ...invalidation, undoable: true }), /后来又被改过|撤销不了/);
	assert.equal((await memories.read())[0].status, "active");
});

test("确认推断的记忆也在账本里，能撤销，撤销后回到待核实", async () => {
	const memories = createMemoryRepository(memoriesDir);
	await memories.add({ content: "工作压力大", type: "fact", source: "会话 s，2026-11-02", origin: { kind: "inferred" } });
	await memories.add({ content: "喜欢喝茶", type: "fact", source: "会话 s，2026-11-02" });
	await memories.confirm("m001");
	const [entry] = await readLedger(memoriesDir);
	assert.equal(entry.title, "确认 m001 「工作压力大」，用户说这条推断是对的");
	assert.deepEqual(entry.items, [{ action: "confirmed", id: "m001", content: "工作压力大" }]);

	await undoLedgerEntry(memoriesDir, entry);
	const [first, second] = await memories.read();
	assert.equal(first.confirmedAt, undefined);
	assert.equal(second.content, "喜欢喝茶");
	assert.equal((await readLedger(memoriesDir))[1].reverted, true);
});

test("修改的说法去掉来源，来源里套着括号也去得干净", () => {
	assert.equal(
		describeMemoryChange("memory: 新增 m006 「明前茶最贵」（来自会话 s4，2026-11-12（读过外部内容））"),
		"新增 m006 「明前茶最贵」",
	);
	assert.equal(describeMemoryChange("memory: 新增 m001 「不吃香菜」（来自会话 s1，2026-11-02）"), "新增 m001 「不吃香菜」");
});
