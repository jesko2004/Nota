import { access, copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const CLIENT_IDS = ["claude-code", "codex", "cursor", "claude-desktop", "antigravity", "cherry-studio"] as const;
export type ClientId = (typeof CLIENT_IDS)[number];

export interface ConnectEnv {
	homeDir: string;
	appDataDir: string;
	platform: NodeJS.Platform;
	appDir: string;
	nodePath: string;
	/** 仅当用户自定义了 PA_DATA_DIR 时写入 env，默认目录不需要多写一项。 */
	customDataDir?: string;
}

export interface ClientInfo {
	id: ClientId;
	name: string;
	summary: string;
	installed: boolean;
	connected: boolean;
	canAutoConnect: boolean;
	configPath?: string;
	command?: string;
	snippet: string;
	note: string;
}

export interface ConnectResult {
	id: ClientId;
	name: string;
	configPath: string;
	backupPath?: string;
	message: string;
}

interface McpServerSpec {
	command: string;
	args: string[];
	env?: Record<string, string>;
}

const DEFAULT_APP_DIR = resolve(import.meta.dirname, "../..");

export function defaultConnectEnv(): ConnectEnv {
	const homeDir = homedir();
	const appDataDir = process.env.APPDATA || join(homeDir, "AppData", "Roaming");
	const customDataDir = process.env.PA_DATA_DIR?.trim() ? resolve(process.env.PA_DATA_DIR.trim()) : undefined;
	return {
		homeDir,
		appDataDir,
		platform: process.platform,
		appDir: DEFAULT_APP_DIR,
		nodePath: process.execPath,
		customDataDir,
	};
}

function buildServerSpec(env: ConnectEnv): McpServerSpec {
	const mcpEntry = resolve(env.appDir, "src", "mcp.ts");
	const spec: McpServerSpec = {
		command: env.nodePath,
		args: ["--disable-warning=ExperimentalWarning", mcpEntry],
	};
	if (env.customDataDir) spec.env = { PA_DATA_DIR: env.customDataDir };
	return spec;
}

function shellQuote(value: string): string {
	return /\s/.test(value) ? `"${value}"` : value;
}

function buildCliCommand(kind: "claude-code" | "codex", spec: McpServerSpec): string {
	const envFlag = spec.env?.PA_DATA_DIR
		? kind === "claude-code"
			? ` -e PA_DATA_DIR=${shellQuote(spec.env.PA_DATA_DIR)}`
			: ` --env PA_DATA_DIR=${shellQuote(spec.env.PA_DATA_DIR)}`
		: "";
	const tail = `${shellQuote(spec.command)} ${spec.args.map(shellQuote).join(" ")}`;
	if (kind === "claude-code") return `claude mcp add -s user${envFlag} nota -- ${tail}`;
	return `codex mcp add${envFlag} nota -- ${tail}`;
}

function formatJsonSnippet(spec: McpServerSpec): string {
	return JSON.stringify({ mcpServers: { nota: spec } }, null, 2);
}

function formatTomlBlock(spec: McpServerSpec): string {
	const lines = [
		"[mcp_servers.nota]",
		`command = ${JSON.stringify(spec.command)}`,
		`args = [${spec.args.map((item) => JSON.stringify(item)).join(", ")}]`,
	];
	if (spec.env && Object.keys(spec.env).length > 0) {
		lines.push("", "[mcp_servers.nota.env]");
		for (const [key, value] of Object.entries(spec.env)) {
			lines.push(`${key} = ${JSON.stringify(value)}`);
		}
	}
	return lines.join("\n");
}

function claudeDesktopConfigPath(env: ConnectEnv): string {
	if (env.platform === "win32") return join(env.appDataDir, "Claude", "claude_desktop_config.json");
	if (env.platform === "darwin") return join(env.homeDir, "Library", "Application Support", "Claude", "claude_desktop_config.json");
	return join(env.homeDir, ".config", "Claude", "claude_desktop_config.json");
}

async function exists(path: string): Promise<boolean> {
	try {
		await access(path);
		return true;
	} catch {
		return false;
	}
}

async function readTextIfExists(path: string): Promise<string | undefined> {
	try {
		return (await readFile(path, "utf8")).replace(/^\uFEFF/, "");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

function isJsonConnected(raw: string | undefined, mcpEntry: string): boolean {
	if (!raw) return false;
	try {
		const parsed = JSON.parse(raw) as { mcpServers?: Record<string, { args?: unknown }> };
		const servers = parsed?.mcpServers;
		if (!servers || typeof servers !== "object") return false;
		if ("nota" in servers) return true;
		const normalizedEntry = mcpEntry.toLowerCase();
		return Object.values(servers).some(
			(server) =>
				Array.isArray(server?.args) && server.args.some((arg) => typeof arg === "string" && arg.toLowerCase().includes(normalizedEntry)),
		);
	} catch {
		return false;
	}
}

function isTomlConnected(raw: string | undefined, mcpEntry: string): boolean {
	if (!raw) return false;
	if (/^\s*\[mcp_servers\.(?:"nota"|nota)\]\s*$/m.test(raw)) return true;
	return raw.toLowerCase().includes(mcpEntry.toLowerCase()) || raw.toLowerCase().includes(mcpEntry.replaceAll("\\", "\\\\").toLowerCase());
}

interface ClientDescriptor {
	id: ClientId;
	name: string;
	summary: string;
	format: "json" | "toml" | "manual";
	configPath?: string;
	detectDirs: string[];
	command?: string;
	snippet: string;
	note: string;
}

function descriptors(env: ConnectEnv): ClientDescriptor[] {
	const spec = buildServerSpec(env);
	const jsonSnippet = formatJsonSnippet(spec);
	const tomlSnippet = formatTomlBlock(spec);
	const claudeDesktopPath = claudeDesktopConfigPath(env);
	return [
		{
			id: "claude-code",
			name: "Claude Code",
			summary: "终端编程 Agent（用户级全局生效）",
			format: "json",
			configPath: join(env.homeDir, ".claude.json"),
			detectDirs: [join(env.homeDir, ".claude.json"), join(env.homeDir, ".claude")],
			command: buildCliCommand("claude-code", spec),
			snippet: jsonSnippet,
			note: "写入 ~/.claude.json，新开 Claude Code 会话后生效；也可直接复制命令在终端运行。",
		},
		{
			id: "codex",
			name: "Codex",
			summary: "OpenAI Codex CLI / App",
			format: "toml",
			configPath: join(env.homeDir, ".codex", "config.toml"),
			detectDirs: [join(env.homeDir, ".codex")],
			command: buildCliCommand("codex", spec),
			snippet: tomlSnippet,
			note: "写入 ~/.codex/config.toml，新开 Codex 会话后即可读取和写入同一份记忆。",
		},
		{
			id: "cursor",
			name: "Cursor",
			summary: "AI 代码编辑器",
			format: "json",
			configPath: join(env.homeDir, ".cursor", "mcp.json"),
			detectDirs: [join(env.homeDir, ".cursor")],
			snippet: jsonSnippet,
			note: "写入 ~/.cursor/mcp.json，在 Cursor 的 MCP 设置里点刷新后生效。",
		},
		{
			id: "claude-desktop",
			name: "Claude Desktop",
			summary: "Claude 桌面端",
			format: "json",
			configPath: claudeDesktopPath,
			detectDirs: [dirname(claudeDesktopPath)],
			snippet: jsonSnippet,
			note: "写入 Claude 桌面版配置文件，完全退出并重新打开 Claude 后生效。",
		},
		{
			id: "antigravity",
			name: "Antigravity",
			summary: "Google Antigravity 桌面端",
			format: "json",
			configPath: join(env.homeDir, ".gemini", "config", "mcp_config.json"),
			detectDirs: [join(env.homeDir, ".gemini", "config")],
			snippet: jsonSnippet,
			note: "写入 ~/.gemini/config/mcp_config.json，刷新 MCP 服务器后生效。",
		},
		{
			id: "cherry-studio",
			name: "Cherry Studio / 其他 MCP 客户端",
			summary: "任意支持 stdio MCP 的本地客户端",
			format: "manual",
			detectDirs: [],
			snippet: jsonSnippet,
			note: "在客户端的 MCP 设置里选择 stdio 类型，按上方 JSON 里的 command 和 args 填入即可。",
		},
	];
}

/** 扫描本机常见 AI 客户端，列出哪些已安装、哪些已接入、以及可直接复制的配置。 */
export async function detectClients(env: ConnectEnv = defaultConnectEnv()): Promise<ClientInfo[]> {
	const mcpEntry = resolve(env.appDir, "src", "mcp.ts");
	const items = descriptors(env);
	return Promise.all(
		items.map(async (item) => {
			const installedFlags = await Promise.all(item.detectDirs.map((dir) => exists(dir)));
			const installed = installedFlags.some(Boolean);
			const raw = item.configPath ? await readTextIfExists(item.configPath) : undefined;
			const connected =
				item.format === "json" ? isJsonConnected(raw, mcpEntry) : item.format === "toml" ? isTomlConnected(raw, mcpEntry) : false;
			return {
				id: item.id,
				name: item.name,
				summary: item.summary,
				installed,
				connected,
				canAutoConnect: item.format !== "manual",
				configPath: item.configPath,
				command: item.command,
				snippet: item.snippet,
				note: item.note,
			};
		}),
	);
}

/** 一键写入指定 AI 客户端的 MCP 配置；改写已有文件前自动备份为 .nota-bak，不破坏原有配置。 */
export async function connectClient(clientId: ClientId, env: ConnectEnv = defaultConnectEnv()): Promise<ConnectResult> {
	const item = descriptors(env).find((entry) => entry.id === clientId);
	if (!item?.configPath || item.format === "manual") {
		throw new Error("这个客户端需要手动复制配置，请点击“复制配置”。");
	}
	const spec = buildServerSpec(env);
	const configPath = item.configPath;
	const raw = await readTextIfExists(configPath);
	let nextContent: string;
	if (item.format === "json") {
		nextContent = upsertJsonMcpServer(raw, spec, configPath);
	} else {
		nextContent = upsertTomlMcpServer(raw, spec);
	}
	await mkdir(dirname(configPath), { recursive: true });
	let backupPath: string | undefined;
	if (raw !== undefined) {
		backupPath = `${configPath}.nota-bak`;
		// 首次改写时留存原始备份，重复点“重新写入”不再覆盖最初的备份文件
		if (!(await exists(backupPath))) {
			await copyFile(configPath, backupPath);
		}
	}
	const tempPath = `${configPath}.nota-tmp`;
	await writeFile(tempPath, nextContent, "utf8");
	await rename(tempPath, configPath);
	return {
		id: item.id,
		name: item.name,
		configPath,
		backupPath,
		message: `已把 Nota 写入 ${item.name} 的配置（${configPath}）${backupPath ? "，原文件已备份为 .nota-bak" : ""}。`,
	};
}

function upsertJsonMcpServer(raw: string | undefined, spec: McpServerSpec, configPath: string): string {
	let doc: Record<string, unknown> = {};
	if (raw?.trim()) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			throw new Error(`现有配置文件 ${configPath} 不是合法 JSON，为避免破坏原配置已取消写入，请手动复制配置。`);
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new Error(`现有配置文件 ${configPath} 顶层不是 JSON 对象，已取消写入。`);
		}
		doc = parsed as Record<string, unknown>;
	}
	const existingServers = doc.mcpServers;
	if (existingServers !== undefined && (!existingServers || typeof existingServers !== "object" || Array.isArray(existingServers))) {
		throw new Error(`现有配置文件 ${configPath} 的 mcpServers 字段格式异常，已取消写入。`);
	}
	const mcpServers = { ...(existingServers as Record<string, unknown> | undefined), nota: spec };
	return `${JSON.stringify({ ...doc, mcpServers }, null, 2)}\n`;
}

export function upsertTomlMcpServer(raw: string | undefined, spec: McpServerSpec): string {
	const block = formatTomlBlock(spec);
	if (!raw?.trim()) return `${block}\n`;
	const eol = raw.includes("\r\n") ? "\r\n" : "\n";
	const lines = raw.split(/\r?\n/);
	const kept: string[] = [];
	let skipping = false;
	let inMcpServersTable = false;
	for (const line of lines) {
		// 兼容 [table]、[[array_of_tables]] 以及尾部 # 注释，避免误删后续配置段
		const header = line.match(/^\s*\[{1,2}\s*([^\]]+?)\s*\]{1,2}\s*(?:#.*)?$/);
		if (header) {
			const segments = header[1].split(".").map((part) => part.trim().replace(/^["']|["']$/g, ""));
			const isNotaSection = segments.length >= 2 && segments[0] === "mcp_servers" && segments[1] === "nota";
			skipping = isNotaSection;
			inMcpServersTable = segments.length === 1 && segments[0] === "mcp_servers";
		} else if (inMcpServersTable && /^\s*(?:nota|"nota"|'nota')\s*=/.test(line)) {
			throw new Error("现有 Codex 配置的 [mcp_servers] 下已有行内 nota = ... 写法，为避免产生重复键已取消写入，请手动编辑。");
		}
		if (!skipping) kept.push(line);
	}
	while (kept.length > 0 && kept[kept.length - 1].trim() === "") kept.pop();
	const prefix = kept.length > 0 ? `${kept.join(eol)}${eol}${eol}` : "";
	return `${prefix}${block.replaceAll("\n", eol)}${eol}`;
}
