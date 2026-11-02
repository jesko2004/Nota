import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { ToolDecision, ToolTier } from "./tiers.ts";

export interface AuditEntry {
	time: string;
	tool: string;
	tier: ToolTier | null;
	/** "未执行" 表示调用没走到审批：工具不存在或参数不对。 */
	decision: ToolDecision | "未执行";
	args: unknown;
	result: string;
	isError: boolean;
	/** 工具实际运行的毫秒数；被拦截时没有运行，为 null。 */
	durationMs: number | null;
}

const MASK = "***";
const MAX_RESULT_LENGTH = 2000;

const SENSITIVE_NAME = /pass(word|wd)?$|pwd|secret|token$|key$|authorization|credential|cookie|密码|密钥|口令|令牌|验证码/i;
const SENSITIVE_TEXT: [RegExp, string][] = [
	[/\bsk-[A-Za-z0-9_-]{8,}/g, MASK],
	[/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${MASK}`],
	[/(password|passwd|pwd|secret|token|api[-_]?key|密码|密钥|口令|验证码)(\s*(?:[:=：]|是|为)\s*)[^\s,，。;；"']+/gi, `$1$2${MASK}`],
];

/** 把一次工具调用追加到当天的审计日志，一行一条。 */
export async function appendAuditEntry(logsDir: string, entry: AuditEntry): Promise<void> {
	await mkdir(logsDir, { recursive: true });
	const safe = { ...entry, args: redactValue(entry.args), result: limit(scrubText(entry.result)) };
	const file = `audit-${new Date().toLocaleDateString("sv")}.jsonl`;
	await appendFile(join(logsDir, file), `${JSON.stringify(safe)}\n`, "utf8");
}

/** 字段名敏感的值整个打码，其余字符串里的密钥也打码。 */
export function redactValue(value: unknown): unknown {
	if (typeof value === "string") return scrubText(value);
	if (Array.isArray(value)) return value.map(redactValue);
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value).map(([name, item]) => [name, SENSITIVE_NAME.test(name) ? MASK : redactValue(item)]),
		);
	}
	return value;
}

/** 打码文字里的密钥：环境变量里的真实密钥值，以及常见的密钥写法。 */
export function scrubText(text: string): string {
	let scrubbed = text;
	for (const secret of secretEnvValues()) scrubbed = scrubbed.replaceAll(secret, MASK);
	for (const [pattern, replacement] of SENSITIVE_TEXT) scrubbed = scrubbed.replace(pattern, replacement);
	return scrubbed;
}

// 模式匹配认不出没有固定前缀的密钥，比如飞书的 App Secret，所以直接比对真实值。
function secretEnvValues(): string[] {
	return Object.entries(process.env)
		.filter(([name, value]) => SENSITIVE_NAME.test(name) && value && value.length >= 8)
		.map(([, value]) => value as string);
}

function limit(text: string): string {
	return text.length > MAX_RESULT_LENGTH ? `${text.slice(0, MAX_RESULT_LENGTH)}…（已截断）` : text;
}
