import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** 设置页保存的东西。key 是秘密：这个文件不进 Git、不跟着备份走，也不能打印出来。 */
export interface Settings {
	model: string;
	apiKey: string;
}

export const SETTINGS_FILE = "settings.json";

export function settingsPath(dataDir: string): string {
	return join(dataDir, SETTINGS_FILE);
}

/** 读不到或内容不对时返回 undefined，当作还没设置过。 */
export async function readSettings(dataDir: string): Promise<Settings | undefined> {
	try {
		const parsed: unknown = JSON.parse(await readFile(settingsPath(dataDir), "utf8"));
		const { model, apiKey } = (parsed ?? {}) as Record<string, unknown>;
		if (typeof model === "string" && model.includes("/") && typeof apiKey === "string" && apiKey) return { model, apiKey };
	} catch {}
	return undefined;
}

export async function writeSettings(dataDir: string, settings: Settings): Promise<void> {
	const path = settingsPath(dataDir);
	await writeFile(path, `${JSON.stringify(settings, null, "\t")}\n`, { encoding: "utf8", mode: 0o600 });
	// 文件已经存在时 mode 不生效，再设一次。Windows 上没有这个概念，失败也无妨。
	await chmod(path, 0o600).catch(() => undefined);
}

/** 检查用户在设置页填的内容，返回要显示的问题；没问题返回 undefined。 */
export function checkApiKey(apiKey: string): string | undefined {
	if (!apiKey) return "要填 key";
	if (apiKey.length > 300) return "key 太长了，检查一下是不是粘贴多了";
	if (/\s/.test(apiKey)) return "key 里不能有空格或换行";
	return undefined;
}
