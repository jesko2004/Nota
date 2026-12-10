import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { Assistant } from "../../assistant.ts";
import { answerFromText, type Channel, type ConfirmRequest, type ReplyFooter } from "../../channel.ts";
import { CLIENT_IDS, type ClientId, type ConnectEnv, connectClient, detectClients } from "../../memory/connect.ts";
import { type ImportEnv, type ImportItemInput, parsePastedMemories, scanAgentMemories } from "../../memory/import.ts";
import { MEMORY_TYPES, type MemoryType } from "../../memory/store.ts";
import type { WebSetupBridge } from "../../plugins/api.ts";
import { APP_ASSETS, hasValidToken, isAllowedHost, isSameOrigin, readJsonBody, respond, SECURITY_HEADERS } from "./http.ts";

export interface WebChannelOptions {
	assistant: Assistant;
	/** 访问口令。所有接口都要带，页面本身不含任何数据。 */
	token: string;
	host: string;
	port: number;
	/** 上云时通过域名访问，把域名加在这里。不在名单里的 Host 一律拒绝，防止 DNS 重绑定。 */
	allowedHosts?: string[];
	/** 可选的在线配置模型桥接，支持 0 key 启动后在工作台内按需填写 key。 */
	setup?: WebSetupBridge;
	/** 测试或自定义环境时可注入客户端配置路径。 */
	connectEnv?: ConnectEnv;
	/** 测试或自定义环境时可注入旧记忆扫描根目录。 */
	importEnv?: ImportEnv;
}

export interface WebChannel extends Channel {
	/** 开始监听，返回实际端口。 */
	listen(): Promise<number>;
	/** 停止监听并断开页面。不会结束助理的对话。 */
	close(): Promise<void>;
}

// incognito：不记模式下说的，关掉时从页面上清掉。
type HistoryEntry = (
	| { kind: "user"; text: string }
	| { kind: "assistant"; text: string; footer?: ReplyFooter }
	| { kind: "notice"; text: string }
) & { incognito?: true };

interface PendingConfirm {
	id: string;
	request: ConfirmRequest;
	resolve: (answer: "approved" | "rejected" | "dismissed") => void;
}

const PUBLIC_FILES: Record<string, { file: string; type: string }> = {
	"/": { file: "page.html", type: "text/html; charset=utf-8" },
	"/page.js": { file: "page.js", type: "text/javascript; charset=utf-8" },
	"/page.css": { file: "page.css", type: "text/css; charset=utf-8" },
	"/ledger.js": { file: "ledger.js", type: "text/javascript; charset=utf-8" },
	"/connect.js": { file: "connect.js", type: "text/javascript; charset=utf-8" },
	...APP_ASSETS,
};

const HISTORY_LIMIT = 200;
const KEEPALIVE_MS = 25_000;

