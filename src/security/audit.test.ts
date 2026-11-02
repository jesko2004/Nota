import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type AuditEntry, appendAuditEntry, redactValue, scrubText } from "./audit.ts";

test("按字段名打码，嵌套的也算，普通字段不动", () => {
	assert.deepEqual(
		redactValue({
			query: "天气",
			keyword: "香菜",
			max_tokens: 100,
			apiKey: "abc",
			nested: { password: "abc", list: [{ access_token: "abc" }] },
			密码: "abc",
		}),
		{
			query: "天气",
			keyword: "香菜",
			max_tokens: 100,
			apiKey: "***",
			nested: { password: "***", list: [{ access_token: "***" }] },
			密码: "***",
		},
	);
});

test("打码文字里的密钥写法", () => {
	assert.equal(scrubText("key 是 sk-abcdefgh12345678 哦"), "key 是 *** 哦");
	assert.equal(scrubText("Authorization: Bearer abc.def-123"), "Authorization: Bearer ***");
	assert.equal(scrubText("password=hunter2, 用户名 andy"), "password=***, 用户名 andy");
	assert.equal(scrubText("我的密码是 hunter2。"), "我的密码是 ***。");
	assert.equal(scrubText("今天天气不错"), "今天天气不错");
});

test("打码环境变量里的真实密钥，没有固定前缀也能认出", (t) => {
	process.env.FEISHU_APP_SECRET = "plainvalue12345";
	t.after(() => {
		delete process.env.FEISHU_APP_SECRET;
	});
	assert.equal(scrubText("结果里混进了 plainvalue12345"), "结果里混进了 ***");
});

test("日志一行一条，结果里的密钥打码，超长结果被截断", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pa-audit-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const entry: AuditEntry = {
		time: new Date().toISOString(),
		tool: "tool",
		tier: "L0",
		decision: "自动放行",
		args: { token: "abc" },
		result: `sk-abcdefgh12345678 ${"长".repeat(3000)}`,
		isError: false,
		durationMs: 1,
	};
	await appendAuditEntry(dir, entry);
	await appendAuditEntry(dir, entry);

	const today = new Date().toLocaleDateString("sv");
	const lines = (await readFile(join(dir, `audit-${today}.jsonl`), "utf8")).trim().split("\n");
	assert.equal(lines.length, 2);
	const written: AuditEntry = JSON.parse(lines[0]);
	assert.deepEqual(written.args, { token: "***" });
	assert.ok(written.result.startsWith("*** 长"));
	assert.ok(written.result.endsWith("（已截断）"));
	assert.ok(written.result.length < 2100);
});
