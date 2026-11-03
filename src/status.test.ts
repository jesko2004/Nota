import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { backupAlert, type HeartbeatState, readLastBackup, recordBackup, type StatusInput, shortReason, statusReport } from "./status.ts";
import { recordUsage } from "./usage.ts";

let logs: string;
const at = (date: number, hour = 12) => new Date(2026, 10, date, hour).getTime();

const input = (extra: Partial<StatusInput> = {}): StatusInput => ({
	version: "abc123",
	modelName: "deepseek/deepseek-flash",
	logsDir: logs,
	dataDir: logs,
	startedAt: at(1, 9),
	backupHour: 3,
	backupRemoteSet: true,
	budget: 1,
	activeMemories: async () => 6,
	heartbeat: (): HeartbeatState => "off",
	now: at(3, 12),
	...extra,
});

beforeEach(async () => {
	logs = await mkdtemp(join(tmpdir(), "pa-status-"));
});

afterEach(async () => {
	await rm(logs, { recursive: true, force: true });
});

test("读最后一次备份结果，坏行跳过，没记录时为空", async () => {
	assert.equal(await readLastBackup(logs), undefined);
	await recordBackup(logs, { ok: true, pushed: true }, at(2));
	await appendFile(join(logs, "backups.jsonl"), "坏行{\n");
	const last = await readLastBackup(logs);
	assert.equal(last?.ok, true);
	assert.equal(last?.time, new Date(at(2)).toISOString());
});

test("备份失败或太久没备份要提醒；正常和还没备份过不打扰", () => {
	const time = new Date(at(3, 3)).toISOString();
	assert.equal(backupAlert(undefined), undefined);
	assert.equal(backupAlert({ time, ok: true, pushed: true }, at(3, 12)), undefined);
	assert.match(backupAlert({ time, ok: false, pushed: false, error: "连不上" }, at(3, 12)) ?? "", /上次备份失败：连不上/);
	assert.match(backupAlert({ time, ok: true, pushed: true }, at(6, 12)) ?? "", /超过 2 天/);
});

test("报错只留真正的原因，不带地址里的令牌", () => {
	const message =
		"Command failed: git push -q https://me:secret-token@github.com/a.git HEAD:main\nremote: x\nfatal: unable to access 'https://me:secret-token@github.com/a.git/'\n";
	const reason = shortReason(message);
	assert.match(reason, /^fatal: unable to access/);
	assert.doesNotMatch(reason, /secret-token/);
});

test("/status：版本、运行时间、记忆、备份、心跳、花费和磁盘都有", async () => {
	await recordBackup(logs, { ok: true, pushed: true }, at(3, 3));
	await recordUsage(logs, { kind: "chat", input: 1, output: 1, cacheRead: 0, cost: 0.5, durationMs: 1 }, at(3));
	const report = await statusReport(input());
	assert.match(report, /版本：abc123，已运行 2 天 3 小时/);
	assert.match(report, /模型：deepseek\/deepseek-flash/);
	assert.match(report, /记忆：生效 6 条/);
	assert.match(report, /备份：上次成功 2026-11-03 03:00:00，已推到远程/);
	assert.match(report, /心跳：没设置/);
	assert.match(report, /花费：今天约 \$0\.50，每日预算 \$1\.00/);
	assert.match(report, /磁盘：剩余 [\d.]+ GB/);
});

test("/status 如实说出备份和心跳的问题", async () => {
	assert.match(await statusReport(input({ backupRemoteSet: false })), /还没备份过，每天 3 点执行，没设备份地址/);
	await recordBackup(logs, { ok: false, pushed: false, error: "连不上" }, at(3, 3));
	const report = await statusReport(input({ heartbeat: () => "failing" }));
	assert.match(report, /备份：上次失败（2026-11-03 03:00:00）：连不上/);
	assert.match(report, /心跳：发送失败/);
});
