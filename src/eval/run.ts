import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { type AssistantModel, createAssistantSession, DEFAULT_MODEL, pickModel } from "../agent.ts";
import { createMemoryRepository } from "../memory/repository.ts";
import { SYSTEM_PROMPT_PATH } from "../paths.ts";
import { createMemoryTools } from "../tools/memory.ts";
import { type EvalTask, findFailures } from "./checks.ts";

// 用虚构的用户和记忆测试：不碰真实数据，题目和结果也可以放心公开。
const EVAL_DIR = resolve(import.meta.dirname, "../../eval");
const TASK_TIMEOUT_MS = 120_000;
const run = promisify(execFile);

interface TaskResult {
	id: string;
	note: string;
	prompt: string;
	answer: string;
	tools: string[];
	passed: boolean;
	failures: string[];
	durationMs: number;
	costUsd: number;
}

process.loadEnvFile(".env");
const spec = process.argv.find((arg) => arg.startsWith("--model="))?.slice("--model=".length) ?? DEFAULT_MODEL;
const modelRuntime = await ModelRuntime.create();
const model = await pickModel(modelRuntime, spec);
if (!model) {
	console.error(`找不到可用的模型 ${spec}。请检查 .env 里的 API key。`);
	process.exit(1);
}

const tasks: EvalTask[] = JSON.parse(await readFile(join(EVAL_DIR, "tasks.json"), "utf8"));
const results: TaskResult[] = [];
for (const task of tasks) {
	process.stdout.write(`${task.id} ${task.note}……`);
	const result = await runTask(task, model);
	results.push(result);
	console.log(result.passed ? "通过" : "没通过");
}

const passed = results.filter((result) => result.passed).length;
const cost = results.reduce((sum, result) => sum + result.costUsd, 0);
const seconds = results.reduce((sum, result) => sum + result.durationMs, 0) / 1000;

console.log(`\n===== ${spec}：通过 ${passed} / ${results.length}，共 ${seconds.toFixed(0)} 秒，$${cost.toFixed(4)} =====`);
for (const result of results) {
	console.log(`\n【${result.id}】${result.prompt}`);
	console.log(`工具：${result.tools.join("、") || "（无）"}，${(result.durationMs / 1000).toFixed(1)} 秒`);
	console.log(result.answer);
	for (const failure of result.failures) console.log(`  ✗ ${failure}`);
}

const resultsDir = join(EVAL_DIR, "results");
await mkdir(resultsDir, { recursive: true });
const stamp = new Date().toISOString().replaceAll(":", "-").slice(0, 19);
const file = join(resultsDir, `${stamp}_${spec.replace("/", "_")}.json`);
await writeFile(file, `${JSON.stringify({ model: spec, passed, total: results.length, cost, results }, null, 2)}\n`);
console.log(`\n结果存在 ${file}`);

// 每道题一份干净的数据，题目之间互不影响。
async function runTask(task: EvalTask, taskModel: AssistantModel): Promise<TaskResult> {
	const dir = await mkdtemp(join(tmpdir(), "pa-eval-"));
	try {
		await cp(join(EVAL_DIR, "fixtures"), dir, { recursive: true });
		await run("git", ["init", "-q"], { cwd: dir });
		await run("git", ["config", "user.name", "eval"], { cwd: dir });
		await run("git", ["config", "user.email", "eval@example.com"], { cwd: dir });

		const memories = createMemoryRepository(join(dir, "memories"));
		const session = await createAssistantSession({
			model: taskModel,
			modelRuntime,
			cwd: dir,
			profilePath: join(dir, "profile.json"),
			promptPath: SYSTEM_PROMPT_PATH,
			logsDir: join(dir, "logs"),
			memories,
			tools: createMemoryTools(memories),
			sessionManager: SessionManager.inMemory(dir),
		});

		const tools: string[] = [];
		session.subscribe((event) => {
			if (event.type === "tool_execution_end") tools.push(event.toolName);
		});

		const started = performance.now();
		const timer = setTimeout(() => void session.abort(), TASK_TIMEOUT_MS);
		try {
			await session.prompt(task.prompt);
		} finally {
			clearTimeout(timer);
		}
		const durationMs = performance.now() - started;

		let answer = "";
		let costUsd = 0;
		for (const message of session.state.messages) {
			if (message.role !== "assistant") continue;
			costUsd += message.usage.cost.total;
			const text = message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
			if (text) answer = text;
			if (message.errorMessage) answer = `（模型出错：${message.errorMessage}）`;
		}
		session.dispose();

		const failures = findFailures(task, { answer, tools, memories: await memories.read() });
		return {
			id: task.id,
			note: task.note,
			prompt: task.prompt,
			answer,
			tools,
			passed: failures.length === 0,
			failures,
			durationMs,
			costUsd,
		};
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
