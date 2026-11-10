import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentMessage } from "../conversation.ts";
import { markExternal } from "../security/external.ts";
import { determineOrigin, originLabel } from "./origin.ts";

const user = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: 0 }) as unknown as AgentMessage;
const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] }) as unknown as AgentMessage;
const page = (text: string, url: string) =>
	({ role: "toolResult", toolName: "read_page", content: [{ type: "text", text: markExternal(text, url) }] }) as unknown as AgentMessage;

test("用户说过就是亲口说，附上那句原话；名字和“我”不影响判断", () => {
	const origin = determineOrigin("Andy 喜欢喝乌龙茶", [user("你好"), user("记住我喜欢喝乌龙茶。谢谢")], "Andy");
	assert.deepEqual(origin, { kind: "said", quote: "记住我喜欢喝乌龙茶" });
});

test("一句话里前半句否定、后半句才是要记的，取对的那半句", () => {
	const origin = determineOrigin("Andy 喜欢喝咖啡", [user("我不喜欢喝茶了，改喝咖啡")], "Andy");
	assert.equal(origin.kind, "said");
	assert.equal(origin.quote, "我不喜欢喝茶了，改喝咖啡");
});

test("意思相反的话不算原话：说“不喜欢喝茶”不能证明“喜欢喝茶”", () => {
	assert.equal(determineOrigin("Andy 喜欢喝茶", [user("我不喜欢喝茶")], "Andy").kind, "inferred");
	assert.equal(determineOrigin("Andy 不喜欢喝茶", [user("我不喜欢喝茶")], "Andy").kind, "said");
});

test("用户没说过、网页里有：来自网页，带网址和片段", () => {
	const messages = [
		user("帮我看看这家店"),
		page("本店每周一休息。营业时间 10 点到 22 点。", "https://shop.example/about"),
		assistant("这家店周一休息"),
	];
	const origin = determineOrigin("那家店每周一休息", messages, "Andy");
	assert.deepEqual(origin, { kind: "external", quote: "本店每周一休息", url: "https://shop.example/about" });
});

test("用户的话和网页都找不到：推断；助理自己说的话不算出处", () => {
	const messages = [user("最近总加班"), assistant("听起来你工作压力很大")];
	assert.deepEqual(determineOrigin("Andy 工作压力大", messages, "Andy"), { kind: "inferred" });
});

test("用户说过的优先于网页：网页里也有同样的话，仍算亲口说", () => {
	const messages = [page("北京今天下雨", "https://weather.example"), user("我住在北京")];
	assert.equal(determineOrigin("Andy 住在北京", messages, "Andy").kind, "said");
});

test("标签的短说法；早期没有出处的记忆不显示", () => {
	assert.equal(originLabel("said"), "亲口说");
	assert.equal(originLabel("external"), "来自网页");
	assert.equal(originLabel("inferred"), "推断");
	assert.equal(originLabel(undefined), "");
});
