import { join, resolve } from "node:path";

const appDir = resolve(import.meta.dirname, "..");
try {
	process.loadEnvFile(join(appDir, ".env"));
} catch {}

const { CLIENT_IDS, connectClient, detectClients } = await import("./memory/connect.ts");
type ClientId = (typeof CLIENT_IDS)[number];

// 命令行一键接入入口：npm run connect [-- claude-code|codex|cursor|claude-desktop|antigravity|--all]
const args = process.argv.slice(2);
const clients = await detectClients();

if (args.length === 0) {
	console.log("Nota 跨 AI 记忆接入状态：\n");
	for (const client of clients) {
		const state = client.connected
			? "已接入"
			: client.installed
				? "已检测到，可一键接入"
				: client.canAutoConnect
					? "未检测到，可预先写入"
					: "手动复制";
		console.log(`- ${client.name} (${client.id}): ${state}`);
		if (client.configPath) console.log(`  配置路径：${client.configPath}`);
		if (client.command) console.log(`  CLI 命令：${client.command}`);
	}
	console.log("\n用法：");
	console.log("  npm run connect -- claude-code   # 一键接入 Claude Code");
	console.log("  npm run connect -- codex         # 一键接入 Codex");
	console.log("  npm run connect -- --all         # 一键接入所有已检测到的客户端");
	process.exit(0);
}

const targets: ClientId[] = args.includes("--all")
	? clients.filter((client) => client.installed && client.canAutoConnect).map((client) => client.id)
	: args.filter((arg): arg is ClientId => CLIENT_IDS.includes(arg as ClientId));

if (targets.length === 0) {
	console.error(
		args.includes("--all")
			? "没有检测到已安装且支持自动写入的客户端。可以指定具体客户端名（如 npm run connect -- claude-code），或在网页工作台点击“接入 AI”复制配置。"
			: `不认识的客户端名。可用选项：${CLIENT_IDS.filter((id) => id !== "cherry-studio").join(", ")} 或 --all`,
	);
	process.exit(1);
}

for (const id of targets) {
	const result = await connectClient(id);
	console.log(result.message);
}
