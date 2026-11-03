import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { createAssistantSession, DEFAULT_MODEL, pickModel } from "./agent.ts";
import { type Assistant, createAssistant } from "./assistant.ts";
import { backupData, startDailyJob, startHeartbeat } from "./background.ts";
import { ensureDataRepo } from "./init-data.ts";
import { createMemoryExtractor } from "./memory/extraction.ts";
import { createMemoryRepository } from "./memory/repository.ts";
import { createOneShotCompletion } from "./one-shot.ts";
import { DATA_DIR, EXTRACT_PROMPT_PATH, LOGS_DIR, MEMORIES_DIR, PROFILE_PATH, SESSIONS_DIR, SYSTEM_PROMPT_PATH } from "./paths.ts";
import { readOwnerName } from "./profile.ts";
import { addUsage, emptyUsage, recordUsage } from "./usage.ts";

const DAILY_CUT_HOUR = Number(process.env.PA_DAILY_CUT_HOUR ?? 4);
// 平时一天远远花不到，这是防止程序出错时一直调用模型的保险。
const DEFAULT_DAILY_BUDGET_USD = 1;
const EXTRACT_TIMEOUT_MS = 90_000;
const MODEL_SPEC = process.env.PA_MODEL ?? DEFAULT_MODEL;

/** 按 .env 和环境变量装好助理，各渠道的启动入口共用。配置不对时给出提示并退出。 */
export async function startAssistant(): Promise<{ assistant: Assistant; modelName: string }> {
	// 在服务器上配置可能直接来自环境变量，所以 .env 可以没有；真缺 key 时下面会提示。
	try {
		process.loadEnvFile(".env");
	} catch {}

	await ensureDataRepo(DATA_DIR);

	const modelRuntime = await ModelRuntime.create();
	const model = await pickModel(modelRuntime, MODEL_SPEC);
	if (!model) {
		console.error(`找不到可用的模型 ${MODEL_SPEC}。请在 app 文件夹的 .env 里写一行 DEEPSEEK_API_KEY=你的key。`);
		process.exit(1);
	}

	const cwd = process.cwd();
	const memories = createMemoryRepository(MEMORIES_DIR);

	const assistant = await createAssistant({
		memories,
		memoriesDir: MEMORIES_DIR,
		logsDir: LOGS_DIR,
		dailyCutHour: DAILY_CUT_HOUR,
		dailyBudgetUsd: Number(process.env.PA_DAILY_BUDGET_USD || DEFAULT_DAILY_BUDGET_USD),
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
				onUsage: (usage, details) => {
					const tokens = emptyUsage();
					addUsage(tokens, usage);
					return recordUsage(LOGS_DIR, { kind: "extract", ...tokens, ...details });
				},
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

	const backupHour = Number(process.env.PA_BACKUP_HOUR || 3);
	const remote = process.env.PA_BACKUP_REMOTE || undefined;
	startDailyJob(backupHour, () => assistant.exclusive(() => backupData({ dataDir: DATA_DIR, remote })));
	if (process.env.PA_HEARTBEAT_URL) startHeartbeat(process.env.PA_HEARTBEAT_URL);

	return { assistant, modelName: `${model.provider}/${model.id}` };
}
