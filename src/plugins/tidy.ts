import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startDailyJob } from "../background.ts";
import { DECLINED_CONFLICTS_FILE, declinedKey, PENDING_CONFLICTS_FILE, readDeclined, savePendingConflicts } from "../memory/conflicts.ts";
import { findTidySuggestions } from "../memory/tidy.ts";
import type { Plugin } from "./api.ts";

const TIDY_LOG = "tidy.json";
const DAY_MS = 24 * 60 * 60 * 1000;

interface TidyRecord {
	time: string;
	found: number;
}

/**
 * 记忆整理：每天找一次重复的记忆和日期已过的事件，放进待确认清单，用户下次说话时一条条问。
 * 不自动改任何记忆；用户拒绝过的不再提。
 */
export const tidyPlugin: Plugin = {
	id: "tidy",
	register({ context, registerService }) {
		const { config, memories, logsDir } = context;
		const logFile = join(logsDir, TIDY_LOG);

		const readLog = async (): Promise<TidyRecord | undefined> => {
			try {
				const record = JSON.parse(await readFile(logFile, "utf8")) as TidyRecord;
				return typeof record.time === "string" && typeof record.found === "number" ? record : undefined;
			} catch {
				return undefined;
			}
		};

		const tidy = async () => {
			try {
				const active = (await memories.read()).filter((memory) => memory.status === "active");
				const declined = await readDeclined(join(logsDir, DECLINED_CONFLICTS_FILE));
				const found = findTidySuggestions(active).filter((conflict) => !declined.has(declinedKey(conflict)));
				await savePendingConflicts(join(logsDir, PENDING_CONFLICTS_FILE), found);
				await mkdir(logsDir, { recursive: true });
				const record: TidyRecord = { time: new Date().toISOString(), found: found.length };
				await writeFile(logFile, `${JSON.stringify(record)}\n`, "utf8");
			} catch (error) {
				console.warn(`[整理] 失败：${error instanceof Error ? error.message : String(error)}`);
			}
		};

		registerService({
			id: "tidy",
			async start(assistant) {
				// 很久没开过的话，启动时先整理一次，不用等到夜里。
				const last = await readLog();
				if (!last || Date.now() - Date.parse(last.time) > DAY_MS) await assistant.exclusive(tidy);
				startDailyJob(config.dailyCutHour, () => assistant.exclusive(tidy));
			},
			async status() {
				const last = await readLog();
				if (!last) return `整理：还没整理过，每天 ${config.dailyCutHour} 点整理一次`;
				const when = new Date(last.time).toLocaleString("sv").slice(0, 16);
				return `整理：上次 ${when}，${last.found > 0 ? `找出 ${last.found} 处，会在你下次说话时问` : "没发现要整理的"}`;
			},
		});
	},
};
