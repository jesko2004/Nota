import { readFile } from "node:fs/promises";

const DEFAULT_OWNER_NAME = "用户";

/** 读用户的名字，用在提示词和文字稿里。读不到时用“用户”，不影响别的功能。 */
export async function readOwnerName(profilePath: string): Promise<string> {
	try {
		const profile: unknown = JSON.parse((await readFile(profilePath, "utf8")).replace(/^﻿/, ""));
		const name = (profile as { basic?: { name?: unknown } } | null)?.basic?.name;
		return typeof name === "string" && name.trim() ? name.trim() : DEFAULT_OWNER_NAME;
	} catch {
		return DEFAULT_OWNER_NAME;
	}
}
