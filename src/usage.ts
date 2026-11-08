import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { scrubText } from "./security/audit.ts";

export interface TokenUsage {
	input: number;
	output: number;
	cacheRead: number;
	/** 按模型标价估算的美元，不是账单金额。 */
	cost: number;
}

export interface UsageEntry extends TokenUsage {
	kind: "chat" | "extract" | "search";
	session?: string;
	model?: string;
	durationMs: number;
	tools?: string[];
	error?: string;
}

export interface UsageSummary extends TokenUsage {
	chats: number;
	extractions: number;
	searches: number;
	failed: number;
}

/** Pi 记在每条模型回复上的用量。 */
export interface ModelUsage {
	input: number;
	output: number;
	cacheRead: number;
	cost: { total: number };
}

const REPORT_DAYS = 7;

export function emptyUsage(): TokenUsage {
	return { input: 0, output: 0, cacheRead: 0, cost: 0 };
}

export function addUsage(total: TokenUsage, usage: ModelUsage): void {
	total.input += usage.input;
	total.output += usage.output;
	total.cacheRead += usage.cacheRead;
	total.cost += usage.cost.total;
}

/** 记一次任务，一天一个文件。记账失败只提示，不能影响对话。 */
export async function recordUsage(logsDir: string, entry: UsageEntry, now = Date.now()): Promise<void> {
	try {
		await mkdir(logsDir, { recursive: true });
		const safe = entry.error ? { ...entry, error: scrubText(entry.error) } : entry;
		const line = JSON.stringify({ time: new Date(now).toISOString(), ...safe });
		await appendFile(usageFile(logsDir, now), `${line}\n`, "utf8");
	} catch (error) {
		console.warn(`\n[用量] 写入失败：${error instanceof Error ? error.message : String(error)}`);
	}
}

/** 汇总某一天的用量。now 落在哪天就算哪天。 */
export async function readDailyUsage(logsDir: string, now = Date.now()): Promise<UsageSummary> {
	const summary: UsageSummary = { ...emptyUsage(), chats: 0, extractions: 0, searches: 0, failed: 0 };
	const content = await readFile(usageFile(logsDir, now), "utf8").catch(() => "");
	for (const line of content.split("\n")) {
		const entry = parseEntry(line);
		if (!entry) continue;
		summary.input += entry.input;
		summary.output += entry.output;
		summary.cacheRead += entry.cacheRead;
		summary.cost += entry.cost;
		if (entry.kind === "chat") summary.chats++;
		else if (entry.kind === "search") summary.searches++;
		else summary.extractions++;
		if (entry.error) summary.failed++;
	}
	return summary;
}

/** /status 里的花费部分：今天的明细和最近 7 天的总花费。 */
export async function usageReport(logsDir: string, budget: number, now = Date.now()): Promise<string> {
	const today = await readDailyUsage(logsDir, now);
	let recent = 0;
	for (let daysAgo = 0; daysAgo < REPORT_DAYS; daysAgo++) {
		const day = new Date(now);
		day.setDate(day.getDate() - daysAgo);
		recent += (await readDailyUsage(logsDir, day.getTime())).cost;
	}
	const lines = [
		`今天：对话 ${today.chats} 次，整理记忆 ${today.extractions} 次，搜索 ${today.searches} 次，失败 ${today.failed} 次`,
		`用量：输入 ${today.input}，输出 ${today.output}，缓存命中 ${today.cacheRead}`,
		`花费：约 ${formatUsd(today.cost)}${budget > 0 ? `，每日预算 ${formatUsd(budget)}` : ""}`,
		`最近 ${REPORT_DAYS} 天：约 ${formatUsd(recent)}`,
		"（按模型标价估算，以账单为准）",
	];
	return lines.join("\n");
}

export function formatUsd(amount: number): string {
	return `$${amount >= 0.01 ? amount.toFixed(2) : amount.toFixed(4)}`;
}

function usageFile(logsDir: string, now: number): string {
	return join(logsDir, `usage-${new Date(now).toLocaleDateString("sv")}.jsonl`);
}

function parseEntry(line: string): UsageEntry | undefined {
	if (!line.trim()) return undefined;
	try {
		const entry = JSON.parse(line) as UsageEntry;
		return typeof entry.cost === "number" ? entry : undefined;
	} catch {
		return undefined;
	}
}
