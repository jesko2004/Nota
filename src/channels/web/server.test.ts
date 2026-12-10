import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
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
let fakeIncognito = false;
let fakeCanStop = true;
let fakeChatReady = true;

const assistant: Assistant = {
	isChatReady: () => fakeChatReady,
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
	addMemory: async (content, type) => `已记住：${content}（${type}）`,
	importMemories: async (items) => ({ added: items.length, skipped: 0, message: `已导入 ${items.length} 条记忆。` }),
	stop: async () => fakeCanStop,
	async setIncognito(on, target) {
		fakeIncognito = on;
		await target.send(on ? "不记模式已打开" : "不记模式已关掉");
	},
	isIncognito: () => fakeIncognito,
	editMemory: async (id, content) => `已改：${id} ${content}`,
	reviewMemory: async (id, correct) => `${id} ${correct ? "对" : "不对"}`,
	exportMemories: async () => "# 小明 的记忆",
	contextSnippet: async () => "称呼：小明\n- [偏好] 不吃香菜",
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
	fakeIncognito = false;
	fakeCanStop = true;
	fakeChatReady = true;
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
	assert.match(await response.text(), /<title>Nota<\/title>/);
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
	for (const file of ["page.js", "ledger.js", "connect.js"]) {
		const source = await readFile(join(import.meta.dirname, file), "utf8");
		assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
	}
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
		["snapshot", "user", "busy", "answering", "reply-start", "reply-delta", "reply-delta", "answering", "reply-end", "busy"],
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
	assert.equal((await manifest.json()).short_name, "Nota");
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

test("回答期间告诉页面可以停止；停止不用排队，回答写到一半也能停", async () => {
	const { waitFor, events } = await openEvents();
	let release: () => void = () => undefined;
	onMessage = async (_text, target) => {
		const reply = target.beginReply();
		reply.write("写到一半");
		await new Promise<void>((resolve) => {
			release = resolve;
		});
		await reply.end();
	};
	await post("/message", { text: "讲个长故事" });
	assert.deepEqual(await waitFor("answering"), { type: "answering", answering: true });

	// 刷新页面也知道正在回答。
	const again = await openEvents();
	assert.equal((await again.waitFor("snapshot")).answering, true);

	const response = await post("/stop", {});
	assert.deepEqual(await response.json(), { stopped: true });
	release();
	assert.deepEqual(await waitFor("answering", 2), { type: "answering", answering: false });
	assert.ok(events.some((event) => event.type === "reply-end"));
});

test("不记模式：开着时说的话，关掉后从页面上清掉，开关的提示留着", async () => {
	const { waitFor } = await openEvents();
	onMessage = async (text, target) => {
		const reply = target.beginReply();
		reply.write(`回答：${text}`);
		await reply.end();
	};
	await post("/message", { text: "记着这句" });
	await waitFor("reply-end");

	await post("/incognito", { on: true });
	assert.deepEqual(await waitFor("incognito"), { type: "incognito", on: true });
	await post("/message", { text: "悄悄话" });
	await waitFor("reply-end", 2);
	const during = await openEvents();
	const open = await during.waitFor("snapshot");
	assert.equal(open.incognito, true);

	await post("/incognito", { on: false });
	assert.deepEqual(await waitFor("incognito", 2), { type: "incognito", on: false });
	const after = await openEvents();
	const texts = ((await after.waitFor("snapshot")).history as { text: string }[]).map((entry) => entry.text);
	assert.deepEqual(texts, ["记着这句", "回答：记着这句", "不记模式已打开", "不记模式已关掉"]);
	assert.equal(fakeIncognito, false);
});

test("不记模式的开关只接受是或否", async () => {
	assert.equal((await post("/incognito", { on: "yes" })).status, 400);
});

test("“关于我”里改一条、核实推断，结果记进对话；参数不对的拒绝", async () => {
	const { waitFor } = await openEvents();
	const edited = await post("/memory/edit", { id: "m001", content: "喜欢喝乌龙茶" });
	assert.deepEqual(await edited.json(), { ok: true, message: "已改：m001 喜欢喝乌龙茶" });
	assert.equal((await waitFor("notice")).text, "（记忆账本）已改：m001 喜欢喝乌龙茶");
	const reviewed = await post("/memory/review", { id: "m002", correct: false });
	assert.deepEqual(await reviewed.json(), { ok: true, message: "m002 不对" });

	assert.equal((await post("/memory/edit", { id: "x", content: "a" })).status, 400);
	assert.equal((await post("/memory/edit", { id: "m001", content: "长".repeat(501) })).status, 400);
	assert.equal((await post("/memory/review", { id: "m001", correct: "yes" })).status, 400);
});

test("导出要口令，返回 Markdown 文字，不缓存", async () => {
	assert.equal((await fetch(`${base}/export`)).status, 401);
	const response = await fetch(`${base}/export`, { headers: auth });
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("content-type"), "text/markdown; charset=utf-8");
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.equal(await response.text(), "# 小明 的记忆");
});

