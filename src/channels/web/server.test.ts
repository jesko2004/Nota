import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { Assistant } from "../../assistant.ts";
import type { Channel } from "../../channel.ts";
import { createWebChannel, type WebChannel } from "./server.ts";

const TOKEN = "test-token-for-web-channel";

let channel: WebChannel;
let base: string;
let port: number;
let onMessage: (text: string, channel: Channel) => Promise<void>;
let forgotten: string[];
let streams: AbortController[];

const assistant: Assistant = {
	handleMessage: (text, target) => onMessage(text, target),
	async forgetMemory(id) {
		forgotten.push(id);
	},
	ledger: async () => ({ memories: [], entries: [] }),
	timeline: async (topic) => (topic ? { events: [] } : { groups: [] }),
	async undoChange(sha) {
		if (sha === "f".repeat(40)) throw new Error("这次修改已经撤销过了");
		return `已撤销：${sha.slice(0, 7)}`;
	},
	invalidateMemory: async (id) => `已作废：${id}`,
	exclusive: (task) => task(),
	async close() {},
};

const auth = { Authorization: `Bearer ${TOKEN}` };

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
	return fetch(`${base}${path}`, {
		method: "POST",
		headers: { ...auth, "Content-Type": "application/json", ...headers },
		body: JSON.stringify(body),
	});
}

/** 打开消息流，返回一个不断收集事件的读取器。 */
async function openEvents() {
	const controller = new AbortController();
	streams.push(controller);
	const response = await fetch(`${base}/events`, { headers: auth, signal: controller.signal });
	assert.equal(response.status, 200);
	const events: Record<string, unknown>[] = [];
	const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
	assert.ok(reader);
	let buffer = "";
	const pump = (async () => {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return;
			buffer += value;
			const lines = buffer.split("\n");
			buffer = lines.pop() ?? "";
			for (const line of lines) if (line) events.push(JSON.parse(line));
		}
	})().catch(() => undefined);
	const waitFor = async (type: string, count = 1) => {
		for (let i = 0; i < 200; i++) {
			const found = events.filter((event) => event.type === type);
			if (found.length >= count) return found[count - 1];
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		assert.fail(`等不到事件 ${type}：${JSON.stringify(events)}`);
	};
	return { events, waitFor, pump };
}

/** fetch 不让改 Host，要测 Host 检查得用底层请求。 */
function rawGet(headers: Record<string, string>): Promise<number> {
	return new Promise((resolve, reject) => {
		const req = request({ host: "127.0.0.1", port, path: "/events", headers }, (res) => {
			res.resume();
			resolve(res.statusCode ?? 0);
		});
		req.on("error", reject);
		req.end();
	});
}

beforeEach(async () => {
	onMessage = async () => undefined;
	forgotten = [];
	streams = [];
	channel = createWebChannel({ assistant, token: TOKEN, host: "127.0.0.1", port: 0 });
	port = await channel.listen();
	base = `http://127.0.0.1:${port}`;
});

afterEach(async () => {
	for (const stream of streams) stream.abort();
	await channel.close();
});

test("页面不用口令就能打开，但不含数据，并且带安全响应头", async () => {
	const response = await fetch(`${base}/`);
	assert.equal(response.status, 200);
	assert.match(await response.text(), /<title>助理<\/title>/);
	const csp = response.headers.get("content-security-policy") ?? "";
	assert.match(csp, /default-src 'none'/);
	assert.match(csp, /frame-ancestors 'none'/);
	assert.doesNotMatch(csp, /unsafe/);
	assert.equal(response.headers.get("x-frame-options"), "DENY");
});

test("健康检查不用口令，也不含数据", async () => {
	const response = await fetch(`${base}/health`);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { ok: true });
});

test("页面脚本和样式能取到，其他路径取不到", async () => {
	assert.equal((await fetch(`${base}/page.js`)).status, 200);
	assert.equal((await fetch(`${base}/page.css`)).status, 200);
	assert.equal((await fetch(`${base}/server.ts`, { headers: auth })).status, 404);
	assert.equal((await fetch(`${base}/..%2f..%2f.env`, { headers: auth })).status, 404);
});

test("页面脚本不把内容当 HTML 处理，防止回答里的脚本被执行", async () => {
	const source = await readFile(join(import.meta.dirname, "page.js"), "utf8");
	assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
});

test("没有口令或口令不对，接口都不能用", async () => {
	assert.equal((await fetch(`${base}/events`)).status, 401);
	assert.equal((await fetch(`${base}/events`, { headers: { Authorization: "Bearer wrong" } })).status, 401);
	assert.equal((await post("/message", { text: "你好" }, { Authorization: "" })).status, 401);
});

