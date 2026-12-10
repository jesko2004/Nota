import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { type ConnectEnv, connectClient, detectClients, upsertTomlMcpServer } from "./connect.ts";

let tempDir: string;
let env: ConnectEnv;

beforeEach(async () => {
	tempDir = await mkdtemp(join(tmpdir(), "nota-connect-"));
	env = {
		homeDir: join(tempDir, "home"),
		appDataDir: join(tempDir, "appdata"),
		platform: "win32",
		appDir: join(tempDir, "nota-app"),
		nodePath: "C:\\Program Files\\nodejs\\node.exe",
	};
	await mkdir(env.homeDir, { recursive: true });
	await mkdir(env.appDataDir, { recursive: true });
});

afterEach(async () => {
	await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
});

test("扫描客户端：正确识别已安装、未安装和手动客户端", async () => {
	await mkdir(join(env.homeDir, ".claude"), { recursive: true });
	await mkdir(join(env.homeDir, ".codex"), { recursive: true });
	await mkdir(join(env.appDataDir, "Claude"), { recursive: true });

	const clients = await detectClients(env);
	const byId = Object.fromEntries(clients.map((item) => [item.id, item]));
	assert.equal(byId["claude-code"].installed, true);
	assert.equal(byId["claude-code"].connected, false);
	assert.match(byId["claude-code"].command ?? "", /^claude mcp add -s user nota -- /);

	assert.equal(byId.codex.installed, true);
	assert.equal(byId.codex.connected, false);
	assert.match(byId.codex.command ?? "", /^codex mcp add nota -- /);

	assert.equal(byId.cursor.installed, false);
	assert.equal(byId["claude-desktop"].installed, true);
	assert.equal(byId["cherry-studio"].canAutoConnect, false);
});

test("一键接入 JSON 客户端：保留原有字段和其他 MCP，写前自动备份 .nota-bak", async () => {
	const claudeFile = join(env.homeDir, ".claude.json");
	await writeFile(claudeFile, JSON.stringify({ theme: "dark", mcpServers: { other: { command: "echo", args: ["hi"] } } }, null, 2), "utf8");

	const result = await connectClient("claude-code", env);
	assert.equal(result.configPath, claudeFile);
	assert.equal(result.backupPath, `${claudeFile}.nota-bak`);

	const written = JSON.parse(await readFile(claudeFile, "utf8"));
	assert.equal(written.theme, "dark");
	assert.deepEqual(written.mcpServers.other, { command: "echo", args: ["hi"] });
	assert.equal(written.mcpServers.nota.command, env.nodePath);
	assert.equal(written.mcpServers.nota.args[0], "--disable-warning=ExperimentalWarning");
	assert.match(written.mcpServers.nota.args[1], /mcp\.ts$/);
	assert.equal(written.mcpServers.nota.env, undefined);

	const backup = JSON.parse(await readFile(`${claudeFile}.nota-bak`, "utf8"));
	assert.equal(backup.mcpServers.nota, undefined);

	const clients = await detectClients(env);
	assert.equal(clients.find((item) => item.id === "claude-code")?.connected, true);
});

test("一键接入 Codex TOML：保留原有配置并支持重复写入幂等更新；带自定义 PA_DATA_DIR 时写入 env", async () => {
	const codexDir = join(env.homeDir, ".codex");
	const codexFile = join(codexDir, "config.toml");
	await mkdir(codexDir, { recursive: true });
	await writeFile(codexFile, 'model = "o3"\n\n[mcp_servers.other]\ncommand = "echo"\nargs = ["ok"]\n', "utf8");

	const customEnv: ConnectEnv = { ...env, customDataDir: join(tempDir, "custom-data") };
	await connectClient("codex", customEnv);
	const first = await readFile(codexFile, "utf8");
	assert.match(first, /model = "o3"/);
	assert.match(first, /\[mcp_servers\.other\]/);
	assert.match(first, /\[mcp_servers\.nota\]/);
	assert.match(first, /\[mcp_servers\.nota\.env\]/);
	assert.match(first, /PA_DATA_DIR = /);

	// 再写一次不会重复追加两段 [mcp_servers.nota]。
	await connectClient("codex", customEnv);
	const second = await readFile(codexFile, "utf8");
	assert.equal(second.match(/\[mcp_servers\.nota\]/g)?.length, 1);

	const clients = await detectClients(customEnv);
	assert.equal(clients.find((item) => item.id === "codex")?.connected, true);
});

test("损坏的 JSON 配置文件拒绝覆盖，避免破坏用户原配置", async () => {
	const cursorDir = join(env.homeDir, ".cursor");
	await mkdir(cursorDir, { recursive: true });
	await writeFile(join(cursorDir, "mcp.json"), "{ 不是合法 JSON", "utf8");
	await assert.rejects(connectClient("cursor", env), /不是合法 JSON/);
	await assert.rejects(connectClient("cherry-studio", env), /手动复制/);
});

test("upsertTomlMcpServer 保留后续带注释区块与数组表，并拒绝行内冲突写法", () => {
	const raw = [
		"[mcp_servers.nota] # old",
		'command = "old"',
		"",
		"[mcp_servers.github] # user comment",
		'command = "gh"',
		"",
		"[[projects]]",
		'path = "D:/work"',
		"",
	].join("\n");
	const updated = upsertTomlMcpServer(raw, { command: "node", args: ["src/mcp.ts"] });
	assert.match(updated, /\[mcp_servers\.github\] # user comment\ncommand = "gh"/);
	assert.match(updated, /\[\[projects\]\]\npath = "D:\/work"/);
	assert.match(updated, /\[mcp_servers\.nota\]\ncommand = "node"/);
	assert.doesNotMatch(updated, /command = "old"/);

	const inlineConflict = '[mcp_servers]\nnota = { command = "old" }\n';
	assert.throws(() => upsertTomlMcpServer(inlineConflict, { command: "node", args: ["src/mcp.ts"] }), /重复键/);
});