/** 让助理问一个问题，返回问题的结果。 */
function askOnce(request: { question: string; labels?: { approve: string; reject: string } }) {
	return new Promise<string>((resolve) => {
		void channel.confirm(request, new AbortController().signal).then(resolve);
	});
}

test("有问题在等回答时，打“同意”“不对”这类短回答就是回答它，不当成新的话", async () => {
	const { waitFor } = await openEvents();
	const sent: string[] = [];
	onMessage = async (text) => {
		sent.push(text);
	};
	const answer = askOnce({ question: "要撤销吗？" });
	await waitFor("confirm");
	await post("/message", { text: "同意。" });
	assert.equal(await answer, "approved");

	const verdict = askOnce({ question: "这条推断对吗？", labels: { approve: "对", reject: "不对" } });
	await waitFor("confirm", 2);
	await post("/message", { text: "不对" });
	assert.equal(await verdict, "rejected");
	assert.deepEqual(sent, []);
});

test("有问题在等回答时接着说别的、切换不记、点账本按钮：问题收起算没回答，后面的不会卡住", async () => {
	const { waitFor } = await openEvents();
	const sent: string[] = [];
	onMessage = async (text) => {
		sent.push(text);
	};
	const first = askOnce({ question: "要撤销吗？" });
	await waitFor("confirm");
	await post("/message", { text: "/back" });
	assert.equal(await first, "dismissed");
	await waitFor("busy", 2);
	assert.deepEqual(sent, ["/back"]);

	const second = askOnce({ question: "要撤销吗？" });
	await waitFor("confirm", 2);
	await post("/incognito", { on: true });
	assert.equal(await second, "dismissed");
	assert.deepEqual(await waitFor("incognito"), { type: "incognito", on: true });

	const third = askOnce({ question: "要撤销吗？" });
	await waitFor("confirm", 3);
	await post("/ledger/forget", { id: "m001" });
	assert.equal(await third, "dismissed");
});

test("用户还有话在排队时，助理不再冒出新问题挡住它们", async () => {
	const { waitFor } = await openEvents();
	let release: () => void = () => undefined;
	const asked: string[] = [];
	onMessage = async (text, target) => {
		if (text !== "第一句") return;
		await new Promise<void>((resolve) => {
			release = resolve;
		});
		// 第一句处理完想顺手问一个问题，这时第二句已经在排队了。
		asked.push(await target.confirm({ question: "这条推断对吗？" }, new AbortController().signal));
	};
	await post("/message", { text: "第一句" });
	await waitFor("busy");
	await post("/message", { text: "第二句" });
	release();
	await waitFor("busy", 4);
	assert.deepEqual(asked, ["dismissed"]);
});