test("拒绝别的网站发来的请求，即使带着口令", async () => {
	assert.equal((await post("/message", { text: "你好" }, { Origin: "https://evil.example" })).status, 403);
	assert.equal((await post("/message", { text: "你好" }, { "Sec-Fetch-Site": "cross-site" })).status, 403);
	assert.equal((await post("/message", { text: "你好" }, { Origin: base })).status, 202);
});

test("拒绝不认识的 Host，防止 DNS 重绑定；名单里的放行", async () => {
	assert.equal(await rawGet({ Host: "evil.example", ...auth }), 403);
	assert.equal(await rawGet({ Host: `localhost:${port}`, Authorization: "" }), 401);
});

test("上云后用地址访问：只放行名单里的 Host", async () => {
	const remote = createWebChannel({ assistant, token: TOKEN, host: "127.0.0.1", port: 0, allowedHosts: ["100.64.0.1:8765"] });
	const remotePort = await remote.listen();
	const status = (host: string) =>
		new Promise<number>((resolve, reject) => {
			const req = request({ host: "127.0.0.1", port: remotePort, path: "/health", headers: { Host: host } }, (res) => {
				res.resume();
				resolve(res.statusCode ?? 0);
			});
			req.on("error", reject);
			req.end();
		});
	assert.equal(await status("100.64.0.1:8765"), 200);
	assert.equal(await status("100.64.0.2:8765"), 403);
	await remote.close();
});

test("只接受 JSON，普通表单发不进来；内容太大或不合法都拒绝", async () => {
	const form = await fetch(`${base}/message`, {
		method: "POST",
		headers: { ...auth, "Content-Type": "text/plain" },
		body: '{"text":"你好"}',
	});
	assert.equal(form.status, 415);
	assert.equal((await post("/message", { text: "长".repeat(300_000) })).status, 400);
	assert.equal((await post("/message", { text: "  " })).status, 400);
	assert.equal((await post("/message", [])).status, 400);
	assert.equal((await post("/nothing", {})).status, 404);
});

test("回复一段段推给页面，结束时带上依据", async () => {
	onMessage = async (_text, target) => {
		const reply = target.beginReply();
		reply.write("你");
		reply.write("好");
		await reply.end({ text: "依据：喜欢喝茶", citations: [{ label: "喜欢喝茶", memoryId: "m001" }] });
	};
	const stream = await openEvents();
	await stream.waitFor("snapshot");
	assert.equal((await post("/message", { text: "你好" })).status, 202);

	const end = await stream.waitFor("reply-end");
	assert.deepEqual(end.footer, { text: "依据：喜欢喝茶", citations: [{ label: "喜欢喝茶", memoryId: "m001" }] });
	assert.deepEqual(
		stream.events.filter((event) => event.type !== "ping").map((event) => event.type),
		["snapshot", "user", "busy", "reply-start", "reply-delta", "reply-delta", "reply-end", "busy"],
	);
});

test("没有文字的回复不显示空气泡", async () => {
	onMessage = async (_text, target) => {
		await target.beginReply().end();
		await target.send("只有通知");
	};
	const stream = await openEvents();
	await post("/message", { text: "你好" });
	await stream.waitFor("notice");
	assert.equal(
		stream.events.some((event) => event.type === "reply-end" || event.type === "reply-start"),
		false,
	);
});

test("消息按顺序一句句处理", async () => {
	const order: string[] = [];
	let release = () => {};
	const first = new Promise<void>((resolve) => {
		release = resolve;
	});
	onMessage = async (text) => {
		order.push(`开始 ${text}`);
		if (text === "第一句") await first;
		order.push(`结束 ${text}`);
	};
	await post("/message", { text: "第一句" });
	await post("/message", { text: "第二句" });
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(order, ["开始 第一句"]);
	release();
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(order, ["开始 第一句", "结束 第一句", "开始 第二句", "结束 第二句"]);
});

test("处理出错不影响后面的消息", async (t) => {
	t.mock.method(console, "warn", () => undefined);
	let calls = 0;
	onMessage = async () => {
		calls++;
		if (calls === 1) throw new Error("坏了");
	};
	await post("/message", { text: "第一句" });
	await post("/message", { text: "第二句" });
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(calls, 2);
});

test("确认：点同意或拒绝都传回去，按钮随后收起", async () => {
	const stream = await openEvents();
	for (const [approved, expected] of [
		[true, "approved"],
		[false, "rejected"],
	] as const) {
		const answer = channel.confirm({ question: "要执行吗？", details: ["参数：{}"] }, new AbortController().signal);
		const asked = await stream.waitFor("confirm", approved ? 1 : 2);
		assert.deepEqual(asked.request, { question: "要执行吗？", details: ["参数：{}"] });
		assert.equal((await post("/confirm", { id: asked.id, approved })).status, 200);
		assert.equal(await answer, expected);
		await stream.waitFor("confirm-closed", approved ? 1 : 2);
	}
});

