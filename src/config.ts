import { join, resolve } from "node:path";

export interface AppConfig {
	/** 正在运行的代码版本，部署时写进镜像。 */
	version: string;
	/** PA_MODEL 指定的模型。不设时用设置页选的，再没有就用默认的 DeepSeek。 */
	model?: string;
	dailyCutHour: number;
	backupHour: number;
	backupRemote?: string;
	heartbeatUrl?: string;
	dailyBudgetUsd: number;
	/** DeepSeek 的 key，模型和搜索都用它。不能打印出来。 */
	deepseekApiKey?: string;
	/** 搜索服务的顺序，前一家搜不到就换下一家。 */
	searchProviders: string[];
	web: {
		host: string;
		port: number;
		token?: string;
		allowedHosts: string[];
		openBrowser: boolean;
	};
}

// 平时一天远远花不到，这是防止程序出错时一直调用模型的保险。
const DEFAULT_DAILY_BUDGET_USD = 1;
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "::1"];

export class ConfigError extends Error {
	readonly problems: string[];

	constructor(problems: string[]) {
		super(`配置有 ${problems.length} 处不对：\n${problems.map((problem) => `- ${problem}`).join("\n")}\n改好 .env 后再启动。`);
		this.problems = problems;
	}
}

/** 读取并检查全部配置。填错时不用默认值凑合，否则比如预算填错了，限额就悄悄失效了。一次报出所有问题。 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
	const problems: string[] = [];
	// .env 里留空的设置读出来是空字符串，要当作没设。
	const read = (name: string) => env[name]?.trim() || undefined;

	const integer = (name: string, fallback: number, min: number, max: number) => {
		const value = read(name);
		if (value === undefined) return fallback;
		const parsed = Number(value);
		if (Number.isInteger(parsed) && parsed >= min && parsed <= max) return parsed;
		problems.push(`${name} 要填 ${min} 到 ${max} 的整数，现在是“${value}”`);
		return fallback;
	};

	const budget = read("PA_DAILY_BUDGET_USD");
	const dailyBudgetUsd = budget === undefined ? DEFAULT_DAILY_BUDGET_USD : Number(budget);
	if (!Number.isFinite(dailyBudgetUsd) || dailyBudgetUsd < 0) {
		problems.push(`PA_DAILY_BUDGET_USD 要填不小于 0 的数字，0 表示不限制，现在是“${budget}”`);
	}

	const timeZone = read("TZ");
	// 时区填错时程序不会报错，只会悄悄按 UTC 算，每日切分和备份都会错开。
	if (timeZone && !isValidTimeZone(timeZone)) problems.push(`TZ 不是有效的时区，比如 Asia/Shanghai，现在是“${timeZone}”`);

	// 这两个地址可能带着令牌或密钥，报错时不能把内容打印出来。
	const backupRemote = read("PA_BACKUP_REMOTE");
	if (backupRemote && /\s/.test(backupRemote)) problems.push("PA_BACKUP_REMOTE 里不能有空格");
	const heartbeatUrl = read("PA_HEARTBEAT_URL");
	if (heartbeatUrl && !isHttpUrl(heartbeatUrl)) problems.push("PA_HEARTBEAT_URL 要填 http:// 或 https:// 开头的地址");

	const host = read("PA_WEB_HOST") ?? "127.0.0.1";
	const token = read("PA_WEB_TOKEN");
	// 对外开放时口令必须自己设，不能用自动生成的默认值悄悄开放出去。
	if (!LOOPBACK_HOSTS.includes(host) && !token) problems.push(`要监听 ${host}，必须先设置 PA_WEB_TOKEN`);

	const allowedHosts = (read("PA_WEB_ALLOWED_HOSTS") ?? "")
		.split(",")
		.map((item) => item.trim())
		.filter(Boolean);
	for (const item of allowedHosts) {
		if (!/:\d+$/.test(item)) problems.push(`PA_WEB_ALLOWED_HOSTS 的每一项都要带端口，比如 100.64.0.1:8765，现在有“${item}”`);
	}

	const config: AppConfig = {
		version: read("PA_VERSION") ?? "开发版",
		model: read("PA_MODEL"),
		dailyCutHour: integer("PA_DAILY_CUT_HOUR", 4, 0, 23),
		backupHour: integer("PA_BACKUP_HOUR", 3, 0, 23),
		backupRemote,
		heartbeatUrl,
		dailyBudgetUsd,
		deepseekApiKey: read("DEEPSEEK_API_KEY"),
		searchProviders: (read("PA_SEARCH_PROVIDERS") ?? "deepseek")
			.split(",")
			.map((item) => item.trim().toLowerCase())
			.filter(Boolean),
		web: {
			host,
			port: integer("PA_WEB_PORT", 8765, 0, 65535),
			token,
			allowedHosts,
			openBrowser: read("PA_WEB_OPEN") !== "0",
		},
	};
	if (problems.length > 0) throw new ConfigError(problems);
	return config;
}

/** 各个启动入口用：先读 app 目录下的 .env，配置不对就说清楚哪里不对，然后退出。 */
export function loadConfigOrExit(): AppConfig {
	// 在服务器上配置可能直接来自环境变量，所以 .env 可以没有。
	const appDir = resolve(import.meta.dirname, "..");
	try {
		process.loadEnvFile(join(appDir, ".env"));
	} catch {}
	try {
		return loadConfig();
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}

function isValidTimeZone(timeZone: string): boolean {
	try {
		new Intl.DateTimeFormat("en", { timeZone });
		return true;
	} catch {
		return false;
	}
}

function isHttpUrl(value: string): boolean {
	return /^https?:\/\/\S+$/.test(value);
}