test("/incognito 指令可以开关不记模式，关掉时同样清掉页面上的不记对话", async () => {
	const { waitFor } = await openEvents();
	onMessage = async (text, target) => {
		const reply = target.beginReply();
		reply.write(`回答：${text}`);
		await reply.end();
	};
	await post("/message", { text: "普通话" });
	await waitFor("reply-end");

	await post("/message", { text: "/incognito" });
	assert.deepEqual(await waitFor("incognito"), { type: "incognito", on: true });
	await post("/message", { text: "悄悄话" });
	await waitFor("reply-end", 2);

	await post("/message", { text: "/incognito on" });
	assert.equal((await waitFor("notice", 2)).text, "不记模式已经开着。");

	await post("/message", { text: "/incognito" });
	assert.deepEqual(await waitFor("incognito", 3), { type: "incognito", on: false });
	const after = await openEvents();
	const texts = ((await after.waitFor("snapshot")).history as { text: string }[]).map((entry) => entry.text);
	assert.deepEqual(texts, ["普通话", "回答：普通话", "/incognito", "不记模式已打开", "不记模式已关掉"]);
});

test("/stop 指令不排队；没在回答时若挂着确认卡片会直接收起", async () => {
	const { waitFor } = await openEvents();
	let release: () => void = () => undefined;
	onMessage = async (_text, target) => {
		const reply = target.beginReply();
		reply.write("长回答");
		await new Promise<void>((resolve) => {
			release = resolve;
		});
		await reply.end();
	};
	await post("/message", { text: "讲个故事" });
	await waitFor("answering");
	// 回答进行中发 /stop，不排队立刻返回 202 并触发停止。
	assert.equal((await post("/message", { text: "/stop" })).status, 202);
	release();
	await waitFor("answering", 2);

	// 没在回答时挂着确认卡片：/stop 和 POST /stop 都能收起（算没回答）。
	fakeCanStop = false;
	const first = askOnce({ question: "要撤销吗？" });
	await waitFor("confirm");
	await post("/message", { text: "/stop" });
	assert.equal(await first, "dismissed");
	assert.equal((await waitFor("notice")).text, "（已收起）");

	const second = askOnce({ question: "还要吗？" });
	await waitFor("confirm", 2);
	assert.deepEqual(await (await post("/stop", {})).json(), { stopped: false });
	assert.equal(await second, "dismissed");

	// 什么都没有时发 /stop 会提示。
	await post("/message", { text: "/stop" });
	assert.equal((await waitFor("notice", 2)).text, "现在没有正在写的回答。");
});

test("网页手动记一条、复制个人上下文与零 key 在线配置模型接口", async () => {
	// 1. /memory/add 校验类型并调用 addMemory
	assert.equal((await post("/memory/add", { content: "不吃香菜", type: "bad" })).status, 400);
	const added = await post("/memory/add", { content: "不吃香菜", type: "preference" });
	assert.equal(added.status, 200);
	assert.deepEqual(await added.json(), { ok: true, message: "已记住：不吃香菜（preference）" });

	// 2. /context 返回纯文本个人背景摘要
	const ctxRes = await fetch(`${base}/context`, { headers: auth });
	assert.equal(ctxRes.status, 200);
	assert.match(ctxRes.headers.get("content-type") ?? "", /^text\/plain/);
	assert.match(await ctxRes.text(), /称呼：小明/);

	// 3. 零 key 启动并在工作台内配置模型后，广播 chat-ready
	fakeChatReady = false;
	const zeroChannel = createWebChannel({
		assistant,
		token: TOKEN,
		host: "127.0.0.1",
		port: 0,
		setup: {
			options: async () => ({
				choices: [{ spec: "deepseek/deepseek-chat", label: "DeepSeek", keyUrl: "https://example.com", tested: true }],
				current: "deepseek/deepseek-chat",
				name: "",
			}),
			submit: async ({ apiKey }) => {
				if (apiKey !== "sk-good-key") return "key 不对";
				fakeChatReady = true;
				return undefined;
			},
		},
	});
	const zeroPort = await zeroChannel.listen();
	const zeroBase = `http://127.0.0.1:${zeroPort}`;
	try {
		const opts = await (await fetch(`${zeroBase}/setup/options`, { headers: auth })).json();
		assert.equal(opts.chatReady, false);
		assert.equal(opts.choices.length, 1);

		const bad = await fetch(`${zeroBase}/setup`, {
			method: "POST",
			headers: { ...auth, "Content-Type": "application/json" },
			body: JSON.stringify({ model: "deepseek/deepseek-chat", apiKey: "bad", name: "" }),
		});
		assert.equal(bad.status, 400);

		const ok = await fetch(`${zeroBase}/setup`, {
			method: "POST",
			headers: { ...auth, "Content-Type": "application/json" },
			body: JSON.stringify({ model: "deepseek/deepseek-chat", apiKey: "sk-good-key", name: "Andy" }),
		});
		assert.equal(ok.status, 200);
		assert.deepEqual(await ok.json(), { ok: true, chatReady: true });
	} finally {
		await zeroChannel.close();
	}
});

