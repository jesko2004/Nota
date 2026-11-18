import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { ensureDataRepo } from "../init-data.ts";
import { applyConflict, describeConflict, findConflicting, savePendingConflicts, takePendingConflicts } from "./conflicts.ts";
import { createMemoryRepository, type MemoryRepository } from "./repository.ts";
import type { Memory } from "./store.ts";

const memory = (id: string, content: string): Memory => ({ id, content, type: "preference", status: "active", source: "s", importance: 3 });

test("说反了才算矛盾：一边有否定一边没有，其余几乎一样", () => {
	const active = [memory("m001", "Andy 喜欢喝茶"), memory("m002", "Andy 不吃香菜"), memory("m003", "Andy 喜欢吃辣")];
	assert.deepEqual(
		findConflicting("Andy 不喜欢喝茶", active, "Andy").map((item) => item.id),
		["m001"],
	);
	// “不吃辣”和“喜欢吃辣”也是说反了。
	assert.deepEqual(
		findConflicting("Andy 不吃辣", active, "Andy").map((item) => item.id),
		["m003"],
	);
	// 都带否定、说的不是一回事、完全一样的，都不算。
	assert.deepEqual(findConflicting("Andy 不喝酒", active, "Andy"), []);
	assert.deepEqual(findConflicting("Andy 不去北京", [memory("m009", "Andy 住在北京")], "Andy"), []);
	assert.deepEqual(findConflicting("Andy 喜欢喝咖啡", active, "Andy"), []);
	assert.deepEqual(findConflicting("Andy 喜欢喝茶", active, "Andy"), []);
	assert.deepEqual(
		findConflicting("Andy 吃香菜", active, "Andy").map((item) => item.id),
		["m002"],
	);
});

test("问题写成人话：有新说法时问要不要更新，只作废时问要不要作废", () => {
	const update = describeConflict({
		oldId: "m001",
		oldContent: "喜欢喝茶",
		newContent: "不喝茶了",
		reason: "说不喝茶了",
		origin: { kind: "said", quote: "我现在不喝茶了" },
	});
	assert.equal(update.question, "以前记的是“喜欢喝茶”，这次的说法是“不喝茶了”。要更新吗？");
	assert.deepEqual(update.details, ["原因：说不喝茶了", "你说过：“我现在不喝茶了”"]);
	const drop = describeConflict({
		oldId: "m002",
		oldContent: "周末去爬山",
		reason: "已经去过了",
		replacedBy: "m003",
		replacedByContent: "爬完山了",
	});
	assert.equal(drop.question, "要作废“周末去爬山”吗？");
	assert.deepEqual(drop.details, ["原因：已经去过了", "由 m003「爬完山了」取代"]);
});

let dir: string;
let memories: MemoryRepository;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "pa-conflict-"));
	await ensureDataRepo(dir);
	memories = createMemoryRepository(join(dir, "memories"));
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

test("同意后照做：记下新说法，旧的作废并写明被谁取代；旧的已经被改过就不动", async () => {
	await memories.add({ content: "喜欢喝茶", type: "preference", source: "s" });
	const conflict = { oldId: "m001", oldContent: "喜欢喝茶", newContent: "不喝茶了", reason: "说不喝茶了", source: "会话 x，2026-11-19" };
	assert.equal(await applyConflict(memories, conflict), "“喜欢喝茶”改成了“不喝茶了”");
	const [old, next] = await memories.read();
	assert.equal(old.status, "invalidated");
	assert.equal(old.replacedBy, "m002");
	assert.equal(next.content, "不喝茶了");
	assert.equal(next.source, "会话 x，2026-11-19");
	assert.equal(await applyConflict(memories, conflict), undefined);
});

test("待确认的清单：存起来、和没问完的合并，取走后清空", async () => {
	const file = join(dir, "logs", "pending-conflicts.json");
	await savePendingConflicts(file, [{ oldId: "m001", oldContent: "喜欢喝茶", reason: "a" }]);
	await savePendingConflicts(file, [
		{ oldId: "m001", oldContent: "喜欢喝茶", reason: "b" },
		{ oldId: "m002", oldContent: "住在北京", reason: "c" },
	]);
	const taken = await takePendingConflicts(file);
	assert.deepEqual(
		taken.map((item) => item.reason),
		["b", "c"],
	);
	assert.deepEqual(await takePendingConflicts(file), []);
});
