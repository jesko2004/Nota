import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { type AssistantModel, createAssistantSession, pickModel } from "./agent.ts";
import { type Assistant, createAssistant } from "./assistant.ts";
import { type AppConfig, loadConfigOrExit } from "./config.ts";
import { ensureDataRepo } from "./init-data.ts";
import { createMemoryExtractor } from "./memory/extraction.ts";
import { createMemoryRepository } from "./memory/repository.ts";
import { DEFAULT_MODEL, modelNote, providerOf } from "./models.ts";
import { createOneShotCompletion } from "./one-shot.ts";
import { DATA_DIR, EXTRACT_PROMPT_PATH, LOGS_DIR, MEMORIES_DIR, PROFILE_PATH, SESSIONS_DIR, SYSTEM_PROMPT_PATH } from "./paths.ts";
import { BUILTIN_PLUGINS } from "./plugins/builtin.ts";
import { createPluginRegistry, type PluginRegistry } from "./plugins/registry.ts";
import { readOwnerName } from "./profile.ts";
import { readSettings, type Settings } from "./settings.ts";
import { statusReport } from "./status.ts";
import { addUsage, emptyUsage, recordUsage } from "./usage.ts";

const EXTRACT_TIMEOUT_MS = 90_000;

export interface AppBase {
	config: AppConfig;
	modelRuntime: ModelRuntime;
	startedAt: number;
}

export interface ConnectedModel {
	spec: string;
	/** 找不到可用的模型时为空，这时要先让用户设置。 */
	model?: AssistantModel;
	settings?: Settings;
}

/** 读配置、准备数据文件夹。配置不对时给出提示并退出。 */
export async function prepareApp(): Promise<AppBase> {
	const config = loadConfigOrExit();
	await ensureDataRepo(DATA_DIR);
	return { config, modelRuntime: await ModelRuntime.create(), startedAt: Date.now() };
}

/**
 * 决定用哪个模型：PA_MODEL，其次是设置页选的，再没有就用默认的 DeepSeek。
 * key 先看环境变量，没有才用设置页保存的，这样服务器上 .env 里的 key 始终优先。
 */
export async function connectModel({ config, modelRuntime }: AppBase): Promise<ConnectedModel> {
	const settings = await readSettings(DATA_DIR);
	const spec = config.model ?? settings?.model ?? DEFAULT_MODEL;
	let model = await pickModel(modelRuntime, spec);
	if (!model && settings && providerOf(settings.model) === providerOf(spec)) {
		await modelRuntime.setRuntimeApiKey(providerOf(spec), settings.apiKey);
		model = await pickModel(modelRuntime, spec);
	}
	return { spec, model, settings };
}

/** 装好助理，各渠道的启动入口共用。没有可用的模型时提示怎么设置，然后退出。 */
export async function startAssistant(
	base?: AppBase,
	connected?: ConnectedModel,
): Promise<{ assistant: Assistant; modelName: string; registry: PluginRegistry }> {
	const app = base ?? (await prepareApp());
	const { modelRuntime, startedAt } = app;
	const { spec, model, settings } = connected ?? (await connectModel(app));
	if (!model) {
		console.error(`找不到可用的模型 ${spec}。运行 npm run web 打开设置页填 key，或者在 .env 里写一行 DEEPSEEK_API_KEY=你的key。`);
		process.exit(1);
	}
	// 设置页填的是 DeepSeek 的 key 时，搜索也能用它。
	const savedDeepseekKey = settings && providerOf(settings.model) === "deepseek" ? settings.apiKey : undefined;
	const config: AppConfig = { ...app.config, deepseekApiKey: app.config.deepseekApiKey ?? savedDeepseekKey };

	const cwd = process.cwd();
	const memories = createMemoryRepository(MEMORIES_DIR);
	const modelName = `${model.provider}/${model.id}`;
	const modelLabel = `${modelName}${modelNote(modelName)}`;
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
				modelName: modelLabel,
				logsDir: LOGS_DIR,
				dataDir: DATA_DIR,
				startedAt,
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
				// 不记模式的对话只放在内存里，不写聊天记录文件，以后也翻不到。
				sessionManager: hooks.incognito ? SessionManager.inMemory(cwd) : SessionManager.create(cwd, SESSIONS_DIR),
				...hooks,
			}),
	});

	return { assistant, modelName, registry };
}