test("旧记忆只读扫描、粘贴解析与勾选导入接口（含入参校验）", async () => {
	const fakeHome = await mkdtemp(join(tmpdir(), "pa-web-import-"));
	try {
		await mkdir(join(fakeHome, ".claude"), { recursive: true });
		const claudeFile = join(fakeHome, ".claude", "CLAUDE.md");
		const original = "- 回答技术问题时先给结论\n- 运行 npm run build 打包\n";
		await writeFile(claudeFile, original, "utf8");

		const importChannel = createWebChannel({
			assistant,
			token: TOKEN,
			host: "127.0.0.1",
			port: 0,
			importEnv: { homeDir: fakeHome },
		});
		const importPort = await importChannel.listen();
		const importBase = `http://127.0.0.1:${importPort}`;
		try {
			// 未带口令一律拒绝
			assert.equal((await fetch(`${importBase}/import/scan`)).status, 401);

			// 1. GET /import/scan 只读扫描
			const scanRes = await fetch(`${importBase}/import/scan`, { headers: auth });
			assert.equal(scanRes.status, 200);
			const scanData = await scanRes.json();
			assert.equal(scanData.sources.length, 1);
			assert.equal(scanData.candidates.length, 2);
			assert.equal(scanData.candidates[0].recommended, true);
			assert.equal(scanData.candidates[1].recommended, false);
			assert.equal(await readFile(claudeFile, "utf8"), original);

			// 2. POST /import/parse 粘贴解析与校验
			const badParse = await fetch(`${importBase}/import/parse`, {
				method: "POST",
				headers: { ...auth, "Content-Type": "application/json" },
				body: JSON.stringify({ text: "   " }),
			});
			assert.equal(badParse.status, 400);

			const parseRes = await fetch(`${importBase}/import/parse`, {
				method: "POST",
				headers: { ...auth, "Content-Type": "application/json" },
				body: JSON.stringify({ text: "- 回复用中文，简洁直接", sourceLabel: "ChatGPT" }),
			});
			assert.equal(parseRes.status, 200);
			const parseData = await parseRes.json();
			assert.equal(parseData.candidates.length, 1);
			assert.equal(parseData.candidates[0].sourceLabel, "ChatGPT");

			// 3. POST /import/apply 校验与写入
			const badApply = await fetch(`${importBase}/import/apply`, {
				method: "POST",
				headers: { ...auth, "Content-Type": "application/json" },
				body: JSON.stringify({ items: [{ content: "测试", type: "invalid", sourceLabel: "Claude Code" }] }),
			});
			assert.equal(badApply.status, 400);

			const okApply = await fetch(`${importBase}/import/apply`, {
				method: "POST",
				headers: { ...auth, "Content-Type": "application/json" },
				body: JSON.stringify({
					items: [{ content: "回答技术问题时先给结论", type: "preference", sourceLabel: "Claude Code" }],
				}),
			});
			assert.equal(okApply.status, 200);
			assert.deepEqual(await okApply.json(), { ok: true, added: 1, skipped: 0, message: "已导入 1 条记忆。" });
		} finally {
			await importChannel.close();
		}
	} finally {
		await rm(fakeHome, { recursive: true, force: true, maxRetries: 3 });
	}
});
