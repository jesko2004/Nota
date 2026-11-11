import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { ModelChoice } from "../../models.ts";
import { APP_ASSETS, hasValidToken, isAllowedHost, isSameOrigin, readJsonBody, respond, SECURITY_HEADERS } from "./http.ts";

export interface SetupInput {
	model: string;
	apiKey: string;
	name: string;
}

export interface SetupServerOptions {
	/** 和聊天页同一个口令，设置完直接进聊天页，不用再输。 */
	token: string;
	host: string;
	port: number;
	allowedHosts?: string[];
	choices: ModelChoice[];
	/** 默认选中的模型。 */
	current: string;
	/** 已有的名字，没有时为空。 */
	name: string;
	/** 试一下这个 key 并保存。有问题时返回要告诉用户的话，成功返回 undefined。 */
	submit(input: SetupInput): Promise<string | undefined>;
}

export interface SetupServer {
	listen(): Promise<number>;
	/** 用户设置成功后完成。 */
	done: Promise<void>;
	close(): Promise<void>;
}

const FILES: Record<string, { file: string; type: string }> = {
	"/": { file: "setup.html", type: "text/html; charset=utf-8" },
	"/setup.js": { file: "setup.js", type: "text/javascript; charset=utf-8" },
	"/page.css": { file: "page.css", type: "text/css; charset=utf-8" },
	...APP_ASSETS,
};

/** 第一次启动、还没有可用模型时的设置页：选模型、填 key 和名字。设置好之后由聊天页接替。 */
export function createSetupServer(options: SetupServerOptions): SetupServer {
	let server: Server | undefined;
	let actualPort = options.port;
	let busy = false;
	let finish: () => void = () => undefined;
	const done = new Promise<void>((resolve) => {
		finish = resolve;
	});

	const handle = async (req: IncomingMessage, res: ServerResponse) => {
		for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
		if (!isAllowedHost(req.headers.host, actualPort, options.allowedHosts)) return respond(res, 403, { error: "不允许的访问地址" });

		const path = new URL(req.url ?? "/", "http://localhost").pathname;
		// 设置页也算健康：容器在等用户设置，不是坏了。setup 让页面知道聊天页还没起来。
		if (req.method === "GET" && path === "/health") return respond(res, 200, { ok: true, setup: true });
		const file = FILES[path];
		if (req.method === "GET" && file) {
			res.writeHead(200, { "Content-Type": file.type });
			res.end(await readFile(join(import.meta.dirname, file.file)));
			return;
		}

		if (!isSameOrigin(req)) return respond(res, 403, { error: "不允许跨站访问" });
		if (!hasValidToken(req, options.token)) return respond(res, 401, { error: "口令不对" });

		if (path === "/setup" && req.method === "GET") {
			const choices = options.choices.map(({ spec, label, keyUrl, tested, overseas }) => ({ spec, label, keyUrl, tested, overseas }));
			return respond(res, 200, { choices, current: options.current, name: options.name });
		}
		if (path === "/setup" && req.method === "POST") {
			if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") return respond(res, 415, { error: "只接受 JSON" });
			const body = await readJsonBody(req);
			const input = body && parseInput(body, options.choices);
			if (typeof input === "string" || !input) return respond(res, 400, { error: input || "内容不对" });
			if (busy) return respond(res, 409, { error: "正在试上一个 key，请稍等" });
			busy = true;
			try {
				const problem = await options.submit(input);
				if (problem) return respond(res, 400, { error: problem });
				respond(res, 200, { ok: true });
				finish();
			} finally {
				busy = false;
			}
			return;
		}
		respond(res, 404, { error: "没有这个接口" });
	};

	return {
		done,
		listen() {
			return new Promise((resolve, reject) => {
				server = createServer((req, res) => {
					handle(req, res).catch(() => {
						if (!res.headersSent) respond(res, 500, { error: "出错了" });
						else res.end();
					});
				});
				server.once("error", reject);
				server.listen(options.port, options.host, () => {
					const address = server?.address();
					actualPort = typeof address === "object" && address ? address.port : options.port;
					resolve(actualPort);
				});
			});
		},
		close() {
			return new Promise((resolve) => {
				if (!server) return resolve();
				server.close(() => resolve());
				server.closeAllConnections();
			});
		},
	};
}

function parseInput(body: Record<string, unknown>, choices: ModelChoice[]): SetupInput | string {
	const model = typeof body.model === "string" ? body.model : "";
	const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (!choices.some((choice) => choice.spec === model)) return "请从列表里选一个模型";
	if (name.length > 20) return "名字最多 20 个字";
	return { model, apiKey, name };
}
