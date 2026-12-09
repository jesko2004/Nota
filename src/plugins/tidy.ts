import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startDailyJob } from "../background.ts";
import { DECLINED_CONFLICTS_FILE, declinedKey, PENDING_CONFLICTS_FILE, readDeclined, savePendingConflicts } from "../memory/conflicts.ts";
import { findReviewItems, findTidySuggestions } from "../memory/tidy.ts";
import type { Plugin } from "./api.ts";

const TIDY_LOG = "tidy.json";
const DAY_MS = 24 * 60 * 60 * 1000;
/** 推断的记忆隔多久拿出来问一次。 */
const REVIEW_INTERVAL_MS = 7 * DAY_MS;

interface TidyRecord {
	time: string;
	found: number;
	/** 上次拿推断的记忆去问是什么时候。 */
	reviewedAt?: string;
	/** 那次拿了几条。 */
	reviewed?: number;
}

/**
 * 记忆整理：每天找一次重复的记忆和日期已过的事件，放进待确认清单，用户下次说话时一条条问。
 * 每周还挑几条推断出来、用户没确认过的记忆，问对不对。不自动改任何记忆；用户拒绝过的不再提。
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
				const last = await readLog();
				const active = (await memories.read()).filter((memory) => memory.status === "active");
				const declined = await readDeclined(join(logsDir, DECLINED_CONFLICTS_FILE));
				const found = findTidySuggestions(active).filter((conflict) => !declined.has(declinedKey(conflict)));
				const reviewDue = !last?.reviewedAt || Date.now() - Date.parse(last.reviewedAt) >= REVIEW_INTERVAL_MS;
				const review = reviewDue ? findReviewItems(active) : [];
				await savePendingConflicts(join(logsDir, PENDING_CONFLICTS_FILE), [...found, ...review]);
				await mkdir(logsDir, { recursive: true });
				const now = new Date().toISOString();
				const record: TidyRecord = {
					time: now,
					found: found.length,
					// 这次没东西可问就不算问过，有了新的推断记忆下次整理就能问。
					...(review.length > 0
						? { reviewedAt: now, reviewed: review.length }
						: last?.reviewedAt
							? { reviewedAt: last.reviewedAt, reviewed: last.reviewed }
							: {}),
				};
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
				const review = last.reviewedAt && last.reviewedAt === last.time ? `，另挑了 ${last.reviewed} 条推断的记忆问你对不对` : "";
				return `整理：上次 ${when}，${last.found > 0 ? `找出 ${last.found} 处，会在你下次说话时问` : "没发现要整理的"}${review}`;
			},
		});
	},
};
