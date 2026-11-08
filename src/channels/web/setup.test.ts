import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { MODEL_CHOICES } from "../../models.ts";
import { createSetupServer, type SetupInput, type SetupServer } from "./setup.ts";

const TOKEN = "setup-test-token";
const auth = { Authorization: `Bearer ${TOKEN}` };

let server: SetupServer;
let base: string;
let submitted: SetupInput[];
let answer: string | undefined;

beforeEach(async () => {
	submitted = [];
	answer = undefined;
	server = createSetupServer({
		token: TOKEN,
		host: "127.0.0.1",
		port: 0,
		choices: MODEL_CHOICES,
		current: "deepseek/deepseek-flash",
		name: "小明",
		async submit(input) {
			submitted.push(input);
			return answer;
		},
	});
	base = `http://127.0.0.1:${await server.listen()}`;
});

afterEach(async () => {
	await server.close();
});

const post = (body: unknown, headers: Record<string, string> = auth) =>
	fetch(`${base}/setup`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("页面和健康检查不用口令；健康检查说明还在设置中", async () => {
	assert.match(await (await fetch(`${base}/`)).text(), /保存并开始/);
	assert.deepEqual(await (await fetch(`${base}/health`)).json(), { ok: true, setup: true });
});

test("设置接口要口令；带口令能拿到模型列表、默认选中的模型和名字", async () => {
	assert.equal((await fetch(`${base}/setup`)).status, 401);
	assert.equal((await post({ model: "deepseek/deepseek-flash", apiKey: "sk" }, {})).status, 401);
	const data = await (await fetch(`${base}/setup`, { headers: auth })).json();
	assert.equal(data.current, "deepseek/deepseek-flash");
	assert.equal(data.name, "小明");
	assert.equal(data.choices.length, MODEL_CHOICES.length);
	assert.equal(data.choices[0].tested, true);
});

test("不在列表里的模型、太长的名字直接拒绝，不去试 key", async () => {
	const wrongModel = await post({ model: "evil/model", apiKey: "sk" });
	assert.equal(wrongModel.status, 400);
	assert.match((await wrongModel.json()).error, /从列表里选/);
	assert.equal((await post({ model: "deepseek/deepseek-flash", apiKey: "sk", name: "名".repeat(21) })).status, 400);
	assert.deepEqual(submitted, []);
});

test("key 试不通：把原因告诉页面，设置页继续开着", async () => {
	answer = "这个 key 试不通：401";
	const response = await post({ model: "moonshotai-cn/kimi-k2.6", apiKey: " sk-bad ", name: " 小红 " });
	assert.equal(response.status, 400);
	assert.deepEqual(await response.json(), { error: "这个 key 试不通：401" });
	assert.deepEqual(submitted, [{ model: "moonshotai-cn/kimi-k2.6", apiKey: "sk-bad", name: "小红" }]);
	assert.equal((await fetch(`${base}/health`)).status, 200);
});

test("试通了：返回成功，done 完成，交给聊天页", async () => {
	let finished = false;
	void server.done.then(() => {
		finished = true;
	});
	const response = await post({ model: "deepseek/deepseek-flash", apiKey: "sk-good", name: "" });
	assert.equal(response.status, 200);
	await server.done;
	assert.ok(finished);
});

test("别的网站不能调用设置接口", async () => {
	const response = await post({ model: "deepseek/deepseek-flash", apiKey: "sk" }, { ...auth, Origin: "http://evil.example" });
	assert.equal(response.status, 403);
	assert.deepEqual(submitted, []);
});
