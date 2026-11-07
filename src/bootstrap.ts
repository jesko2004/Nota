import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { createAssistantSession, pickModel } from "./agent.ts";
import { type Assistant, createAssistant } from "./assistant.ts";
import { loadConfigOrExit } from "./config.ts";
import { ensureDataRepo } from "./init-data.ts";
import { createMemoryExtractor } from "./memory/extraction.ts";
import { createMemoryRepository } from "./memory/repository.ts";
import { createOneShotCompletion } from "./one-shot.ts";
import { DATA_DIR, EXTRACT_PROMPT_PATH, LOGS_DIR, MEMORIES_DIR, PROFILE_PATH, SESSIONS_DIR, SYSTEM_PROMPT_PATH } from "./paths.ts";
import { BUILTIN_PLUGINS } from "./plugins/builtin.ts";
import { createPluginRegistry, type PluginRegistry } from "./plugins/registry.ts";
import { readOwnerName } from "./profile.ts";
import { statusReport } from "./status.ts";
import { addUsage, emptyUsage, recordUsage } from "./usage.ts";

const EXTRACT_TIMEOUT_MS = 90_000;

/** 按 .env 和环境变量装好助理，各渠道的启动入口共用。配置不对时给出提示并退出。 */
export async function startAssistant(): Promise<{ assistant: Assistant; modelName: string; registry: PluginRegistry }> {
	const config = loadConfigOrExit();
	const startedAt = Date.now();

	await ensureDataRepo(DATA_DIR);

	const modelRuntime = await ModelRuntime.create();
	const model = await pickModel(modelRuntime, config.model);
	if (!model) {
		console.error(`找不到可用的模型 ${config.model}。请在 app 文件夹的 .env 里写一行 DEEPSEEK_API_KEY=你的key。`);
		process.exit(1);
	}

	const cwd = process.cwd();
	const memories = createMemoryRepository(MEMORIES_DIR);
	const modelName = `${model.provider}/${model.id}`;
	const alerts: string[] = [];
	const registry = createPluginRegistry(BUILTIN_PLUGINS, {
		config,
		memories,
		dataDir: DATA_DIR,
		logsDir: LOGS_DIR,
		alert: (text) => alerts.push(text),
	});

	const assistant = await createAssistant({
		memories,
		memoriesDir: MEMORIES_DIR,
		logsDir: LOGS_DIR,
		dailyCutHour: config.dailyCutHour,
		profilePath: PROFILE_PATH,
		dailyBudgetUsd: config.dailyBudgetUsd,
		takeAlerts: () => alerts.splice(0),
		statusReport: () =>
			statusReport({
				version: config.version,
				modelName,
				logsDir: LOGS_DIR,
				dataDir: DATA_DIR,
				startedAt,
				budget: config.dailyBudgetUsd,
				activeMemories: async () => (await memories.read()).filter((memory) => memory.status === "active").length,
				serviceLines: () => registry.statusLines(),
			}),
		extractMemories: createMemoryExtractor({
			memoriesDir: MEMORIES_DIR,
			promptPath: EXTRACT_PROMPT_PATH,
			logsDir: LOGS_DIR,
			ownerName: () => readOwnerName(PROFILE_PATH),
			externalTools: registry.tools.filter((tool) => tool.external).map((tool) => tool.definition.name),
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
				tools: registry.tools,
				sessionManager: SessionManager.create(cwd, SESSIONS_DIR),
				...hooks,
			}),
	});

	return { assistant, modelName, registry };
}
