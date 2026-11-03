import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrintChannel } from "./print.ts";

function setup() {
	const lines: string[] = [];
	const channel = createPrintChannel({
		write(text: string) {
			lines.push(text);
			return true;
		},
	} as never);
	return { lines, channel };
}

test("回复攒成一整条打印，附注跟在后面", async () => {
	const { lines, channel } = setup();
	const reply = channel.beginReply();
	reply.write("你");
	reply.write("好");
	await reply.end({ text: "依据：喜欢喝茶", citations: [] });
	assert.deepEqual(lines, ["助理：你好\n", "依据：喜欢喝茶\n"]);
});

test("没有人回答，确认一律拒绝", async () => {
	const { lines, channel } = setup();
	assert.equal(await channel.confirm({ question: "要发邮件吗？" }, new AbortController().signal), "rejected");
	assert.match(lines[0], /已自动拒绝：要发邮件吗？/);
});
