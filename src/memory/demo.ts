import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createMemoryRepository } from "./repository.ts";

const run = promisify(execFile);

// 在临时的 Git 仓库里演示，不碰真实的 data 仓库。
const repo = await mkdtemp(join(tmpdir(), "pa-memory-demo-"));
const dir = join(repo, "memories");
const source = `演示，${new Date().toLocaleDateString("sv")}`;

try {
	await mkdir(dir);
	await run("git", ["init", "-q"], { cwd: repo });
	const memories = createMemoryRepository(dir);

	const boston = await memories.add({ content: "住在波士顿", type: "fact", source });
	await memories.add({ content: "不吃香菜", type: "preference", source, importance: 4 });
	const shanghai = await memories.add({ content: "住在上海", type: "fact", source });
	await memories.invalidate(boston.id, { reason: "搬家了", replacedBy: shanghai.id });

	for (const file of await readdir(dir)) {
		console.log(`===== ${file} =====\n${await readFile(join(dir, file), "utf8")}`);
	}

	console.log("===== 现在生效的记忆 =====");
	for (const memory of await memories.read()) {
		if (memory.status === "active") console.log(`[${memory.id}] ${memory.content}（${memory.type}）`);
	}

	const { stdout } = await run("git", ["log", "--format=%s"], { cwd: repo });
	console.log(`\n===== Git 历史（最新的在最上面）=====\n${stdout}`);
} finally {
	await rm(repo, { recursive: true, force: true });
}
