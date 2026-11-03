import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { createAssistantSession, pickModel } from "./agent.ts";
import { type Assistant, createAssistant } from "./assistant.ts";
import { backupData, startDailyJob, startHeartbeat } from "./background.ts";
import { loadConfigOrExit } from "./config.ts";
import { ensureDataRepo } from "./init-data.ts";
import { createMemoryExtractor } from "./memory/extraction.ts";
import { createMemoryRepository } from "./memory/repository.ts";
import { createOneShotCompletion } from "./one-shot.ts";
import { DATA_DIR, EXTRACT_PROMPT_PATH, LOGS_DIR, MEMORIES_DIR, PROFILE_PATH, SESSIONS_DIR, SYSTEM_PROMPT_PATH } from "./paths.ts";
import { readOwnerName } from "./profile.ts";
import { backupAlert, type HeartbeatState, readLastBackup, recordBackup, shortReason, statusReport } from "./status.ts";
import { addUsage, emptyUsage, recordUsage } from "./usage.ts";

const EXTRACT_TIMEOUT_MS = 90_000;

/** 按 .env 和环境变量装好助理，各渠道的启动入口共用。配置不对时给出提示并退出。 */
export async function startAssistant(): Promise<{ assistant: Assistant; modelName: string }> {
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
	let heartbeat: HeartbeatState = config.heartbeatUrl ? "ok" : "off";

	// 重启后也要提醒：上次的提醒可能还没说，程序就重启了。
	if (config.backupRemote) {
		const alert = backupAlert(await readLastBackup(LOGS_DIR));
		if (alert) alerts.push(alert);
	}

	const assistant = await createAssistant({
		memories,
		memoriesDir: MEMORIES_DIR,
		logsDir: LOGS_DIR,
		dailyCutHour: config.dailyCutHour,
		dailyBudgetUsd: config.dailyBudgetUsd,
		takeAlerts: () => alerts.splice(0),
		statusReport: () =>
			statusReport({
				version: config.version,
				modelName,
				logsDir: LOGS_DIR,
				dataDir: DATA_DIR,
				startedAt,
				backupHour: config.backupHour,
				backupRemoteSet: Boolean(config.backupRemote),
				budget: config.dailyBudgetUsd,
				activeMemories: async () => (await memories.read()).filter((memory) => memory.status === "active").length,
				heartbeat: () => heartbeat,
			}),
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

	const remote = config.backupRemote;
	startDailyJob(config.backupHour, () =>
		assistant.exclusive(async () => {
			try {
				await backupData({ dataDir: DATA_DIR, remote });
				await recordBackup(LOGS_DIR, { ok: true, pushed: Boolean(remote) });
			} catch (error) {
				const reason = shortReason(error instanceof Error ? error.message : String(error));
				await recordBackup(LOGS_DIR, { ok: false, pushed: false, error: reason });
				alerts.push(`（备份失败：${reason}。明天会再试，发 /status 可以查看。）`);
				throw error;
			}
		}),
	);
	if (config.heartbeatUrl) {
		startHeartbeat(config.heartbeatUrl, undefined, (ok) => {
			heartbeat = ok ? "ok" : "failing";
		});
	}

	return { assistant, modelName };
}
