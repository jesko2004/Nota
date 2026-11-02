import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { createAssistantSession, DEFAULT_MODEL, pickModel } from "./agent.ts";
import { type Assistant, createAssistant } from "./assistant.ts";
import { createMemoryExtractor } from "./memory/extraction.ts";
import { createMemoryRepository } from "./memory/repository.ts";
import { createOneShotCompletion } from "./one-shot.ts";
import { EXTRACT_PROMPT_PATH, LOGS_DIR, MEMORIES_DIR, PROFILE_PATH, SESSIONS_DIR, SYSTEM_PROMPT_PATH } from "./paths.ts";
import { readOwnerName } from "./profile.ts";

const DAILY_CUT_HOUR = Number(process.env.PA_DAILY_CUT_HOUR ?? 4);
const EXTRACT_TIMEOUT_MS = 90_000;
const MODEL_SPEC = process.env.PA_MODEL ?? DEFAULT_MODEL;

/** 按 .env 和环境变量装好助理，各渠道的启动入口共用。配置不对时给出提示并退出。 */
export async function startAssistant(): Promise<{ assistant: Assistant; modelName: string }> {
	try {
		process.loadEnvFile(".env");
	} catch {
		console.error("没有找到 .env 文件。请在 app 文件夹里新建 .env，写一行 DEEPSEEK_API_KEY=你的key。");
		process.exit(1);
	}

	const modelRuntime = await ModelRuntime.create();
	const model = await pickModel(modelRuntime, MODEL_SPEC);
	if (!model) {
		console.error(`找不到可用的模型 ${MODEL_SPEC}。请检查 .env 里的 API key。`);
		process.exit(1);
	}

	const cwd = process.cwd();
	const memories = createMemoryRepository(MEMORIES_DIR);

	const assistant = await createAssistant({
		memories,
		memoriesDir: MEMORIES_DIR,
		logsDir: LOGS_DIR,
		dailyCutHour: DAILY_CUT_HOUR,
		extractMemories: createMemoryExtractor({
			memoriesDir: MEMORIES_DIR,
			promptPath: EXTRACT_PROMPT_PATH,
			logsDir: LOGS_DIR,
			ownerName: () => readOwnerName(PROFILE_PATH),
			complete: createOneShotCompletion({
				model,
				modelRuntime,
				cwd,
				systemPrompt: "你负责整理记忆，只按要求输出 JSON。",
				timeoutMs: EXTRACT_TIMEOUT_MS,
			}),
		}),
		createSession: (hooks) =>
			createAssistantSession({
				model,
				modelRuntime,
				cwd,
				profilePath: PROFILE_PATH,
				promptPath: SYSTEM_PROMPT_PATH,
				logsDir: LOGS_DIR,
				memories,
				sessionManager: SessionManager.create(cwd, SESSIONS_DIR),
				...hooks,
			}),
	});

	return { assistant, modelName: `${model.provider}/${model.id}` };
}
