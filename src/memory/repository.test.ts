import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { promisify } from "node:util";
import { createMemoryRepository } from "./repository.ts";
import type { NewMemory } from "./store.ts";

const run = promisify(execFile);
const coriander: NewMemory = { content: "不吃香菜", type: "preference", source: "会话 s_0120，2026-10-03" };

let repo: string;
let memoriesDir: string;

async function git(...args: string[]): Promise<string> {
	const { stdout } = await run("git", args, { cwd: repo });
	return stdout.trim();
}

const subjects = async () => (await git("log", "--format=%s")).split("\n").filter(Boolean);

beforeEach(async () => {
	repo = await mkdtemp(join(tmpdir(), "pa-repo-"));
	memoriesDir = join(repo, "memories");
	await mkdir(memoriesDir);
	await git("init", "-q");
	await git("config", "user.name", "测试");
	await git("config", "user.email", "test@example.com");
	await writeFile(join(repo, ".gitattributes"), "* -text\n");
	await git("add", ".gitattributes");
	await git("commit", "-q", "-m", "init");
});

afterEach(async () => {
	await rm(repo, { recursive: true, force: true });
});

test("新增一条记忆就是一个提交，信息符合约定", async () => {
	await createMemoryRepository(memoriesDir).add(coriander);
	assert.deepEqual(await subjects(), ["memory: 新增 m001 「不吃香菜」（来自会话 s_0120，2026-10-03）", "init"]);
	assert.equal(await git("status", "--porcelain"), "");
});

test("作废也是一个提交，写明取代关系和原因", async () => {
	const memories = createMemoryRepository(memoriesDir);
	const old = await memories.add({ ...coriander, content: "住在波士顿", type: "fact" });
	const current = await memories.add({ ...coriander, content: "住在上海", type: "fact" });
	await memories.invalidate(old.id, { reason: "搬家了", replacedBy: current.id });
	await memories.add({ ...coriander, content: "喜欢喝茶" });
	const other = await memories.add({ ...coriander, content: "喜欢爬山" });
	await memories.invalidate(other.id, { reason: "记错了" });

	const log = await subjects();
	assert.equal(log[3], "memory: 作废 m001 「住在波士顿」，由 m002 取代，原因：搬家了");
	assert.equal(log[0], "memory: 作废 m004 「喜欢爬山」，原因：记错了");
});

test("不会带上其他改动，包括已暂存的文件", async () => {
	await writeFile(join(repo, "profile.json"), "{}");
	await writeFile(join(repo, "session.jsonl"), "{}");
	await git("add", "session.jsonl");

	await createMemoryRepository(memoriesDir).add(coriander);

	assert.equal(await git("show", "--format=", "--name-only", "HEAD"), "memories/preference.md");
	assert.match(await git("status", "--porcelain"), /A {2}session\.jsonl/);
	assert.match(await git("status", "--porcelain"), /\?\? profile\.json/);
});

test("同时写入时每条记忆各有自己的提交", async () => {
	const memories = createMemoryRepository(memoriesDir);
	await Promise.all(Array.from({ length: 5 }, (_, i) => memories.add({ ...coriander, content: `第 ${i} 条` })));

	assert.equal((await subjects()).length, 6);
	const added = await git("log", "-5", "--format=", "--numstat", "--", "memories");
	for (const line of added.split("\n")) assert.match(line, /^(5|6)\s+0\s/);
});

test("单独撤销最新的提交，文件恢复原样", async () => {
	const memories = createMemoryRepository(memoriesDir);
	await memories.add(coriander);
	const before = await readFile(join(memoriesDir, "preference.md"), "utf8");
	const second = await memories.add({ ...coriander, content: "喜欢喝茶" });
	await memories.invalidate(second.id, { reason: "记错了" });

	await git("revert", "--no-edit", "HEAD");
	assert.equal((await memories.read()).find((memory) => memory.id === second.id)?.status, "active");
	// 现在的历史（新到旧）：撤销作废、作废、新增“喜欢喝茶”、新增“不吃香菜”。
	await git("revert", "--no-edit", "HEAD~2");
	assert.equal(await readFile(join(memoriesDir, "preference.md"), "utf8"), before);
});

test("不是 Git 仓库时，记忆照常写入，只给出提示", async (t) => {
	const warn = t.mock.method(console, "warn", () => undefined);
	const plain = await mkdtemp(join(tmpdir(), "pa-plain-"));
	try {
		const memories = createMemoryRepository(plain);
		const memory = await memories.add(coriander);
		assert.equal(memory.id, "m001");
		assert.equal((await memories.read()).length, 1);
		assert.equal(warn.mock.callCount(), 1);
		assert.match(String(warn.mock.calls[0].arguments[0]), /Git 提交失败/);
	} finally {
		await rm(plain, { recursive: true, force: true });
	}
});
