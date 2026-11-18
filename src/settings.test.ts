import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { explainFailure } from "./model-errors.ts";
import { findModelChoice, MODEL_CHOICES, modelNote, providerOf } from "./models.ts";
import { checkApiKey, readSettings, settingsPath, writeSettings } from "./settings.ts";

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "pa-settings-"));
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

test("设置存进去能原样读出来；没有或坏了当作没设置过", async () => {
	assert.equal(await readSettings(dir), undefined);
	await writeSettings(dir, { model: "moonshotai-cn/kimi-k2.6", apiKey: "sk-1" });
	assert.deepEqual(await readSettings(dir), { model: "moonshotai-cn/kimi-k2.6", apiKey: "sk-1" });
	await writeFile(settingsPath(dir), "{坏了");
	assert.equal(await readSettings(dir), undefined);
	await writeFile(settingsPath(dir), '{"model":"没有斜杠","apiKey":"sk"}');
	assert.equal(await readSettings(dir), undefined);
});

test("key 要填、不能有空格、不能太长", () => {
	assert.equal(checkApiKey(""), "要填 key");
	assert.match(checkApiKey("sk 1") ?? "", /空格/);
	assert.match(checkApiKey("x".repeat(301)) ?? "", /太长/);
	assert.equal(checkApiKey("sk-abc123"), undefined);
});

test("模型列表：DeepSeek 排第一、是唯一完整测试的；其他的在 /status 里标出来", () => {
	assert.equal(MODEL_CHOICES[0].spec, "deepseek/deepseek-flash");
	assert.deepEqual(
		MODEL_CHOICES.filter((choice) => choice.tested).map((choice) => choice.spec),
		["deepseek/deepseek-flash"],
	);
	assert.equal(modelNote("deepseek/deepseek-flash"), "");
	assert.equal(modelNote("moonshotai-cn/kimi-k2.6"), "（支持，未完整测试）");
	assert.equal(modelNote("别的/自己设的"), "（支持，未完整测试）");
	assert.equal(providerOf("minimax-cn/MiniMax-M3"), "minimax-cn");
	assert.ok(findModelChoice("openai/gpt-5-mini")?.overseas);
});

test("key 试不通时，常见的原因换成人话", () => {
	assert.equal(explainFailure('401: {"message":"Invalid Authentication","type":"invalid_authentication_error"}'), "key 不对，或者已经失效");
	assert.equal(explainFailure("402 Insufficient Balance"), "账户余额不足或额度用完了");
	assert.match(explainFailure("模型调用未完成（aborted）"), /连不上/);
	assert.equal(explainFailure("500 服务器开小差"), "服务那边暂时出错了，过一会儿再试");
	assert.equal(explainFailure("429 Too Many Requests"), "请求太频繁，服务那边限流了，过一会儿再试");
	assert.equal(explainFailure("模型返回了奇怪的东西"), "模型返回了奇怪的东西");
});
