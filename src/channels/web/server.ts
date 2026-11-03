import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { Assistant } from "../../assistant.ts";
import type { Channel, ConfirmRequest, ReplyFooter } from "../../channel.ts";

export interface WebChannelOptions {
	assistant: Assistant;
	/** 访问口令。所有接口都要带，页面本身不含任何数据。 */
	token: string;
	host: string;
	port: number;
	/** 上云时通过域名访问，把域名加在这里。不在名单里的 Host 一律拒绝，防止 DNS 重绑定。 */
	allowedHosts?: string[];
}

export interface WebChannel extends Channel {
	/** 开始监听，返回实际端口。 */
	listen(): Promise<number>;
	/** 停止监听并断开页面。不会结束助理的对话。 */
	close(): Promise<void>;
}

type HistoryEntry =
	| { kind: "user"; text: string }
	| { kind: "assistant"; text: string; footer?: ReplyFooter }
	| { kind: "notice"; text: string };

interface PendingConfirm {
	id: string;
	request: ConfirmRequest;
	resolve: (answer: "approved" | "rejected") => void;
}

const PUBLIC_FILES: Record<string, { file: string; type: string }> = {
	"/": { file: "page.html", type: "text/html; charset=utf-8" },
	"/page.js": { file: "page.js", type: "text/javascript; charset=utf-8" },
	"/page.css": { file: "page.css", type: "text/css; charset=utf-8" },
};

// 页面不加载任何外部资源，模型的回答里就算有图片链接，也没法把数据带出去。
const SECURITY_HEADERS = {
	"Content-Security-Policy":
		"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	"X-Content-Type-Options": "nosniff",
	"X-Frame-Options": "DENY",
	"Referrer-Policy": "no-referrer",
	"Cache-Control": "no-store",
};

const MAX_BODY_BYTES = 256 * 1024;
const HISTORY_LIMIT = 200;
const KEEPALIVE_MS = 25_000;

