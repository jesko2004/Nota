import { readFile, writeFile } from "node:fs/promises";
import { pickModel } from "./agent.ts";
import type { AppBase } from "./bootstrap.ts";
import { alreadyRunningNotice, openBrowser, pageUrl, printableUrl, readOrCreateToken } from "./channels/web/launch.ts";
import { createSetupServer, type SetupInput } from "./channels/web/setup.ts";
import { git } from "./git.ts";
import { findModelChoice, MODEL_CHOICES, providerOf } from "./models.ts";
import { createOneShotCompletion } from "./one-shot.ts";
import { DATA_DIR, PROFILE_PATH } from "./paths.ts";
import { readOwnerName } from "./profile.ts";
import { checkApiKey, writeSettings } from "./settings.ts";
import { shortReason } from "./status.ts";

const TRY_TIMEOUT_MS = 30_000;
const DEFAULT_OWNER_NAME = "用户";

/** 还没有可用的模型：打开设置页，等用户选好模型、填好能用的 key。 */
export async function runSetup(base: AppBase, current: string): Promise<void> {
	const { host, port, token: configuredToken, allowedHosts, openBrowser: shouldOpenBrowser } = base.config.web;
	const token = configuredToken ?? (await readOrCreateToken());
	const ownerName = await readOwnerName(PROFILE_PATH);
	// .env 里用 PA_MODEL 指定了模型，它优先于设置页的选择，所以只让填它的 key。
	const pinned = base.config.model ? findModelChoice(base.config.model) : undefined;
	const server = createSetupServer({
		token,
		host,
		port,
		allowedHosts,
		choices: pinned ? [pinned] : MODEL_CHOICES,
		current: findModelChoice(current) ? current : MODEL_CHOICES[0].spec,
		name: ownerName === DEFAULT_OWNER_NAME ? "" : ownerName,
		submit: (input) => trySetup(base, input),
	});
	let actualPort: number;
	try {
		actualPort = await server.listen();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
		// 和聊天页一样：已经开着一个就打开那个，不再启动第二个。
		console.log(alreadyRunningNotice(port));
		if (shouldOpenBrowser) openBrowser(pageUrl(host, port, token));
		process.exit(0);
	}
	console.log(`还没有可用的模型（${current}）。请在网页里选模型、填 key：`);
	console.log(printableUrl(host, actualPort, token, Boolean(configuredToken)));
	if (shouldOpenBrowser) openBrowser(pageUrl(host, actualPort, token));
	await server.done;
	await server.close();
	console.log("设置好了，正在启动助理。");
}

/** 用这个 key 真的问模型一句，通了才保存，免得存下一个用不了的 key。 */
export async function trySetup({ modelRuntime }: AppBase, input: SetupInput): Promise<string | undefined> {
	const problem = checkApiKey(input.apiKey);
	if (problem) return problem;
	const provider = providerOf(input.model);
	await modelRuntime.setRuntimeApiKey(provider, input.apiKey);
	const model = await pickModel(modelRuntime, input.model);
	if (!model) return `找不到模型 ${input.model}`;
	try {
		const ask = createOneShotCompletion({
			model,
			modelRuntime,
			cwd: process.cwd(),
			systemPrompt: "只回复一个字：好",
			timeoutMs: TRY_TIMEOUT_MS,
		});
		await ask("你好");
	} catch (error) {
		await modelRuntime.removeRuntimeApiKey(provider).catch(() => undefined);
		// 有的服务报错时会带上一部分 key，不能显示出来。
		const reason = shortReason((error instanceof Error ? error.message : String(error)).replaceAll(input.apiKey, "***"));
		console.log(`[设置] ${input.model} 试不通：${reason}`);
		return `这个 key 试不通：${explainFailure(reason)}`;
	}
	await writeSettings(DATA_DIR, { model: input.model, apiKey: input.apiKey });
	if (input.name) await saveOwnerName(input.name);
	return undefined;
}

/** 各家服务的报错五花八门，常见的几种换成人话，其余的原样给出。 */
export function explainFailure(reason: string): string {
	if (/\b401\b|\b403\b|unauthori[sz]ed|invalid[\s_-]*(api[\s_-]*key|auth)|incorrect api key|authentication/i.test(reason))
		return "key 不对，或者已经失效";
	if (/\b402\b|insufficient|balance|quota|余额|欠费/i.test(reason)) return "账户余额不足或额度用完了";
	if (/aborted|timeout|timed out|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed/i.test(reason))
		return "连不上这家服务（国内网络可能连不上海外的服务）";
	return reason;
}

/** 名字写进画像。和记忆变化分开提交，/undo 不会撤销它。 */
async function saveOwnerName(raw: string): Promise<void> {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: 去掉名字里的控制字符
	const name = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
	if (!name || name === (await readOwnerName(PROFILE_PATH))) return;
	const profile = JSON.parse((await readFile(PROFILE_PATH, "utf8")).replace(/^﻿/, ""));
	profile.basic = { ...(profile.basic ?? {}), name };
	await writeFile(PROFILE_PATH, `${JSON.stringify(profile, null, "\t")}\n`, "utf8");
	await git(DATA_DIR, "add", "profile.json");
	await git(DATA_DIR, "commit", "-q", "-m", `setup: 称呼设为“${name}”`);
}
