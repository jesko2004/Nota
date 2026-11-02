import { createInterface } from "node:readline";
import {
	createAgentSession,
	DefaultResourceLoader,
	getAgentDir,
	ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { createAssistantPromptExtension } from "./extensions/assistant-prompt.ts";
import { createToolSecurityExtension } from "./extensions/tool-security.ts";
import { createMemoryRepository } from "./memory/repository.ts";
import { LOGS_DIR, MEMORIES_DIR, PROFILE_PATH, SESSIONS_DIR, SYSTEM_PROMPT_PATH } from "./paths.ts";
import type { TieredTool } from "./security/tiers.ts";
import { createMemoryTools } from "./tools/memory.ts";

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
const resourceLoader = new DefaultResourceLoader({
	cwd,
	agentDir: getAgentDir(),
	// AGENTS.md 是写给编程助手的项目规则，不属于私人助理。
	noContextFiles: true,
	extensionFactories: [
		createAssistantPromptExtension({ profilePath: PROFILE_PATH, promptPath: SYSTEM_PROMPT_PATH, memories }),
		createToolSecurityExtension({ tools: TOOLS, logsDir: LOGS_DIR }),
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

console.log(`已连接 ${model.provider}/${model.id}，输入 exit 退出。`);
const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "\n你：" });
// 模型回答期间输入流可能已关闭（Ctrl+D、管道结束），这时再 prompt 会抛错。
let inputClosed = false;
rl.once("close", () => {
	inputClosed = true;
});
rl.prompt();

for await (const line of rl) {
	const text = line.trim();
	if (text === "exit") break;
	if (text) {
		try {
			process.stdout.write("助理：");
			await session.prompt(text);
			process.stdout.write("\n");
		} catch (error) {
			console.error(`\n出错了：${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (!inputClosed) rl.prompt();
}

rl.close();
session.dispose();