/** 网页渠道：一个只有几个接口的小服务器。回复通过一条一直开着的响应流推给页面。 */
export function createWebChannel(options: WebChannelOptions): WebChannel {
	const history: HistoryEntry[] = [];
	const clients = new Set<ServerResponse>();
	const confirms = new Map<string, PendingConfirm>();
	let currentReply: string | undefined;
	// 一次处理一句话，后来的排队。
	let queue: Promise<unknown> = Promise.resolve();
	let server: Server | undefined;
	let keepalive: NodeJS.Timeout | undefined;
	let actualPort = options.port;

	const broadcast = (event: object) => {
		const line = `${JSON.stringify(event)}\n`;
		for (const client of clients) client.write(line);
	};

	const remember = (entry: HistoryEntry) => {
		history.push(entry);
		if (history.length > HISTORY_LIMIT) history.shift();
	};

	const enqueue = (task: () => Promise<void>) => {
		queue = queue.then(task).catch((error) => {
			console.warn(`[网页] 处理失败：${error instanceof Error ? error.message : String(error)}`);
		});
		return queue;
	};

	const channel: WebChannel = {
		beginReply() {
			currentReply = "";
			let started = false;
			return {
				write(text) {
					if (!text) return;
					if (!started) broadcast({ type: "reply-start" });
					started = true;
					currentReply = (currentReply ?? "") + text;
					broadcast({ type: "reply-delta", text });
				},
				async end(footer) {
					const text = currentReply ?? "";
					currentReply = undefined;
					if (!started) return;
					remember({ kind: "assistant", text, footer });
					broadcast({ type: "reply-end", footer });
				},
			};
		},

		async send(text) {
			remember({ kind: "notice", text });
			broadcast({ type: "notice", text });
		},

		confirm(request, signal) {
			return new Promise((resolve) => {
				const id = randomUUID();
				const finish = (answer: "approved" | "rejected") => {
					confirms.delete(id);
					broadcast({ type: "confirm-closed", id });
					resolve(answer);
				};
				confirms.set(id, { id, request, resolve: finish });
				broadcast({ type: "confirm", id, request });
				signal.addEventListener("abort", () => finish("rejected"));
			});
		},

		listen() {
			return new Promise((resolve, reject) => {
				server = createServer((req, res) => {
					handle(req, res).catch((error) => {
						console.warn(`[网页] 请求出错：${error instanceof Error ? error.message : String(error)}`);
						if (!res.headersSent) respond(res, 500, { error: "服务器出错" });
						else res.end();
					});
				});
				server.once("error", reject);
				server.listen(options.port, options.host, () => {
					const address = server?.address();
					if (address && typeof address === "object") actualPort = address.port;
					keepalive = setInterval(() => broadcast({ type: "ping" }), KEEPALIVE_MS);
					keepalive.unref();
					resolve(actualPort);
				});
			});
		},

		close() {
			return new Promise((resolve) => {
				if (keepalive) clearInterval(keepalive);
				for (const client of clients) client.end();
				clients.clear();
				for (const confirm of [...confirms.values()]) confirm.resolve("rejected");
				if (!server) return resolve();
				server.close(() => resolve());
				server.closeAllConnections();
			});
		},
	};

	const handle = async (req: IncomingMessage, res: ServerResponse) => {
		for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);

		if (!isAllowedHost(req.headers.host, actualPort, options.allowedHosts)) return respond(res, 403, { error: "不允许的访问地址" });

		const path = new URL(req.url ?? "/", "http://localhost").pathname;
		// 给容器的健康检查用，不含任何数据。
		if (req.method === "GET" && path === "/health") return respond(res, 200, { ok: true });
		const file = PUBLIC_FILES[path];
		if (req.method === "GET" && file) {
			res.writeHead(200, { "Content-Type": file.type });
			res.end(await readFile(join(import.meta.dirname, file.file)));
			return;
		}

		if (!isSameOrigin(req)) return respond(res, 403, { error: "不允许跨站访问" });
		if (!hasValidToken(req, options.token)) return respond(res, 401, { error: "口令不对" });

		if (req.method === "GET" && path === "/events") return openEventStream(res);

		if (req.method === "POST") {
			if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
				return respond(res, 415, { error: "只接受 JSON" });
			}
			const body = await readJsonBody(req);
			if (body === undefined) return respond(res, 400, { error: "内容不对" });
			if (path === "/message") return handleMessage(res, body);
			if (path === "/confirm") return handleConfirm(res, body);
			if (path === "/forget") return handleForget(res, body);
		}
		respond(res, 404, { error: "没有这个接口" });
	};

	const openEventStream = (res: ServerResponse) => {
		res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "X-Accel-Buffering": "no" });
		// 刷新页面或断线重连后，把已有的内容补上。
		const snapshot = {
			type: "snapshot",
			history,
			currentReply,
			confirms: [...confirms.values()].map(({ id, request }) => ({ id, request })),
		};
		res.write(`${JSON.stringify(snapshot)}\n`);
		clients.add(res);
		res.on("close", () => clients.delete(res));
	};

	const handleMessage = (res: ServerResponse, body: Record<string, unknown>) => {
		const text = typeof body.text === "string" ? body.text.trim() : "";
		if (!text) return respond(res, 400, { error: "消息是空的" });
		remember({ kind: "user", text });
		broadcast({ type: "user", text });
		respond(res, 202, { ok: true });
		void enqueue(async () => {
			broadcast({ type: "busy", busy: true });
			try {
				await options.assistant.handleMessage(text, channel);
			} finally {
				broadcast({ type: "busy", busy: false });
			}
		});
	};

	const handleConfirm = (res: ServerResponse, body: Record<string, unknown>) => {
		const pending = typeof body.id === "string" ? confirms.get(body.id) : undefined;
		if (!pending) return respond(res, 404, { error: "这个确认已经结束了" });
		pending.resolve(body.approved === true ? "approved" : "rejected");
		respond(res, 200, { ok: true });
	};

	const handleForget = (res: ServerResponse, body: Record<string, unknown>) => {
		if (typeof body.id !== "string" || !/^m\d+$/.test(body.id)) return respond(res, 400, { error: "记忆编号不对" });
		const id = body.id;
		respond(res, 202, { ok: true });
		void enqueue(() => options.assistant.forgetMemory(id, channel));
	};

	return channel;
}

function respond(res: ServerResponse, status: number, body: object) {
	res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
	res.end(JSON.stringify(body));
}

// 恶意网站可以让域名解析到 127.0.0.1 来绕过浏览器的同源限制，所以要检查 Host。
function isAllowedHost(host: string | undefined, port: number, allowed: string[] = []): boolean {
	if (!host) return false;
	return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, ...allowed].includes(host.toLowerCase());
}

// 浏览器发起的跨站请求一定带这些头，挡住别的网站偷偷调用接口。
function isSameOrigin(req: IncomingMessage): boolean {
	const site = req.headers["sec-fetch-site"];
	if (site && site !== "same-origin" && site !== "none") return false;
	const origin = req.headers.origin;
	if (!origin) return true;
	try {
		return new URL(origin).host === req.headers.host;
	} catch {
		return false;
	}
}

function hasValidToken(req: IncomingMessage, token: string): boolean {
	const given = Buffer.from(req.headers.authorization ?? "");
	const expected = Buffer.from(`Bearer ${token}`);
	return given.length === expected.length && timingSafeEqual(given, expected);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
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
