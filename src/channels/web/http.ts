import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

// 聊天页和设置页共用的安全检查。

// 页面不加载任何外部资源，模型的回答里就算有图片链接，也没法把数据带出去。
export const SECURITY_HEADERS = {
	"Content-Security-Policy":
		"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	"X-Content-Type-Options": "nosniff",
	"X-Frame-Options": "DENY",
	"Referrer-Policy": "no-referrer",
	"Cache-Control": "no-store",
};

// 图标和“添加到主屏幕”用的应用信息。不含任何数据，不用口令，浏览器取它们时也不会带口令。
export const APP_ASSETS: Record<string, { file: string; type: string }> = {
	"/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json; charset=utf-8" },
	"/icons/logo.svg": { file: "icons/logo.svg", type: "image/svg+xml" },
	"/icons/icon-32.png": { file: "icons/icon-32.png", type: "image/png" },
	"/icons/icon-180.png": { file: "icons/icon-180.png", type: "image/png" },
	"/icons/icon-192.png": { file: "icons/icon-192.png", type: "image/png" },
	"/icons/icon-512.png": { file: "icons/icon-512.png", type: "image/png" },
	"/icons/icon-maskable-512.png": { file: "icons/icon-maskable-512.png", type: "image/png" },
};

const MAX_BODY_BYTES = 512 * 1024;

export function respond(res: ServerResponse, status: number, body: object) {
	res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
	res.end(JSON.stringify(body));
}

// 恶意网站可以让域名解析到 127.0.0.1 来绕过浏览器的同源限制，所以要检查 Host。
export function isAllowedHost(host: string | undefined, port: number, allowed: string[] = []): boolean {
	if (!host) return false;
	const normalizedAllowed = allowed.map((entry) => entry.toLowerCase());
	return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, ...normalizedAllowed].includes(host.toLowerCase());
}

// 浏览器发起的跨站请求一定带这些头，挡住别的网站偷偷调用接口。
export function isSameOrigin(req: IncomingMessage): boolean {
	const site = req.headers["sec-fetch-site"];
	if (site && site !== "same-origin" && site !== "none") return false;
	const origin = req.headers.origin;
	if (!origin) return true;
	try {
		return new URL(origin).host.toLowerCase() === (req.headers.host ?? "").toLowerCase();
	} catch {
		return false;
	}
}

export function hasValidToken(req: IncomingMessage, token: string): boolean {
	const given = Buffer.from(req.headers.authorization ?? "");
	const expected = Buffer.from(`Bearer ${token}`);
	return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
	const chunks: Buffer[] = [];
	let size = 0;
	// 超长了也要读完再拒绝：中途断开连接，对方就收不到拒绝的原因。只有带对口令才走到这里。
	for await (const chunk of req) {
		size += (chunk as Buffer).length;
		if (size <= MAX_BODY_BYTES) chunks.push(chunk as Buffer);
	}
	if (size > MAX_BODY_BYTES) return undefined;
	try {
		const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
	} catch {
		return undefined;
	}
}
