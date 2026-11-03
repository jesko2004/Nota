import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { watchQuitKeys } from "../channels/web/quit-keys.ts";
import { createWebChannel } from "../channels/web/server.ts";
import { type Plugin, QUIT_NOTICE } from "./api.ts";

const TOKEN_FILE = ".web-token";

/** 网页渠道：npm run web，服务器上也用它。 */
export const webPlugin: Plugin = {
	id: "web",
	register(api) {
		const { host, port, token: configuredToken, allowedHosts, openBrowser: shouldOpenBrowser } = api.context.config.web;
		api.registerChannel({
			id: "web",
			async start({ assistant, modelName, quit }) {
				const token = configuredToken ?? (await readOrCreateToken());
				const channel = createWebChannel({ assistant, token, host, port, allowedHosts });
				// 0.0.0.0 是监听所有地址，不是能打开的地址。
				const linkHost = host === "::1" ? "[::1]" : host === "0.0.0.0" ? "127.0.0.1" : host;

				try {
					const actualPort = await channel.listen();
					const url = `http://${linkHost}:${actualPort}/#token=${token}`;
					console.log(`已连接 ${modelName}。`);
					// 口令是自己设的就不打印：服务器上的日志可能被别人看到。
					console.log(`网页地址：${configuredToken ? `http://${linkHost}:${actualPort}/` : url}`);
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

				watchQuitKeys(process.stdin, () => quit(QUIT_NOTICE));
				return { stop: () => channel.close() };
			},
		});
	},
};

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
