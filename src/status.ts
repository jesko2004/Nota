import { appendFile, mkdir, readFile, statfs } from "node:fs/promises";
import { join } from "node:path";
import { scrubText } from "./security/audit.ts";
import { formatUsd, readDailyUsage } from "./usage.ts";

export interface BackupRecord {
	time: string;
	ok: boolean;
	/** 是否推到了远程。没设备份地址时只在本地提交。 */
	pushed: boolean;
	error?: string;
}

export type HeartbeatState = "off" | "ok" | "failing";

export interface StatusInput {
	version: string;
	modelName: string;
	logsDir: string;
	dataDir: string;
	startedAt: number;
	backupHour: number;
	backupRemoteSet: boolean;
	budget: number;
	activeMemories: () => Promise<number>;
	heartbeat: () => HeartbeatState;
	now?: number;
}

const BACKUP_LOG = "backups.jsonl";
const HOUR = 3_600_000;
const STALE_BACKUP_MS = 48 * HOUR;
const MAX_REASON_LENGTH = 200;
const BYTES_PER_GB = 1024 ** 3;

/** 记一次备份结果。写不进去只提示，不影响备份本身。 */
export async function recordBackup(logsDir: string, result: Omit<BackupRecord, "time">, now = Date.now()): Promise<void> {
	try {
		await mkdir(logsDir, { recursive: true });
		const record: BackupRecord = { time: new Date(now).toISOString(), ...result };
		await appendFile(join(logsDir, BACKUP_LOG), `${JSON.stringify(record)}\n`, "utf8");
	} catch (error) {
		console.warn(`[备份] 结果写入失败：${error instanceof Error ? error.message : String(error)}`);
	}
}

export async function readLastBackup(logsDir: string): Promise<BackupRecord | undefined> {
	const content = await readFile(join(logsDir, BACKUP_LOG), "utf8").catch(() => "");
	const lines = content.split("\n").filter((line) => line.trim());
	for (const line of lines.reverse()) {
		try {
			return JSON.parse(line) as BackupRecord;
		} catch {}
	}
	return undefined;
}

/** 备份出了问题时要对用户说的话。没问题或还没备份过时返回空。 */
export function backupAlert(last: BackupRecord | undefined, now = Date.now()): string | undefined {
	if (!last) return undefined;
	if (!last.ok) return `（上次备份失败：${last.error ?? "未知原因"}。发 /status 可以查看。）`;
	if (now - new Date(last.time).getTime() > STALE_BACKUP_MS)
		return `（已经超过 2 天没有备份了，上次是 ${formatTime(last.time)}。发 /status 可以查看。）`;
	return undefined;
}

/** git 报错会把整条命令打印出来，地址里可能带令牌。只留最后一行真正的原因。 */
export function shortReason(message: string): string {
	const hidden = hideUrlCredentials(scrubText(message));
	const lines = hidden.split("\n").filter((line) => line.trim());
	return (lines.at(-1) ?? "未知原因").trim().slice(0, MAX_REASON_LENGTH);
}

export function hideUrlCredentials(text: string): string {
	return text.replace(/(\w+:\/\/)[^/@\s]+@/g, "$1***@");
}

/** /status 显示的内容：程序现在是不是健康。 */
export async function statusReport(input: StatusInput): Promise<string> {
	const now = input.now ?? Date.now();
	const today = await readDailyUsage(input.logsDir, now);
	const lines = [
		`版本：${input.version}，已运行 ${formatDuration(now - input.startedAt)}`,
		`模型：${input.modelName}`,
		`记忆：生效 ${await input.activeMemories()} 条`,
		`备份：${describeBackup(await readLastBackup(input.logsDir), input)}`,
		`心跳：${describeHeartbeat(input.heartbeat())}`,
		`花费：今天约 ${formatUsd(today.cost)}${input.budget > 0 ? `，每日预算 ${formatUsd(input.budget)}` : ""}`,
		`磁盘：${await describeDisk(input.dataDir)}`,
	];
	return lines.join("\n");
}

function describeBackup(last: BackupRecord | undefined, input: StatusInput): string {
	if (!last) return `还没备份过，每天 ${input.backupHour} 点执行${input.backupRemoteSet ? "" : "，没设备份地址，只会存在本地"}`;
	if (!last.ok) return `上次失败（${formatTime(last.time)}）：${last.error ?? "未知原因"}`;
	return `上次成功 ${formatTime(last.time)}${last.pushed ? "，已推到远程" : "，只存在本地"}`;
}

function describeHeartbeat(state: HeartbeatState): string {
	if (state === "off") return "没设置";
	return state === "ok" ? "正常" : "发送失败";
}

async function describeDisk(dir: string): Promise<string> {
	try {
		const disk = await statfs(dir);
		return `剩余 ${((disk.bavail * disk.bsize) / BYTES_PER_GB).toFixed(1)} GB`;
	} catch {
		return "查不到";
	}
}

function formatTime(iso: string): string {
	return new Date(iso).toLocaleString("sv");
}

function formatDuration(ms: number): string {
	const hours = Math.floor(ms / HOUR);
	if (hours === 0) return `${Math.floor(ms / 60_000)} 分钟`;
	if (hours < 24) return `${hours} 小时`;
	return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
}
