import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

// 记忆的 MCP 服务入口，给别的 AI 应用用。配置写法见 docs/mcp.md。
// 标准输出只能写协议消息，任何提示都改写到标准错误，否则客户端会读乱。
console.log = console.error;
console.info = console.error;

// 客户端启动它时的工作目录不一定是 app 文件夹，.env 按程序所在位置找。
const appDir = resolve(import.meta.dirname, "..");
try {
	process.loadEnvFile(join(appDir, ".env"));
} catch {}

const { readFile } = await import("node:fs/promises");
const { ensureDataRepo } = await import("./init-data.ts");
const { createMemoryMcpServer } = await import("./memory/mcp-server.ts");
const { DATA_DIR, MEMORIES_DIR, PROFILE_PATH } = await import("./paths.ts");

await ensureDataRepo(DATA_DIR);
const version = JSON.parse(await readFile(join(appDir, "package.json"), "utf8")).version as string;
const server = createMemoryMcpServer({ memoriesDir: MEMORIES_DIR, profilePath: PROFILE_PATH, version });

// 一条处理完再处理下一条，写记忆的顺序和客户端发来的一致。
let queue: Promise<void> = Promise.resolve();
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
	if (!line.trim()) return;
	queue = queue.then(async () => {
		let message: unknown;
		try {
			message = JSON.parse(line);
		} catch {
			send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "不是有效的 JSON" } });
			return;
		}
		const reply = await server.handle(message).catch((error: unknown) => ({
			jsonrpc: "2.0",
			id: null,
			error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
		}));
		if (reply) send(reply);
	});
});
// 客户端关掉连接就退出，等手上的请求处理完。
lines.on("close", () => {
	void queue.then(() => process.exit(0));
});

function send(message: object) {
	process.stdout.write(`${JSON.stringify(message)}\n`);
}