test("确认：只有明确点同意才算；过期或不存在的回答无效", async () => {
	const stream = await openEvents();
	const answer = channel.confirm({ question: "好吗？" }, new AbortController().signal);
	const asked = await stream.waitFor("confirm");
	assert.equal((await post("/confirm", { id: "不存在", approved: true })).status, 404);
	await post("/confirm", { id: asked.id, approved: "true" });
	assert.equal(await answer, "rejected");
	assert.equal((await post("/confirm", { id: asked.id, approved: true })).status, 404);
});

test("确认超时后按钮收起", async () => {
	const stream = await openEvents();
	const controller = new AbortController();
	const answer = channel.confirm({ question: "好吗？" }, controller.signal);
	await stream.waitFor("confirm");
	controller.abort();
	assert.equal(await answer, "rejected");
	await stream.waitFor("confirm-closed");
});

test("刷新页面后补上聊天记录、正在生成的回答和没答的确认", async () => {
	let release = () => {};
	const hold = new Promise<void>((resolve) => {
		release = resolve;
	});
	onMessage = async (_text, target) => {
		await target.send("一条通知");
		const reply = target.beginReply();
		reply.write("回答到一半");
		await hold;
		await reply.end();
	};
	await post("/message", { text: "你好" });
	await new Promise((resolve) => setTimeout(resolve, 20));
	void channel.confirm({ question: "好吗？" }, new AbortController().signal);

	const stream = await openEvents();
	const snapshot = await stream.waitFor("snapshot");
	assert.deepEqual(snapshot.history, [
		{ kind: "user", text: "你好" },
		{ kind: "notice", text: "一条通知" },
	]);
	assert.equal(snapshot.currentReply, "回答到一半");
	assert.equal((snapshot.confirms as unknown[]).length, 1);
	release();
});

test("作废按钮：编号格式不对不处理，对的交给助理", async () => {
	assert.equal((await post("/forget", { id: "../../etc" })).status, 400);
	assert.equal((await post("/forget", { id: "m001" })).status, 202);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(forgotten, ["m001"]);
});

test("关闭时没答的确认算拒绝", async () => {
	const answer = channel.confirm({ question: "好吗？" }, new AbortController().signal);
	await channel.close();
	assert.equal(await answer, "rejected");
});

test("记忆账本接口：要口令；撤销和作废的结果返回给页面，也记进对话", async () => {
	const events = await openEvents();
	assert.equal((await fetch(`${base}/ledger`)).status, 401);
	assert.deepEqual(await (await fetch(`${base}/ledger`, { headers: auth })).json(), { memories: [], entries: [] });

	assert.equal((await post("/ledger/undo", { sha: "HEAD~1" })).status, 400);
	assert.equal((await post("/ledger/forget", { id: "../x" })).status, 400);

	const undone = await post("/ledger/undo", { sha: "a".repeat(40) });
	assert.equal(undone.status, 200);
	assert.deepEqual(await undone.json(), { ok: true, message: "已撤销：aaaaaaa" });
	const failed = await post("/ledger/undo", { sha: "f".repeat(40) });
	assert.equal(failed.status, 400);
	assert.deepEqual(await failed.json(), { error: "这次修改已经撤销过了" });
	assert.deepEqual(await (await post("/ledger/forget", { id: "m001" })).json(), { ok: true, message: "已作废：m001" });

	await events.waitFor("notice", 2);
	assert.deepEqual(
		events.events.filter((event) => event.type === "notice").map((event) => event.text),
		["（记忆账本）已撤销：aaaaaaa", "（记忆账本）已作废：m001"],
	);
});

test("图标和应用信息不用口令就能取到，安全规则允许本站的图片和应用信息", async () => {
	const manifest = await fetch(`${base}/manifest.webmanifest`);
	assert.equal(manifest.status, 200);
	assert.match(manifest.headers.get("content-type") ?? "", /^application\/manifest\+json/);
	assert.equal((await manifest.json()).short_name, "助理");
	const icon = await fetch(`${base}/icons/icon-192.png`);
	assert.equal(icon.status, 200);
	assert.equal(icon.headers.get("content-type"), "image/png");
	// PNG 文件的开头。
	assert.deepEqual([...new Uint8Array(await icon.arrayBuffer()).slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
	const csp = icon.headers.get("content-security-policy") ?? "";
	assert.match(csp, /img-src 'self'/);
	assert.match(csp, /manifest-src 'self'/);
	assert.match(csp, /default-src 'none'/);
});

test("偏好变化接口：要口令；带话题给时间线，不带话题给有过变化的几串", async () => {
	assert.equal((await fetch(`${base}/timeline?topic=茶`)).status, 401);
	assert.deepEqual(await (await fetch(`${base}/timeline?topic=${encodeURIComponent("茶")}`, { headers: auth })).json(), { events: [] });
	assert.deepEqual(await (await fetch(`${base}/timeline`, { headers: auth })).json(), { groups: [] });
});
