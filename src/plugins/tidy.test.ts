import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { Assistant } from "../assistant.ts";
import { loadConfig } from "../config.ts";
import { ensureDataRepo } from "../init-data.ts";
import { DECLINED_CONFLICTS_FILE, PENDING_CONFLICTS_FILE, recordDeclined } from "../memory/conflicts.ts";
import { createMemoryRepository, type MemoryRepository } from "../memory/repository.ts";
import type { PluginContext } from "./api.ts";
import { createPluginRegistry } from "./registry.ts";
import { tidyPlugin } from "./tidy.ts";

let dir: string;
let logsDir: string;
let memories: MemoryRepository;
let context: PluginContext;

const assistant = { exclusive: (task: () => Promise<unknown>) => task() } as unknown as Assistant;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "pa-tidy-"));
	await ensureDataRepo(dir);
	logsDir = join(dir, "logs");
	memories = createMemoryRepository(join(dir, "memories"));
	context = { config: loadConfig({}), memories, dataDir: dir, logsDir, alert() {} };
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

const pending = async () => JSON.parse(await readFile(join(logsDir, PENDING_CONFLICTS_FILE), "utf8").catch(() => "[]"));

test("启动时从没整理过就先整理一次：重复的放进待确认清单，/status 里说清楚", async () => {
	await memories.add({ content: "喜欢喝乌龙茶", type: "preference", source: "s" });
	await memories.add({ content: "喜欢喝乌龙茶。", type: "preference", source: "s" });
	const registry = createPluginRegistry([tidyPlugin], context);
	assert.deepEqual(await registry.statusLines(), ["整理：还没整理过，每天 4 点整理一次"]);

	await registry.startServices(assistant);
	const [suggestion] = await pending();
	assert.equal(suggestion.kind, "duplicate");
	assert.equal(suggestion.oldId, "m001");
	assert.match((await registry.statusLines())[0], /^整理：上次 \d{4}-\d{2}-\d{2} \d{2}:\d{2}，找出 1 处，会在你下次说话时问$/);
	// 记忆本身一点没动。
	assert.deepEqual(
		(await memories.read()).map((memory) => memory.status),
		["active", "active"],
	);
});

test("用户拒绝过的不再提", async () => {
	await memories.add({ content: "喜欢喝乌龙茶", type: "preference", source: "s" });
	await memories.add({ content: "喜欢喝乌龙茶。", type: "preference", source: "s" });
	await recordDeclined(join(logsDir, DECLINED_CONFLICTS_FILE), {
		kind: "duplicate",
		oldId: "m001",
		oldContent: "喜欢喝乌龙茶",
		reason: "x",
		replacedBy: "m002",
	});
	await createPluginRegistry([tidyPlugin], context).startServices(assistant);
	assert.deepEqual(await pending(), []);
	await unlink(join(logsDir, "tidy.json"));
});

test("推断出来、没确认过的记忆，每周挑几条问对不对；一周内不再挑", async () => {
	await memories.add({ content: "工作压力大", type: "fact", source: "s", origin: { kind: "inferred" } });
	await memories.add({ content: "不吃香菜", type: "preference", source: "s", origin: { kind: "said" } });
	await memories.add({ content: "常熬夜", type: "fact", source: "s", origin: { kind: "inferred" } });
	await memories.confirm("m003");
	const registry = createPluginRegistry([tidyPlugin], context);
	await registry.startServices(assistant);
	assert.deepEqual(
		(await pending()).map((item: { kind: string; oldId: string }) => [item.kind, item.oldId]),
		[["verify", "m001"]],
	);
	assert.match((await registry.statusLines())[0], /另挑了 1 条推断的记忆问你对不对$/);

	// 问过之后（清单被取走），过一天再整理也不会马上再挑。
	await writeFile(join(logsDir, PENDING_CONFLICTS_FILE), "[]\n");
	const record = JSON.parse(await readFile(join(logsDir, "tidy.json"), "utf8"));
	await writeFile(join(logsDir, "tidy.json"), JSON.stringify({ ...record, time: "2000-01-01T00:00:00.000Z" }));
	await createPluginRegistry([tidyPlugin], context).startServices(assistant);
	assert.deepEqual(await pending(), []);
});
