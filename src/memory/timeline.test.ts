import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { ensureDataRepo } from "../init-data.ts";
import { readLedger } from "./ledger.ts";
import { createMemoryRepository, type MemoryRepository } from "./repository.ts";
import { changedGroups, formatTimeline, topicTimeline } from "./timeline.ts";

let dir: string;
let memoriesDir: string;
let memories: MemoryRepository;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "pa-timeline-"));
	await ensureDataRepo(dir);
	memoriesDir = join(dir, "memories");
	memories = createMemoryRepository(memoriesDir);
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

/** 偏爱乌龙茶 → 讨厌乌龙茶 → 改喝咖啡，外加一条无关的。 */
async function teaStory() {
	await memories.add({
		content: "偏爱乌龙茶",
		type: "preference",
		source: "会话 a，2026-11-02",
		origin: { kind: "said", quote: "我最爱乌龙茶" },
	});
	await memories.add({ content: "住在北京", type: "fact", source: "会话 a，2026-11-02" });
	await memories.add({ content: "讨厌乌龙茶", type: "preference", source: "会话 b，2026-11-05" });
	await memories.invalidate("m001", { reason: "说现在讨厌乌龙茶了", replacedBy: "m003" });
	await memories.add({ content: "改喝咖啡", type: "preference", source: "会话 c，2026-11-07", origin: { kind: "inferred" } });
	await memories.invalidate("m003", { reason: "说现在只喝咖啡", replacedBy: "m004" });
}

test("话题时间线：从早到晚，作废写原因和取代者；顺着取代关系把“改喝咖啡”也带上；无关的不出现", async () => {
	await teaStory();
	const events = topicTimeline(await memories.read(), await readLedger(memoriesDir), "乌龙茶");
	assert.deepEqual(
		events.map((event) => `${event.action} ${event.id}`),
		["added m001", "added m003", "invalidated m001", "added m004", "invalidated m003"],
	);
	assert.equal(events[2].reason, "说现在讨厌乌龙茶了");
	assert.equal(events[2].replacedBy, "m003");
	assert.equal(events.at(-2)?.active, true);
	// 账本里有准确时间，写到分钟。
	assert.match(events[0].when, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
	assert.ok(events.every((event, index) => index === 0 || event.at >= events[index - 1].at));
});

test("写给模型看的样子：带原话、原因和取代者", async () => {
	await teaStory();
	const text = formatTimeline(topicTimeline(await memories.read(), await readLedger(memoriesDir), "乌龙茶"));
	const lines = text.split("\n");
	assert.match(lines[0], /记下 \[m001\] 偏爱乌龙茶（亲口说：“我最爱乌龙茶”）$/);
	assert.match(lines[2], /作废 \[m001\] 偏爱乌龙茶，由 m003 取代，原因：说现在讨厌乌龙茶了$/);
	assert.match(lines[3], /记下 \[m004\] 改喝咖啡（推断，待核实）$/);
});

test("有过变化的偏好：连成一串的才算，标题是现在生效的那条", async () => {
	await teaStory();
	const groups = changedGroups(await memories.read(), await readLedger(memoriesDir));
	assert.equal(groups.length, 1);
	assert.equal(groups[0].title, "改喝咖啡");
	assert.equal(groups[0].events.length, 5);
});

test("没有账本时（比如测试里）用记忆里写的日期排", async () => {
	await teaStory();
	const events = topicTimeline(await memories.read(), [], "乌龙茶");
	assert.equal(events[0].when, "2026-11-02");
	assert.equal(events[0].id, "m001");
});
