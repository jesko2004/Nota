import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addMemory, invalidateMemory, readMemories } from "./store.ts";

// 在临时文件夹里演示，不碰真实的 data/memories。
const dir = await mkdtemp(join(tmpdir(), "pa-memory-demo-"));
const source = `演示，${new Date().toLocaleDateString("sv")}`;

try {
	const boston = await addMemory(dir, { content: "住在波士顿", type: "事实", source });
	await addMemory(dir, { content: "不吃香菜", type: "偏好", source, importance: 4 });
	const shanghai = await addMemory(dir, { content: "住在上海", type: "事实", source });
	await invalidateMemory(dir, boston.id, { reason: "搬家了", replacedBy: shanghai.id });

	for (const file of await readdir(dir)) {
		console.log(`===== ${file} =====\n${await readFile(join(dir, file), "utf8")}`);
	}

	console.log("===== 现在生效的记忆 =====");
	for (const memory of await readMemories(dir)) {
		if (memory.status === "生效") console.log(`[${memory.id}] ${memory.content}（${memory.type}）`);
	}
} finally {
	await rm(dir, { recursive: true, force: true });
}
