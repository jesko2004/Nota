import { createInterface } from "node:readline";
import {
	createAgentSession,
	DefaultResourceLoader,
	getAgentDir,
	ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { createConversation } from "./conversation.ts";
import { createAssistantPromptExtension } from "./extensions/assistant-prompt.ts";
import { createExtractBeforeCompactExtension } from "./extensions/extract-before-compact.ts";
import { createToolSecurityExtension } from "./extensions/tool-security.ts";
import { createMemoryExtractor, type ExtractionSummary } from "./memory/extraction.ts";
import { createMemoryRepository } from "./memory/repository.ts";
import { createOneShotCompletion } from "./one-shot.ts";
import { EXTRACT_PROMPT_PATH, LOGS_DIR, MEMORIES_DIR, PROFILE_PATH, SESSIONS_DIR, SYSTEM_PROMPT_PATH } from "./paths.ts";
import type { TieredTool } from "./security/tiers.ts";
import { createMemoryTools } from "./tools/memory.ts";

const DAILY_CUT_HOUR = Number(process.env.PA_DAILY_CUT_HOUR ?? 4);
const EXTRACT_TIMEOUT_MS = 90_000;

// 模型能用的全部工具，都要标明级别。没列在这里的，包括 Pi 内置的 bash 和文件工具，模型都拿不到。
const memories = createMemoryRepository(MEMORIES_DIR);
const TOOLS: TieredTool[] = createMemoryTools(memories);

try {
	process.loadEnvFile(".env");
} catch {
	console.error("没有找到 .env 文件。请在 app 文件夹里新建 .env，写一行 DEEPSEEK_API_KEY=你的key。");
	process.exit(1);
}

const modelRuntime = await ModelRuntime.create();
const available = await modelRuntime.getAvailable();
const model = available.find((m) => m.provider === "deepseek" && m.id.includes("flash"));
if (!model) {
	console.error("找不到可用的 DeepSeek Flash 模型。请检查 .env 里的 DEEPSEEK_API_KEY。");
	process.exit(1);
}

const cwd = process.cwd();

const extractMemories = createMemoryExtractor({
	memoriesDir: MEMORIES_DIR,
	promptPath: EXTRACT_PROMPT_PATH,
	logsDir: LOGS_DIR,
	complete: createOneShotCompletion({
		model,
		modelRuntime,
		cwd,
		systemPrompt: "你负责整理记忆，只按要求输出 JSON。",
		timeoutMs: EXTRACT_TIMEOUT_MS,
	}),
});

function describeExtraction({ added, updated, invalidated }: ExtractionSummary): string {
	const parts = [
		added > 0 ? `新增 ${added} 条` : "",
		updated > 0 ? `更新 ${updated} 条` : "",
		invalidated > 0 ? `作废 ${invalidated} 条` : "",
	].filter(Boolean);
	return parts.length > 0 ? `（记忆整理完了：${parts.join("，")}）` : "（整理完了，没有需要记的）";
}

async function createSession() {
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir: getAgentDir(),
		// AGENTS.md 是写给编程助手的项目规则，不属于私人助理。
		noContextFiles: true,
		extensionFactories: [
			createAssistantPromptExtension({ profilePath: PROFILE_PATH, promptPath: SYSTEM_PROMPT_PATH, memories }),
			createToolSecurityExtension({ tools: TOOLS, logsDir: LOGS_DIR }),
			createExtractBeforeCompactExtension(extractMemories),
		],
	});
	await resourceLoader.reload();

	const { session } = await createAgentSession({
		cwd,
		model,
		modelRuntime,
		resourceLoader,
		tools: TOOLS.map((tool) => tool.definition.name),
		sessionManager: SessionManager.create(cwd, SESSIONS_DIR),
	});

	session.subscribe((event) => {
		if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
			process.stdout.write(event.assistantMessageEvent.delta);
		}
		if (event.type === "message_end" && event.message.role === "assistant" && event.message.stopReason === "error") {
			console.error(`\n模型调用失败：${event.message.errorMessage ?? "未知错误"}。请检查网络和账户余额。`);
		}
	});
	return session;
}

// 提示符开头不能带换行：多行提示符重绘时光标会上移一行，把刚打印的通知擦掉。
const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "你：" });
// 模型回答期间输入流可能已关闭（Ctrl+D、管道结束），这时再 prompt 会抛错。
let inputClosed = false;
rl.once("close", () => {
	inputClosed = true;
});

function showPrompt() {
	if (inputClosed) return;
	console.log();
	// true 保留主人正在输入的内容，自动切分的通知可能在打字时出现。
	rl.prompt(true);
}

// 自动切分的定时器不会拦住退出，但 Ctrl+C 要走到下面的收尾，这段对话才会正常结束。
rl.on("SIGINT", () => rl.close());

const conversation = await createConversation({
	createSession,
	logsDir: LOGS_DIR,
	dailyCutHour: DAILY_CUT_HOUR,
	async onSessionEnd(messages, _reason, sessionId) {
		console.log("\n（正在整理这段对话的记忆……）");
		const summary = await extractMemories(messages, sessionId);
		if (summary) console.log(describeExtraction(summary));
		return summary;
	},
	onAutoCut() {
		console.log("\n（到了每日切分时间，已开始新对话）");
		showPrompt();
	},
});

console.log(`已连接 ${model.provider}/${model.id}。输入 /new 开始新对话，输入 exit 退出。`);
showPrompt();

for await (const line of rl) {
	const text = line.trim();
	if (text === "exit") break;
	if (text === "/new") {
		console.log((await conversation.cut("manual")) ? "已开始新对话。" : "现在就是新对话。");
	} else if (text) {
		try {
			process.stdout.write("助理：");
			await conversation.send(text);
			process.stdout.write("\n");
		} catch (error) {
			console.error(`\n出错了：${error instanceof Error ? error.message : String(error)}`);
		}
	}
	showPrompt();
}

rl.close();
await conversation.close();
