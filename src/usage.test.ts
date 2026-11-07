import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { addUsage, emptyUsage, formatUsd, readDailyUsage, recordUsage, type UsageEntry, usageReport } from "./usage.ts";

let logs: string;
const day = (date: number, hour = 12) => new Date(2026, 10, date, hour).getTime();
const chat = (cost: number, extra: Partial<UsageEntry> = {}): UsageEntry => ({
	kind: "chat",
	input: 100,
	output: 10,
	cacheRead: 50,
	cost,
	durationMs: 1,
	...extra,
});

beforeEach(async () => {
	logs = await mkdtemp(join(tmpdir(), "pa-usage-"));
});

afterEach(async () => {
	await rm(logs, { recursive: true, force: true });
});

test("按天汇总：对话、整理和失败分开数，不同天互不影响", async () => {
	await recordUsage(logs, chat(0.1), day(3));
	await recordUsage(logs, chat(0.2, { error: "超时" }), day(3));
	await recordUsage(logs, chat(0.3, { kind: "extract" }), day(3));
	await recordUsage(logs, chat(5), day(2));

	const today = await readDailyUsage(logs, day(3));
	assert.equal(today.chats, 2);
	assert.equal(today.extractions, 1);
	assert.equal(today.failed, 1);
	assert.equal(today.input, 300);
	assert.ok(Math.abs(today.cost - 0.6) < 1e-9);
	assert.equal((await readDailyUsage(logs, day(4))).cost, 0);
});

test("0 点算新的一天，按本地时间", async () => {
	await recordUsage(logs, chat(1), new Date(2026, 10, 3, 23, 59).getTime());
	assert.equal((await readDailyUsage(logs, new Date(2026, 10, 4, 0, 0).getTime())).cost, 0);
});

test("坏掉的行跳过，其余照算", async () => {
	await recordUsage(logs, chat(0.5), day(3));
	await appendFile(join(logs, "usage-2026-11-03.jsonl"), '半行坏数据{\n{"kind":"chat"}\n');
	await recordUsage(logs, chat(0.5), day(3));
	const today = await readDailyUsage(logs, day(3));
	assert.equal(today.cost, 1);
	assert.equal(today.chats, 2);
});

test("报错内容里的密钥不进日志", async () => {
	await recordUsage(logs, chat(0, { error: "401 sk-abcdefghijklmnopqrstuvwxyz123456" }), day(3));
	assert.doesNotMatch(await readFile(join(logs, "usage-2026-11-03.jsonl"), "utf8"), /abcdefghijklmnop/);
});

test("写不进去时不影响对话", async (t) => {
	const warn = t.mock.method(console, "warn", () => undefined);
	await recordUsage(join(logs, "\0坏路径"), chat(1), day(3));
	assert.equal(warn.mock.callCount(), 1);
});

test("/cost 的内容：今天的明细、预算和最近 7 天", async () => {
	await recordUsage(logs, chat(0.5), day(10));
	await recordUsage(logs, chat(0.25), day(4));
	await recordUsage(logs, chat(9), day(3));
	const report = await usageReport(logs, 1, day(10));
	assert.match(report, /今天：对话 1 次，整理记忆 0 次，搜索 0 次，失败 0 次/);
	assert.match(report, /花费：约 \$0\.50，每日预算 \$1\.00/);
	assert.match(report, /最近 7 天：约 \$0\.75/);
	assert.doesNotMatch(await usageReport(logs, 0, day(10)), /预算/);
});

test("金额太小时多留几位，不显示成 0", () => {
	assert.equal(formatUsd(0.0002), "$0.0002");
	assert.equal(formatUsd(1.5), "$1.50");
});

test("累加模型回复上的用量", () => {
	const total = emptyUsage();
	addUsage(total, { input: 1, output: 2, cacheRead: 3, cost: { total: 0.5 } });
	addUsage(total, { input: 1, output: 2, cacheRead: 3, cost: { total: 0.5 } });
	assert.deepEqual(total, { input: 2, output: 4, cacheRead: 6, cost: 1 });
});
