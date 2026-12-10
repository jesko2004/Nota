import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { type AssistantModel, createAssistantSession, pickModel } from "./agent.ts";
import { type Assistant, createAssistant } from "./assistant.ts";
import type { SetupInput } from "./channels/web/setup.ts";
import { type AppConfig, loadConfigOrExit } from "./config.ts";
import { ensureDataRepo } from "./init-data.ts";
import { createMemoryExtractor } from "./memory/extraction.ts";
import { createMemoryRepository } from "./memory/repository.ts";
import { DEFAULT_MODEL, findModelChoice, MODEL_CHOICES, modelNote, providerOf } from "./models.ts";
import { createOneShotCompletion } from "./one-shot.ts";
import { DATA_DIR, EXTRACT_PROMPT_PATH, LOGS_DIR, MEMORIES_DIR, PROFILE_PATH, SESSIONS_DIR, SYSTEM_PROMPT_PATH } from "./paths.ts";
import type { WebSetupBridge } from "./plugins/api.ts";
import { BUILTIN_PLUGINS } from "./plugins/builtin.ts";
import { createPluginRegistry, type PluginRegistry } from "./plugins/registry.ts";
import { readOwnerName } from "./profile.ts";
import { readSettings, type Settings } from "./settings.ts";
import { trySetup } from "./setup.ts";
import { statusReport } from "./status.ts";
import { addUsage, emptyUsage, recordUsage } from "./usage.ts";

const EXTRACT_TIMEOUT_MS = 90_000;
const DEFAULT_OWNER_NAME = "用户";
const NO_MODEL_LABEL = "未配置模型（记忆底座模式）";

export interface AppBase {
	config: AppConfig;
	modelRuntime: ModelRuntime;
	startedAt: number;
}

export interface ConnectedModel {
	spec: string;
	/** 找不到可用的模型时为空，这时进入记忆底座模式或等待用户按需设置。 */
	model?: AssistantModel;
	settings?: Settings;
}

export interface StartAssistantOptions {
	/** 允许在没配模型 key 时启动（进入跨 AI 记忆底座模式，并在网页里支持随时补配 key）。 */
	allowNoModel?: boolean;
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

/** 装好助理，各渠道的启动入口共用。没有可用的模型且不允许零 key 模式时提示怎么设置，然后退出。 */
export async function startAssistant(
	base?: AppBase,
	connected?: ConnectedModel,
	startOptions?: StartAssistantOptions,
): Promise<{ assistant: Assistant; modelName: string; registry: PluginRegistry; setup: WebSetupBridge }> {
	const app = base ?? (await prepareApp());
	const { modelRuntime, startedAt } = app;
	const initial = connected ?? (await connectModel(app));
	if (!initial.model && !startOptions?.allowNoModel) {
		console.error(`找不到可用的模型 ${initial.spec}。运行 npm run web 打开工作台，或者在 .env 里写一行 DEEPSEEK_API_KEY=你的key。`);
		process.exit(1);
	}
	let activeModel: AssistantModel | undefined = initial.model;
	let currentSpec = initial.spec;
	// 设置页填的是 DeepSeek 的 key 时，搜索也能用它。
	const savedDeepseekKey = initial.settings && providerOf(initial.settings.model) === "deepseek" ? initial.settings.apiKey : undefined;
	const config: AppConfig = { ...app.config, deepseekApiKey: app.config.deepseekApiKey ?? savedDeepseekKey };

	const cwd = process.cwd();
	const memories = createMemoryRepository(MEMORIES_DIR);
	const formatModelName = (model?: AssistantModel) => (model ? `${model.provider}/${model.id}` : NO_MODEL_LABEL);
	const formatModelLabel = (model?: AssistantModel) => {
		if (!model) return NO_MODEL_LABEL;
		const name = `${model.provider}/${model.id}`;
		return `${name}${modelNote(name)}`;
	};
	const alerts: string[] = [];
	const registry = createPluginRegistry(BUILTIN_PLUGINS, {
		config,
		memories,
		dataDir: DATA_DIR,
		logsDir: LOGS_DIR,
		alert: (text) => alerts.push(text),
	});

	const buildExtractor = (model: AssistantModel) =>
		createMemoryExtractor({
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
		});

	let activeExtractor = activeModel ? buildExtractor(activeModel) : undefined;

	const assistant = await createAssistant({
		memories,
		memoriesDir: MEMORIES_DIR,
		logsDir: LOGS_DIR,
		dailyCutHour: config.dailyCutHour,
		profilePath: PROFILE_PATH,
		dailyBudgetUsd: config.dailyBudgetUsd,
		hasModel: () => Boolean(activeModel),
		takeAlerts: () => alerts.splice(0),
		statusReport: () =>
			statusReport({
				version: config.version,
				modelName: formatModelLabel(activeModel),
				logsDir: LOGS_DIR,
				dataDir: DATA_DIR,
				startedAt,
				activeMemories: async () => (await memories.read()).filter((memory) => memory.status === "active").length,
				serviceLines: () => registry.statusLines(),
			}),
		extractMemories: async (messages, sessionId, undone) => {
			if (!activeExtractor) return undefined;
			return activeExtractor(messages, sessionId, undone);
		},
		createSession: (hooks) => {
			if (!activeModel) throw new Error("尚未配置模型 key，无法开启内置对话");
			return createAssistantSession({
				model: activeModel,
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
			});
		},
	});

	const setup: WebSetupBridge = {
		async options() {
			const ownerName = await readOwnerName(PROFILE_PATH);
			const pinned = app.config.model ? findModelChoice(app.config.model) : undefined;
			return {
				choices: pinned ? [pinned] : MODEL_CHOICES,
				current: findModelChoice(currentSpec) ? currentSpec : MODEL_CHOICES[0].spec,
				name: ownerName === DEFAULT_OWNER_NAME ? "" : ownerName,
			};
		},
		async submit(input: SetupInput) {
			const problem = await trySetup(app, input);
			if (problem) return problem;
			const refreshed = await connectModel(app);
			if (!refreshed.model) return `找不到模型 ${input.model}`;
			activeModel = refreshed.model;
			currentSpec = refreshed.spec;
			activeExtractor = buildExtractor(activeModel);
			if (providerOf(input.model) === "deepseek" && !config.deepseekApiKey) config.deepseekApiKey = input.apiKey;
			return undefined;
		},
	};

	return { assistant, modelName: formatModelName(activeModel), registry, setup };
}