/** 网页渠道：一个只有几个接口的小服务器。回复通过一条一直开着的响应流推给页面。 */
export function createWebChannel(options: WebChannelOptions): WebChannel {
	const history: HistoryEntry[] = [];
	const clients = new Set<ServerResponse>();
	const confirms = new Map<string, PendingConfirm>();
	let currentReply: string | undefined;
	// 正在回答时页面显示“停止”按钮。
	let answering = false;
	let incognito = options.assistant.isIncognito();
	// 一次处理一句话，后来的排队。
	let queue: Promise<unknown> = Promise.resolve();
	// 还在排队、没开始处理的操作数。
	let waiting = 0;
	let server: Server | undefined;
	let keepalive: NodeJS.Timeout | undefined;
	let actualPort = options.port;
	let setupBusy = false;

	const broadcast = (event: object) => {
		const line = `${JSON.stringify(event)}\n`;
		for (const client of clients) client.write(line);
	};

	const remember = (entry: HistoryEntry) => {
		history.push(incognito ? { ...entry, incognito: true } : entry);
		if (history.length > HISTORY_LIMIT) history.shift();
	};

	const enqueue = (task: () => Promise<void>) => {
		waiting++;
		queue = queue
			.then(() => {
				waiting--;
				return task();
			})
			.catch((error) => {
				console.warn(`[网页] 处理失败：${error instanceof Error ? error.message : String(error)}`);
			});
		return queue;
	};

	const channel: WebChannel = {
		beginReply() {
			currentReply = "";
			let started = false;
			answering = true;
			broadcast({ type: "answering", answering });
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
					answering = false;
					broadcast({ type: "answering", answering });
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
			// 用户还有话或指令在排队，说明已经接着做别的了：不再冒出新问题挡住它们，算没回答。
			if (waiting > 0) return Promise.resolve("dismissed");
			return new Promise((resolve) => {
				const id = randomUUID();
				const finish = (answer: "approved" | "rejected" | "dismissed") => {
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
		if (req.method === "GET" && path === "/ledger") return respond(res, 200, await options.assistant.ledger());
		if (req.method === "GET" && path === "/timeline") {
			const topic = (new URL(req.url ?? "/", "http://localhost").searchParams.get("topic") ?? "").slice(0, 100);
			return respond(res, 200, await options.assistant.timeline(topic));
		}
		if (req.method === "GET" && path === "/export") {
			res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "no-store" });
			res.end(await options.assistant.exportMemories());
			return;
		}
		if (req.method === "GET" && path === "/context") {
			res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
			res.end(await options.assistant.contextSnippet());
			return;
		}
		if (req.method === "GET" && path === "/connect/clients") {
			return respond(res, 200, { clients: await detectClients(options.connectEnv) });
		}
		if (req.method === "GET" && path === "/import/scan") {
			const { memories } = await options.assistant.ledger();
			return respond(res, 200, await scanAgentMemories(memories, options.importEnv));
		}
		if (req.method === "GET" && path === "/setup/options") {
			if (!options.setup) return respond(res, 404, { error: "当前不支持在线配置模型" });
			const info = await options.setup.options();
			const choices = info.choices.map(({ spec, label, keyUrl, tested, overseas }) => ({ spec, label, keyUrl, tested, overseas }));
			return respond(res, 200, {
				choices,
				current: info.current,
				name: info.name,
				chatReady: options.assistant.isChatReady(),
			});
		}

		if (req.method === "POST") {
			if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
				return respond(res, 415, { error: "只接受 JSON" });
			}
			const body = await readJsonBody(req);
			if (body === undefined) return respond(res, 400, { error: "内容不对" });
			if (path === "/message") return handleMessage(res, body);
			if (path === "/confirm") return handleConfirm(res, body);
			if (path === "/forget") return handleForget(res, body);
			// 不排队：回答正在进行，排队就要等它写完才停。没在回答时如果挂着确认卡片，也顺手收起。
			if (path === "/stop") {
				const stopped = await options.assistant.stop();
				if (!stopped && confirms.size > 0) dismissConfirms();
				return respond(res, 200, { stopped });
			}
			if (path === "/incognito") return handleIncognito(res, body);
			if (path === "/ledger/undo") {
				if (typeof body.sha !== "string" || !/^[0-9a-f]{40}$/.test(body.sha)) return respond(res, 400, { error: "修改编号不对" });
				const sha = body.sha;
				return handleLedgerAction(res, () => options.assistant.undoChange(sha));
			}
			if (path === "/ledger/forget") {
				if (typeof body.id !== "string" || !/^m\d+$/.test(body.id)) return respond(res, 400, { error: "记忆编号不对" });
				const id = body.id;
				return handleLedgerAction(res, () => options.assistant.invalidateMemory(id));
			}
			if (path === "/memory/add") {
				if (typeof body.content !== "string" || body.content.length > 500) return respond(res, 400, { error: "内容不对" });
				if (typeof body.type !== "string" || !MEMORY_TYPES.includes(body.type as MemoryType)) {
					return respond(res, 400, { error: "记忆类型不对" });
				}
				const { content, type } = body as { content: string; type: MemoryType };
				return handleLedgerAction(res, () => options.assistant.addMemory(content, type));
			}
			if (path === "/memory/edit") {
				if (typeof body.id !== "string" || !/^m\d+$/.test(body.id)) return respond(res, 400, { error: "记忆编号不对" });
				if (typeof body.content !== "string" || body.content.length > 500) return respond(res, 400, { error: "内容不对" });
				const { id, content } = body as { id: string; content: string };
				return handleLedgerAction(res, () => options.assistant.editMemory(id, content));
			}
			if (path === "/memory/review") {
				if (typeof body.id !== "string" || !/^m\d+$/.test(body.id)) return respond(res, 400, { error: "记忆编号不对" });
				if (typeof body.correct !== "boolean") return respond(res, 400, { error: "内容不对" });
				const { id, correct } = body as { id: string; correct: boolean };
				return handleLedgerAction(res, () => options.assistant.reviewMemory(id, correct));
			}
			if (path === "/connect/apply") {
				if (typeof body.id !== "string" || !CLIENT_IDS.includes(body.id as ClientId)) {
					return respond(res, 400, { error: "不认识这个 AI 客户端" });
				}
				try {
					const result = await connectClient(body.id as ClientId, options.connectEnv);
					const clientsList = await detectClients(options.connectEnv);
					return respond(res, 200, { ok: true, message: result.message, result, clients: clientsList });
				} catch (error) {
					return respond(res, 400, { error: error instanceof Error ? error.message : String(error) });
				}
			}
			if (path === "/import/parse") {
				if (typeof body.text !== "string" || !body.text.trim() || body.text.length > 128_000) {
					return respond(res, 400, { error: "请粘贴要解析的 Markdown 或 JSON 记忆内容" });
				}
				const sourceLabel = typeof body.sourceLabel === "string" ? body.sourceLabel : "手动导入";
				const { memories } = await options.assistant.ledger();
				return respond(res, 200, { candidates: parsePastedMemories(body.text, sourceLabel, memories) });
			}
			if (path === "/import/apply") {
				if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 50) {
					return respond(res, 400, { error: "请勾选 1 到 50 条要导入的记忆" });
				}
				const items: ImportItemInput[] = [];
				for (const raw of body.items) {
					if (!raw || typeof raw !== "object" || Array.isArray(raw)) return respond(res, 400, { error: "导入条目格式不对" });
					const entry = raw as Record<string, unknown>;
					if (typeof entry.content !== "string" || entry.content.length > 500) return respond(res, 400, { error: "记忆内容不对" });
					if (typeof entry.type !== "string" || !MEMORY_TYPES.includes(entry.type as MemoryType)) {
						return respond(res, 400, { error: "记忆类型不对" });
					}
					const sourceLabel = typeof entry.sourceLabel === "string" ? entry.sourceLabel : "外部 AI";
					items.push({ content: entry.content, type: entry.type as MemoryType, sourceLabel });
				}
				dismissConfirms();
				try {
					const result = await options.assistant.importMemories(items);
					if (result.added > 0) await channel.send(`（导入记忆）${result.message}`);
					return respond(res, 200, { ok: true, ...result });
				} catch (error) {
					return respond(res, 400, { error: error instanceof Error ? error.message : String(error) });
				}
			}
			if (path === "/setup") return handleSetup(res, body);
		}
		respond(res, 404, { error: "没有这个接口" });
	};

	const snapshot = () => ({
		type: "snapshot",
		history,
		currentReply,
		answering,
		incognito,
		chatReady: options.assistant.isChatReady(),
		confirms: [...confirms.values()].map(({ id, request }) => ({ id, request })),
	});

	const openEventStream = (res: ServerResponse) => {
		res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "X-Accel-Buffering": "no" });
		// 刷新页面或断线重连后，把已有的内容补上。
		res.write(`${JSON.stringify(snapshot())}\n`);
		clients.add(res);
		res.on("close", () => clients.delete(res));
	};

	/**
	 * 用户没回答问题就接着做别的：问题收起，算没回答。
	 * 不收起的话，后面的话、指令和开关都会排在这个问题后面干等，看起来像点了没反应。
	 */
	const dismissConfirms = () => {
		for (const confirm of [...confirms.values()]) confirm.resolve("dismissed");
	};

	// 开关不记模式。排队做：正在回答时要等这句答完，换会话不能打断它。
	const enqueueIncognito = (mode: boolean | "toggle", notifyNoChange = false) => {
		void enqueue(async () => {
			broadcast({ type: "busy", busy: true });
			try {
				const on = mode === "toggle" ? !incognito : mode;
				if (on === incognito) {
					if (notifyNoChange) await channel.send(on ? "不记模式已经开着。" : "不记模式本来就没开。");
					return;
				}
				if (on) {
					await options.assistant.setIncognito(true, channel);
					incognito = true;
				} else {
					// 先从页面上清掉不记模式下说的，再关：关掉时的提示要留在页面上。
					incognito = false;
					for (let i = history.length - 1; i >= 0; i--) if (history[i].incognito) history.splice(i, 1);
					broadcast(snapshot());
					await options.assistant.setIncognito(false, channel);
				}
			} finally {
				broadcast({ type: "incognito", on: incognito });
				broadcast({ type: "busy", busy: false });
			}
		});
	};

	const handleIncognito = (res: ServerResponse, body: Record<string, unknown>) => {
		if (typeof body.on !== "boolean") return respond(res, 400, { error: "内容不对" });
		if (!options.assistant.isChatReady()) return respond(res, 400, { error: "当前处于记忆底座模式，配置模型 key 后即可使用不记模式" });
		dismissConfirms();
		respond(res, 202, { ok: true });
		enqueueIncognito(body.on);
	};

	const handleMessage = async (res: ServerResponse, body: Record<string, unknown>) => {
		const text = typeof body.text === "string" ? body.text.trim() : "";
		if (!text) return respond(res, 400, { error: "消息是空的" });
		// /stop 不排队，正在回答或等着确认时立刻生效。
		if (text === "/stop") {
			const stopped = await options.assistant.stop();
			const hadConfirms = confirms.size > 0;
			if (!stopped && hadConfirms) dismissConfirms();
			respond(res, 202, { ok: true });
			if (!stopped) await channel.send(hadConfirms ? "（已收起）" : "现在没有正在写的回答。");
			return;
		}
		remember({ kind: "user", text });
		broadcast({ type: "user", text });
		respond(res, 202, { ok: true });
		// 有问题在等回答时，打“同意”“拒绝”这类短回答就是回答它，键盘就能完成。别的话照常处理，问题收起。
		const [waiting] = confirms.values();
		const answer = waiting && answerFromText(text, waiting.request.labels);
		if (waiting && answer) {
			waiting.resolve(answer);
			return;
		}
		dismissConfirms();
		// /incognito 需要网页渠道同步清掉页面上的不记对话并广播状态。
		if (text === "/incognito" || text.startsWith("/incognito ")) {
			if (!options.assistant.isChatReady()) {
				void enqueue(() => channel.send("当前处于记忆底座模式，配置模型 key 后即可使用不记模式。"));
				return;
			}
			const arg = text.slice("/incognito".length).trim().toLowerCase();
			if (!arg) return enqueueIncognito("toggle", true);
			if (arg === "on" || arg === "开") return enqueueIncognito(true, true);
			if (arg === "off" || arg === "关") return enqueueIncognito(false, true);
			void enqueue(() => channel.send("用法：/incognito（切换）、/incognito on 或 /incognito off。"));
			return;
		}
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

	// 账本页面上已经问过用户了，这里直接做。结果也记进对话，回到聊天时能看到。
	const handleLedgerAction = async (res: ServerResponse, action: () => Promise<string>) => {
		dismissConfirms();
		try {
			const message = await action();
			await channel.send(`（记忆账本）${message}`);
			respond(res, 200, { ok: true, message });
		} catch (error) {
			respond(res, 400, { error: error instanceof Error ? error.message : String(error) });
		}
	};

	const handleForget = (res: ServerResponse, body: Record<string, unknown>) => {
		if (typeof body.id !== "string" || !/^m\d+$/.test(body.id)) return respond(res, 400, { error: "记忆编号不对" });
		const id = body.id;
		dismissConfirms();
		respond(res, 202, { ok: true });
		void enqueue(() => options.assistant.forgetMemory(id, channel));
	};

	const handleSetup = async (res: ServerResponse, body: Record<string, unknown>) => {
		if (!options.setup) return respond(res, 404, { error: "当前不支持在线配置模型" });
		const info = await options.setup.options();
		const model = typeof body.model === "string" ? body.model : "";
		const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
		const name = typeof body.name === "string" ? body.name.trim() : "";
		if (!info.choices.some((choice) => choice.spec === model)) return respond(res, 400, { error: "请从列表里选一个模型" });
		if (name.length > 20) return respond(res, 400, { error: "名字最多 20 个字" });
		if (setupBusy) return respond(res, 409, { error: "正在试上一个 key，请稍等" });
		setupBusy = true;
		try {
			const problem = await options.setup.submit({ model, apiKey, name });
			if (problem) return respond(res, 400, { error: problem });
			const ready = options.assistant.isChatReady();
			broadcast({ type: "chat-ready", ready });
			await channel.send("模型已配置好，现在可以直接在这里对话了。");
			return respond(res, 200, { ok: true, chatReady: ready });
		} finally {
			setupBusy = false;
		}
	};

	return channel;
}
