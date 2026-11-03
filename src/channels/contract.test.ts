import assert from "node:assert/strict";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { Assistant } from "../assistant.ts";
import type { Channel } from "../channel.ts";
import { createPrintChannel } from "./print.ts";
import { createTerminalChannel } from "./terminal.ts";
import { createWebChannel } from "./web/server.ts";

/**
 * 每个渠道都要通过的规则。接入新渠道时，在下面加一个 setup 就能跑这一整套。
 * 这里只看用户能不能看到、回答算不算数，不管具体长什么样。
 */
interface ChannelHarness {
	channel: Channel;
	/** 用户现在能看到的全部内容。 */
	seen(): string;
	/** 用户回答最近的确认。没有人能回答的渠道不提供。 */
	answer?(approved: boolean): Promise<void>;
	stop(): Promise<void> | void;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

async function waitUntil(check: () => boolean, label: string): Promise<void> {
	for (let attempt = 0; attempt < 200; attempt++) {
		if (check()) return;
		await tick();
	}
	assert.fail(`等不到：${label}`);
}

function testChannelContract(name: string, setup: () => Promise<ChannelHarness>) {
	describe(`渠道规则：${name}`, () => {
		let harness: ChannelHarness;
		const signal = () => new AbortController().signal;
		const expectSeen = (text: string) => waitUntil(() => harness.seen().includes(text), `看到“${text}”：${harness.seen()}`);

		beforeEach(async () => {
			harness = await setup();
		});
		afterEach(async () => {
			await harness.stop();
		});

		test("回复分几段写，用户看到完整内容", async () => {
			const reply = harness.channel.beginReply();
			reply.write("你好，");
			reply.write("世界");
			await reply.end();
			await expectSeen("世界");
			await expectSeen("你好，");
		});

		test("回复的附注用户能看到", async () => {
			const reply = harness.channel.beginReply();
			reply.write("来杯茶");
			await reply.end({ text: "依据：喜欢喝茶", citations: [] });
			await expectSeen("依据：喜欢喝茶");
		});

		test("什么都没写的回复也能正常结束", async () => {
			const reply = harness.channel.beginReply();
			await reply.end();
		});

		test("通知用户能看到", async () => {
			await harness.channel.send("备份失败了");
			await expectSeen("备份失败了");
		});

		test("确认的问题和细节用户能看到", async () => {
			const answer = harness.channel.confirm({ question: "要发邮件吗？", details: ["收件人：小明"] }, signal());
			await expectSeen("要发邮件吗？");
			await expectSeen("收件人：小明");
			await harness.answer?.(false);
			assert.equal(await answer, "rejected");
		});

		test("用户同意才算同意；没有人能回答的渠道一律不算同意", async () => {
			const answer = harness.channel.confirm({ question: "要发吗？" }, signal());
			await expectSeen("要发吗？");
			await harness.answer?.(true);
			assert.equal(await answer, harness.answer ? "approved" : "rejected");
		});
	});
}

const idleAssistant: Assistant = {
	async handleMessage() {},
	async forgetMemory() {},
	exclusive: (task) => task(),
	async close() {},
};

testChannelContract("只打印", async () => {
	let screen = "";
	const channel = createPrintChannel({
		write(text: string) {
			screen += text;
			return true;
		},
	} as never);
	return { channel, seen: () => screen, stop() {} };
});

testChannelContract("终端", async () => {
	const input = new PassThrough();
	let screen = "";
	const output = new Writable({
		write(chunk, _encoding, done) {
			screen += chunk;
			done();
		},
	}) as Writable & { isTTY: boolean; columns: number; rows: number };
	output.isTTY = true;
	output.columns = 80;
	output.rows = 24;
	const channel = createTerminalChannel({ input, output });
	return {
		channel,
		seen: () => screen,
		async answer(approved) {
			input.write(approved ? "y\n" : "n\n");
		},
		stop: () => channel.close(),
	};
});

testChannelContract("网页", async () => {
	const token = "contract-test-token";
	const channel = createWebChannel({ assistant: idleAssistant, token, host: "127.0.0.1", port: 0 });
	const port = await channel.listen();
	const base = `http://127.0.0.1:${port}`;
	const auth = { Authorization: `Bearer ${token}` };
	const controller = new AbortController();
	const response = await fetch(`${base}/events`, { headers: auth, signal: controller.signal });
	assert.equal(response.status, 200);

	let received = "";
	const confirmIds: string[] = [];
	const decoder = new TextDecoder();
	const pump = (async () => {
		for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
			const text = decoder.decode(chunk);
			received += text;
			for (const match of text.matchAll(/"type":"confirm","id":"([^"]+)"/g)) confirmIds.push(match[1]);
		}
	})().catch(() => undefined);

	return {
		channel,
		seen: () => received,
		async answer(approved) {
			const id = confirmIds.at(-1);
			assert.ok(id);
			const result = await fetch(`${base}/confirm`, {
				method: "POST",
				headers: { ...auth, "Content-Type": "application/json" },
				body: JSON.stringify({ id, approved }),
			});
			assert.equal(result.status, 200);
		},
		async stop() {
			controller.abort();
			await channel.close();
			await pump;
		},
	};
});
