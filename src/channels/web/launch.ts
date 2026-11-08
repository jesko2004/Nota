import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

// 聊天页和设置页共用：口令、网页地址、打开浏览器。

const TOKEN_FILE = ".web-token";

/** 口令存在文件里，这样重启后收藏的页面还能用。文件不进 Git。 */
export async function readOrCreateToken(): Promise<string> {
	const saved = await readFile(TOKEN_FILE, "utf8").catch(() => "");
	if (saved.trim()) return saved.trim();
	const created = randomBytes(32).toString("hex");
	await writeFile(TOKEN_FILE, created, { encoding: "utf8", mode: 0o600 });
	return created;
}

/** 0.0.0.0 是监听所有地址，不是能打开的地址。 */
export function linkHost(host: string): string {
	return host === "::1" ? "[::1]" : host === "0.0.0.0" ? "127.0.0.1" : host;
}

/** 带口令的地址，点开就能进。 */
export function pageUrl(host: string, port: number, token: string): string {
	return `http://${linkHost(host)}:${port}/#token=${token}`;
}

/** 日志里显示的地址。口令是自己设的就不带上：服务器上的日志可能被别人看到。 */
export function printableUrl(host: string, port: number, token: string, tokenConfigured: boolean): string {
	return tokenConfigured ? `http://${linkHost(host)}:${port}/` : pageUrl(host, port, token);
}

export function openBrowser(url: string) {
	const command =
		process.platform === "win32"
			? { file: "cmd", args: ["/c", "start", "", url] }
			: { file: process.platform === "darwin" ? "open" : "xdg-open", args: [url] };
	const child = spawn(command.file, command.args, { stdio: "ignore", detached: true, windowsHide: true });
	child.on("error", () => console.log("没能自动打开浏览器，请手动打开上面的网页地址。"));
	child.unref();
}
