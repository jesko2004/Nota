import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError, loadConfig } from "./config.ts";

const problemsOf = (env: NodeJS.ProcessEnv): string[] => {
	try {
		loadConfig(env);
		return [];
	} catch (error) {
		assert.ok(error instanceof ConfigError);
		return error.problems;
	}
};

test("什么都没填时用默认值", () => {
	const config = loadConfig({});
	assert.equal(config.dailyCutHour, 4);
	assert.equal(config.backupHour, 3);
	assert.equal(config.dailyBudgetUsd, 1);
	assert.equal(config.web.host, "127.0.0.1");
	assert.equal(config.web.port, 8765);
	assert.equal(config.web.openBrowser, true);
	assert.equal(config.backupRemote, undefined);
	assert.equal(config.version, "开发版");
});

test(".env 里留空的项算没填", () => {
	const config = loadConfig({ PA_BACKUP_HOUR: "", PA_DAILY_BUDGET_USD: " ", PA_WEB_TOKEN: "", PA_BACKUP_REMOTE: "" });
	assert.equal(config.backupHour, 3);
	assert.equal(config.dailyBudgetUsd, 1);
	assert.equal(config.web.token, undefined);
	assert.equal(config.backupRemote, undefined);
});

test("填对的值都能读到，0 也算有效", () => {
	const config = loadConfig({
		PA_DAILY_CUT_HOUR: "0",
		PA_DAILY_BUDGET_USD: "0",
		PA_WEB_PORT: "0",
		PA_WEB_OPEN: "0",
		PA_WEB_ALLOWED_HOSTS: "a.ts.net:8765, 100.64.0.1:8765",
		TZ: "Asia/Shanghai",
		PA_VERSION: "abc123",
	});
	assert.equal(config.dailyCutHour, 0);
	assert.equal(config.dailyBudgetUsd, 0);
	assert.equal(config.web.port, 0);
	assert.equal(config.web.openBrowser, false);
	assert.deepEqual(config.web.allowedHosts, ["a.ts.net:8765", "100.64.0.1:8765"]);
	assert.equal(config.version, "abc123");
});

test("预算填错不能悄悄失效", () => {
	assert.match(problemsOf({ PA_DAILY_BUDGET_USD: "abc" })[0], /PA_DAILY_BUDGET_USD/);
	assert.match(problemsOf({ PA_DAILY_BUDGET_USD: "-1" })[0], /PA_DAILY_BUDGET_USD/);
});

test("钟点和端口超出范围、不是整数都报错", () => {
	assert.match(problemsOf({ PA_BACKUP_HOUR: "24" })[0], /PA_BACKUP_HOUR.*0 到 23/);
	assert.match(problemsOf({ PA_DAILY_CUT_HOUR: "3.5" })[0], /PA_DAILY_CUT_HOUR/);
	assert.match(problemsOf({ PA_WEB_PORT: "70000" })[0], /PA_WEB_PORT/);
});

test("时区填错会报错，不会悄悄按 UTC 算", () => {
	assert.match(problemsOf({ TZ: "Asia/Beijing" })[0], /TZ 不是有效的时区/);
});

test("对外监听必须设口令", () => {
	assert.match(problemsOf({ PA_WEB_HOST: "0.0.0.0" })[0], /必须先设置 PA_WEB_TOKEN/);
	assert.equal(loadConfig({ PA_WEB_HOST: "0.0.0.0", PA_WEB_TOKEN: "x" }).web.host, "0.0.0.0");
});

test("允许的地址要带端口", () => {
	assert.match(problemsOf({ PA_WEB_ALLOWED_HOSTS: "a.ts.net" })[0], /要带端口/);
});

test("报错不打印可能带密钥的地址", () => {
	const problems = problemsOf({ PA_BACKUP_REMOTE: "https://me:secret-token@x.com/a b.git", PA_HEARTBEAT_URL: "ftp://secret-key" });
	assert.equal(problems.length, 2);
	assert.doesNotMatch(problems.join("\n"), /secret/);
});

test("一次报出所有问题", () => {
	assert.equal(problemsOf({ PA_BACKUP_HOUR: "x", PA_DAILY_BUDGET_USD: "y", TZ: "z" }).length, 3);
});
