import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { promisify } from "node:util";
import { ensureDataRepo } from "./init-data.ts";
import { createMemoryRepository } from "./memory/repository.ts";

const run = promisify(execFile);

let dir: string;

const git = async (...args: string[]) => (await run("git", args, { cwd: dir })).stdout.trim();

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "pa-init-"));
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

test("空文件夹：放好默认文件，建成仓库，工作区干净", async () => {
	await ensureDataRepo(dir);
	assert.match(await readFile(join(dir, "prompts", "system.md"), "utf8"), /\{\{owner_name\}\}/);
	assert.match(await readFile(join(dir, "prompts", "extract.md"), "utf8"), /\{\{transcript\}\}/);
	assert.ok(JSON.parse(await readFile(join(dir, "profile.json"), "utf8")).basic);
	assert.equal(await git("log", "--format=%s"), "init: 建立数据仓库");
	assert.equal(await git("branch", "--show-current"), "main");
	assert.equal(await git("status", "--porcelain"), "");
});

test("服务器上没配过 Git 身份：新建和克隆来的仓库都能提交", async (t) => {
	// 模拟全新服务器：没有全局 Git 配置。
	const empty = join(dir, "empty-gitconfig");
	await writeFile(empty, "");
	const saved = process.env.GIT_CONFIG_GLOBAL;
	process.env.GIT_CONFIG_GLOBAL = empty;
	t.after(() => {
		if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL;
		else process.env.GIT_CONFIG_GLOBAL = saved;
	});

	const fresh = join(dir, "fresh");
	await ensureDataRepo(fresh);
	await createMemoryRepository(join(fresh, "memories")).add({ content: "喜欢喝茶", type: "preference", source: "s" });

	const cloned = join(dir, "cloned");
	await run("git", ["clone", "-q", fresh, cloned]);
	await ensureDataRepo(cloned);
	await createMemoryRepository(join(cloned, "memories")).add({ content: "住在上海", type: "fact", source: "s" });

	assert.match((await run("git", ["log", "-1", "--format=%an %s"], { cwd: cloned })).stdout, /^assistant memory: 新增 m002/);
});

test("默认文件里没有个人信息", async () => {
	await ensureDataRepo(dir);
	const profile = JSON.parse(await readFile(join(dir, "profile.json"), "utf8"));
	assert.equal(profile.basic.name, "用户");
	assert.equal(profile.basic.city, "");
	for (const file of ["profile.json", "prompts/system.md", "prompts/extract.md"]) {
		assert.doesNotMatch(await readFile(join(dir, file), "utf8"), /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/, file);
	}
});

test("建好就能记记忆并提交", async () => {
	await ensureDataRepo(dir);
	await createMemoryRepository(join(dir, "memories")).add({ content: "喜欢喝茶", type: "preference", source: "s" });
	assert.match(await git("log", "-1", "--format=%s"), /^memory: 新增 m001/);
});

test("已有的数据一点不动，也不多提交", async () => {
	await ensureDataRepo(dir);
	await writeFile(join(dir, "profile.json"), '{"basic":{"name":"小明"}}');
	await writeFile(join(dir, "prompts", "system.md"), "我改过的提示词");
	const before = await git("rev-list", "--count", "HEAD");

	await ensureDataRepo(dir);

	assert.equal(await readFile(join(dir, "profile.json"), "utf8"), '{"basic":{"name":"小明"}}');
	assert.equal(await readFile(join(dir, "prompts", "system.md"), "utf8"), "我改过的提示词");
	assert.equal(await git("rev-list", "--count", "HEAD"), before);
});

test("老仓库补上 settings.json 的忽略项并提交，里面的 key 不会进 Git", async () => {
	await ensureDataRepo(dir);
	// 模拟加这一项之前建的仓库。
	await writeFile(join(dir, ".gitignore"), "memory.db\n");
	await git("commit", "-qam", "老的忽略列表");

	await ensureDataRepo(dir);
	assert.equal(await readFile(join(dir, ".gitignore"), "utf8"), "memory.db\nsettings.json\n");
	assert.equal(await git("log", "-1", "--format=%s"), "init: 补上不进 Git 的文件");
	await writeFile(join(dir, "settings.json"), '{"model":"a/b","apiKey":"sk-secret"}');
	assert.equal(await git("status", "--porcelain"), "");
});

test("已经是 Git 仓库但缺文件：补上文件，不重建仓库", async () => {
	await git("init", "-q");
	await ensureDataRepo(dir);
	assert.match(await readFile(join(dir, "prompts", "system.md"), "utf8"), /owner_name/);
	await assert.rejects(git("log"));
});
