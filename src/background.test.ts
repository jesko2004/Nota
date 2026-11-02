import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { promisify } from "node:util";
import { backupData, startDailyJob, startHeartbeat } from "./background.ts";
import { ensureDataRepo } from "./init-data.ts";

const run = promisify(execFile);

let root: string;
let data: string;
let remote: string;

const git = async (cwd: string, ...args: string[]) => (await run("git", args, { cwd })).stdout.trim();

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "pa-backup-"));
	data = join(root, "data");
	remote = join(root, "remote.git");
	await mkdir(data);
	await mkdir(remote);
	await ensureDataRepo(data);
	await git(remote, "init", "-q", "--bare", "-b", "main");
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

test("备份提交日志和会话，并推到远程", async () => {
	await writeFile(join(data, "logs", "audit.jsonl"), "{}\n");
	await backupData({ dataDir: data, remote });
	assert.match(await git(data, "log", "-1", "--format=%s"), /^backup: 日志和会话 \d{4}-\d{2}-\d{2}$/);
	assert.equal(await git(remote, "rev-parse", "main"), await git(data, "rev-parse", "HEAD"));
	assert.equal(await git(data, "status", "--porcelain"), "");
});

test("没设远程时只在本地提交", async () => {
	await writeFile(join(data, "logs", "audit.jsonl"), "{}\n");
	await backupData({ dataDir: data });
	assert.match(await git(data, "log", "-1", "--format=%s"), /^backup:/);
});

test("没有新内容不多提交；上次没推上去的这次补上", async () => {
	await backupData({ dataDir: data });
	const before = await git(data, "rev-list", "--count", "HEAD");
	await backupData({ dataDir: data, remote });
	assert.equal(await git(data, "rev-list", "--count", "HEAD"), before);
	assert.equal(await git(remote, "rev-parse", "main"), await git(data, "rev-parse", "HEAD"));
});

test("不把忽略的文件提交进去", async () => {
	await writeFile(join(data, "memory.db"), "x");
	await backupData({ dataDir: data });
	assert.equal(await git(data, "ls-files", "memory.db"), "");
});

test("远程连不上时报错，本地的提交还在", async () => {
	await writeFile(join(data, "logs", "audit.jsonl"), "{}\n");
	await assert.rejects(backupData({ dataDir: data, remote: join(root, "没有这个仓库") }));
	assert.match(await git(data, "log", "-1", "--format=%s"), /^backup:/);
});

test("每天到点执行一次，错过了醒来补上，失败不影响第二天", async (t) => {
	const warn = t.mock.method(console, "warn", () => undefined);
	let time = new Date(2026, 10, 2, 12, 0);
	let runs = 0;
	let fail = false;
	const check = startDailyJob(
		3,
		async () => {
			runs++;
			if (fail) throw new Error("推送失败");
		},
		() => time,
	);

	await check();
	assert.equal(runs, 0);
	time = new Date(2026, 10, 3, 2, 59);
	await check();
	assert.equal(runs, 0);
	time = new Date(2026, 10, 3, 3, 0);
	await check();
	await check();
	assert.equal(runs, 1);

	fail = true;
	time = new Date(2026, 10, 5, 9, 0);
	await check();
	assert.equal(runs, 2);
	assert.equal(warn.mock.callCount(), 1);

	fail = false;
	time = new Date(2026, 10, 6, 9, 0);
	await check();
	assert.equal(runs, 3);
});

test("备份失败时，日志里不出现地址里的令牌", async (t) => {
	const warn = t.mock.method(console, "warn", () => undefined);
	let time = new Date(2026, 10, 2, 12, 0);
	const check = startDailyJob(
		3,
		() => backupData({ dataDir: data, remote: "https://andy:secret-token@127.0.0.1:9/没有这个仓库.git" }),
		() => time,
	);
	time = new Date(2026, 10, 3, 9, 0);
	await check();
	const message = String(warn.mock.calls[0].arguments[0]);
	assert.match(message, /\[备份\] 失败/);
	assert.doesNotMatch(message, /secret-token/);
});

test("心跳：定时报平安；失败只提示一次，不打印地址", async (t) => {
	const warn = t.mock.method(console, "warn", () => undefined);
	const log = t.mock.method(console, "log", () => undefined);
	let status = 200;
	let hits = 0;
	const server = createServer((_req, res) => {
		hits++;
		res.writeHead(status);
		res.end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	const address = server.address();
	assert.ok(address && typeof address === "object");
	const url = `http://127.0.0.1:${address.port}/secret-key`;

	const beat = startHeartbeat(url, 3_600_000);
	await beat();
	assert.ok(hits >= 1);
	assert.equal(warn.mock.callCount(), 0);

	status = 500;
	await beat();
	await beat();
	assert.equal(warn.mock.callCount(), 1);
	assert.doesNotMatch(String(warn.mock.calls[0].arguments[0]), /secret-key/);

	status = 200;
	await beat();
	assert.match(String(log.mock.calls[0].arguments[0]), /恢复/);
});
