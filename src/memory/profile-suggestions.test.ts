import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { promisify } from "node:util";
import { findLastMemoryChange, memoryHistory, undoMemoryChange } from "./history.ts";
import {
	applyProfileChange,
	currentProfileValue,
	savePendingSuggestions,
	takePendingSuggestions,
	validSuggestions,
} from "./profile-suggestions.ts";

const run = promisify(execFile);
let repo: string;
let profilePath: string;
let memoriesDir: string;

beforeEach(async () => {
	repo = await mkdtemp(join(tmpdir(), "pa-profile-"));
	profilePath = join(repo, "profile.json");
	memoriesDir = join(repo, "memories");
	await mkdir(memoriesDir);
	await writeFile(profilePath, JSON.stringify({ basic: { name: "小明", city: "" }, preferences: { food: ["不吃香菜"] } }, null, "\t"));
	await writeFile(join(repo, ".gitattributes"), "* -text\n");
	for (const args of [
		["init", "-q"],
		["config", "user.name", "测试"],
		["config", "user.email", "t@example.com"],
		["add", "."],
		["commit", "-q", "-m", "init"],
	]) {
		await run("git", args, { cwd: repo });
	}
});

afterEach(async () => {
	await rm(repo, { recursive: true, force: true });
});

test("只留格式对的建议：只能改基本信息、偏好和作息里的一项文字", () => {
	const valid = validSuggestions([
		{ path: "basic.city", value: " 杭州 ", reason: "说搬家了" },
		{ path: "basic.timezone", value: "Asia/Shanghai" },
		{ path: "basic.timezone", value: "火星时间" },
		{ path: "people", value: "老王" },
		{ path: "basic.city", value: "" },
		{ path: "basic.city", value: 123 },
		{ path: "basic.note", value: "密码是 sk-abcdefghijklmnopqrstuvwxyz123456" },
		"不是对象",
	]);
	assert.deepEqual(valid, [
		{ path: "basic.city", value: "杭州", reason: "说搬家了" },
		{ path: "basic.timezone", value: "Asia/Shanghai", reason: undefined },
	]);
});

test("建议先存起来，同一项后来的覆盖前面的；取走后就清空", async () => {
	const file = join(repo, "pending.json");
	assert.deepEqual(await takePendingSuggestions(file), []);
	await savePendingSuggestions(file, [{ path: "basic.city", value: "上海" }]);
	await savePendingSuggestions(file, [
		{ path: "basic.city", value: "杭州" },
		{ path: "routine.quiet_hours", value: "22:00-07:00" },
	]);
	assert.deepEqual(
		(await takePendingSuggestions(file)).map((item) => item.value),
		["杭州", "22:00-07:00"],
	);
	assert.deepEqual(await takePendingSuggestions(file), []);
});

test("读现在的值：空的算空字符串，列表这类不是文字的不让改", async () => {
	assert.equal(await currentProfileValue(profilePath, "basic.name"), "小明");
	assert.equal(await currentProfileValue(profilePath, "basic.city"), "");
	assert.equal(await currentProfileValue(profilePath, "routine.quiet_hours"), "");
	assert.equal(await currentProfileValue(profilePath, "preferences.food"), undefined);
});

test("改画像会提交，修改记录里看得到，/undo 能撤销", async () => {
	await applyProfileChange(profilePath, { path: "basic.city", value: "杭州" });
	assert.equal(JSON.parse(await readFile(profilePath, "utf8")).basic.city, "杭州");
	assert.match((await memoryHistory(memoriesDir))[0], /memory: 画像 城市 改为“杭州”/);

	const change = await findLastMemoryChange(memoriesDir);
	assert.equal(change?.subject, "memory: 画像 城市 改为“杭州”");
	assert.ok(change);
	await undoMemoryChange(memoriesDir, change);
	assert.equal(JSON.parse(await readFile(profilePath, "utf8")).basic.city, "");
});
