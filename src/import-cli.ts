import { join, resolve } from "node:path";

// 先于 paths.ts 加载 app 目录下的 .env，确保 PA_DATA_DIR 与 MCP / Web 保持一致。
const appDir = resolve(import.meta.dirname, "..");
try {
	process.loadEnvFile(join(appDir, ".env"));
} catch {}

const { ensureDataRepo } = await import("./init-data.ts");
const { scanAgentMemories } = await import("./memory/import.ts");
const { createMemoryRepository } = await import("./memory/repository.ts");
const { DATA_DIR, MEMORIES_DIR } = await import("./paths.ts");

// 命令行只读扫描与导入其他 Agent 的旧记忆：
// npm run import           仅预览扫描结果，不写入任何数据
// npm run import -- --apply 仅写入“推荐导入”的个人偏好/通用习惯，跳过单项目规则与重复项
const apply = process.argv.includes("--apply");

await ensureDataRepo(DATA_DIR);
const memories = createMemoryRepository(MEMORIES_DIR);
const existing = await memories.read();
const scan = await scanAgentMemories(existing);

if (scan.candidates.length === 0) {
	console.log("没有在本机常见 Agent 路径（Claude Code / Codex / Cursor / Antigravity）找到可导入的旧记忆文件。");
	process.exit(0);
}

console.log(`扫描到 ${scan.sources.length} 个来源文件，共解析 ${scan.candidates.length} 条候选记忆（原文件只读，不会改动）：\n`);
for (const src of scan.sources) {
	console.log(`- [${src.sourceLabel}] ${src.filePath}（${src.candidateCount} 条）`);
}

const recommended = scan.candidates.filter((item) => item.recommended && !item.alreadyExists);
const skippedProject = scan.candidates.filter((item) => !item.recommended && !item.alreadyExists);
const duplicates = scan.candidates.filter((item) => item.alreadyExists);

console.log(`\n推荐导入（个人偏好/通用习惯）：${recommended.length} 条`);
for (const item of recommended) console.log(`  [+] (${item.sourceLabel}/${item.type}) ${item.content}`);

if (skippedProject.length > 0) {
	console.log(`\n默认跳过（可能偏单项目规则，防污染全局）：${skippedProject.length} 条`);
	for (const item of skippedProject.slice(0, 10)) console.log(`  [ ] (${item.sourceLabel}) ${item.content}`);
	if (skippedProject.length > 10) console.log(`  ... 其余 ${skippedProject.length - 10} 条可在网页工作台手动勾选`);
}

if (duplicates.length > 0) {
	console.log(`\n已在记忆库中：${duplicates.length} 条`);
}

if (!apply) {
	console.log("\n当前为只读预览。运行以下命令可将“推荐导入”条目写入 Nota（或到网页“接入 AI → 导入旧记忆”逐条勾选）：");
	console.log("  npm run import -- --apply");
	process.exit(0);
}

if (recommended.length === 0) {
	console.log("\n没有需要新写入的推荐记忆。");
	process.exit(0);
}

const today = new Date().toLocaleDateString("sv");
const labels = [...new Set(recommended.map((item) => item.sourceLabel))].slice(0, 3).join(" / ");
const toWrite = recommended.map((item) => ({
	content: item.content,
	type: item.type,
	source: `从 ${item.sourceLabel} 导入，${today}`,
	origin: { kind: "said" as const },
}));
const subject =
	toWrite.length === 1
		? `memory: 导入「${toWrite[0].content}」（来自${labels}）`
		: `memory: 导入 ${toWrite.length} 条记忆（来自${labels}）`;
if (memories.addBatch) {
	await memories.addBatch(toWrite, subject);
} else {
	for (const entry of toWrite) await memories.add(entry);
}
console.log(`\n已一次原子提交导入 ${toWrite.length} 条记忆到 Nota 本地 Git 仓库（可一键撤销），原 Agent 文件未被修改。`);
