import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { startAssistant } from "./bootstrap.ts";
import { watchQuitKeys } from "./channels/web/quit-keys.ts";
import { createWebChannel } from "./channels/web/server.ts";

const TOKEN_FILE = ".web-token";
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "::1"];

// 下面几个设置可能写在 .env 里，要先读。startAssistant 还会读一次，没有影响。
try {
	process.loadEnvFile(".env");
} catch {}

const host = process.env.PA_WEB_HOST || "127.0.0.1";
const port = Number(process.env.PA_WEB_PORT || 8765);
const allowedHosts = (process.env.PA_WEB_ALLOWED_HOSTS || "").split(",").filter(Boolean);
const shouldOpenBrowser = process.env.PA_WEB_OPEN !== "0";

// 对外开放时口令必须自己设，不能用自动生成的默认值悄悄开放出去。
if (!LOOPBACK_HOSTS.includes(host) && !process.env.PA_WEB_TOKEN) {
	console.error(`要监听 ${host}，必须先设置 PA_WEB_TOKEN。`);
	process.exit(1);
}

// .env 里留空的设置读出来是空字符串，要当作没设。
const token = process.env.PA_WEB_TOKEN || (await readOrCreateToken());
const { assistant, modelName } = await startAssistant();
const channel = createWebChannel({ assistant, token, host, port, allowedHosts });
// 0.0.0.0 是监听所有地址，不是能打开的地址。
const linkHost = host === "::1" ? "[::1]" : host === "0.0.0.0" ? "127.0.0.1" : host;

try {
	const actualPort = await channel.listen();
	const url = `http://${linkHost}:${actualPort}/#token=${token}`;
	console.log(`已连接 ${modelName}。`);
	// 口令是自己设的就不打印：服务器上的日志可能被别人看到。
	console.log(`网页地址：${process.env.PA_WEB_TOKEN ? `http://${linkHost}:${actualPort}/` : url}`);
	// 在 Docker 里没有窗口可以按。
	if (process.stdin.isTTY) console.log("关闭助理：在这个窗口按 Ctrl+C 或 Q，会先整理这段对话的记忆。");
	if (shouldOpenBrowser) openBrowser(url);
} catch (error) {
	if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
	// 已经开着一个了：打开那个就好。两个助理同时写记忆会撞编号，所以不再启动第二个。
	console.log("助理已经在运行，直接打开网页。");
	if (shouldOpenBrowser) openBrowser(`http://${linkHost}:${port}/#token=${token}`);
	process.exit(0);
}

let shuttingDown = false;
async function shutdown() {
	if (shuttingDown) {
		console.log("不等了，直接退出。这段对话没有整理，原文还在。");
		process.exit(1);
	}
	shuttingDown = true;
	console.log("正在整理这段对话的记忆，请稍等。不想等的话再按一次。");
	await assistant.close();
	await channel.close();
	process.exit(0);
}
watchQuitKeys(process.stdin, () => void shutdown());
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => void shutdown());

// 口令存在文件里，这样重启后收藏的页面还能用。文件不进 Git。
async function readOrCreateToken(): Promise<string> {
	const saved = await readFile(TOKEN_FILE, "utf8").catch(() => "");
	if (saved.trim()) return saved.trim();
	const created = randomBytes(32).toString("hex");
	await writeFile(TOKEN_FILE, created, { encoding: "utf8", mode: 0o600 });
	return created;
}

function openBrowser(url: string) {
	const command =
		process.platform === "win32"
			? { file: "cmd", args: ["/c", "start", "", url] }
			: { file: process.platform === "darwin" ? "open" : "xdg-open", args: [url] };
	const child = spawn(command.file, command.args, { stdio: "ignore", detached: true, windowsHide: true });
	child.on("error", () => console.log("没能自动打开浏览器，请手动打开上面的网页地址。"));
	child.unref();
}
