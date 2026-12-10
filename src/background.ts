import { stat } from "node:fs/promises";
import { join } from "node:path";
import { git } from "./git.ts";
import { withMemoryLock } from "./memory/store.ts";
import { hideUrlCredentials } from "./status.ts";

export interface BackupOptions {
	dataDir: string;
	/** 备份推送到的私有 Git 仓库地址。不设时只在本地提交。 */
	remote?: string;
}

/** 把还没提交的日志和会话提交掉，设了远程仓库就推上去。没有新内容也会推：上次可能推失败了。 */
export async function backupData({ dataDir, remote }: BackupOptions): Promise<void> {
	const commit = async () => {
		await git(dataDir, "add", "-A");
		const { stdout } = await git(dataDir, "status", "--porcelain");
		if (stdout.trim()) {
			await git(dataDir, "commit", "-q", "-m", `backup: 日志和会话 ${new Date().toLocaleDateString("sv")}`);
		}
	};
	const memoriesDir = join(dataDir, "memories");
	const hasMemories = await stat(memoriesDir).then(
		(info) => info.isDirectory(),
		() => false,
	);
	if (hasMemories) await withMemoryLock(memoriesDir, commit);
	else await commit();
	if (remote) await git(dataDir, "push", "-q", remote, "HEAD:main");
}

const MINUTE = 60_000;

/** 每天到点执行一次。按真实时间判断，所以休眠错过了，醒来会补上。 */
export function startDailyJob(hour: number, job: () => Promise<void>, now: () => Date = () => new Date()): () => Promise<void> {
	let lastRunDate = dueDate(now(), hour);
	const check = async () => {
		const date = dueDate(now(), hour);
		if (date === lastRunDate) return;
		lastRunDate = date;
		await job().catch((error) => {
			const reason = error instanceof Error ? error.message : String(error);
			console.warn(`[备份] 失败：${hideUrlCredentials(reason)}`);
		});
	};
	setInterval(() => void check(), MINUTE).unref();
	return check;
}

// 过了今天的钟点才算今天，否则算昨天。
function dueDate(date: Date, hour: number): string {
	const due = new Date(date);
	if (due.getHours() < hour) due.setDate(due.getDate() - 1);
	return due.toLocaleDateString("sv");
}

/** 定时向监控服务报平安：助理挂了，监控收不到就会通知用户。失败只记一次，恢复后再提示。 */
export function startHeartbeat(url: string, intervalMs = 5 * MINUTE, onResult?: (ok: boolean) => void): () => Promise<void> {
	let failing = false;
	const beat = async () => {
		try {
			const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
			if (!response.ok) throw new Error(`状态码 ${response.status}`);
			if (failing) console.log("[心跳] 恢复了");
			failing = false;
			onResult?.(true);
		} catch (error) {
			// 地址里可能带着监控服务的密钥，所以只打印原因，不打印地址。
			if (!failing) console.warn(`[心跳] 发送失败：${error instanceof Error ? error.message : String(error)}`);
			failing = true;
			onResult?.(false);
		}
	};
	void beat();
	setInterval(() => void beat(), intervalMs).unref();
	return beat;
}
