import { readFile } from "node:fs/promises";
import { profileLabel } from "./profile-suggestions.ts";

/** “关于我”页最上面的基本信息：名字和画像里填了的几项。 */
export interface AboutProfile {
	name: string;
	fields: { label: string; value: string }[];
}

// 时区、语言是给程序用的，名字放在标题里，这几项不列。
const HIDDEN = new Set(["basic.name", "basic.timezone", "basic.language"]);
const SECTIONS = ["basic", "preferences", "routine"];

/** 读画像，只列有中文名、而且填了的项。读不到时只有名字“用户”，不影响别的。 */
export async function readAboutProfile(profilePath: string | undefined): Promise<AboutProfile> {
	let profile: Record<string, unknown> = {};
	try {
		if (profilePath) profile = JSON.parse((await readFile(profilePath, "utf8")).replace(/^﻿/, "")) ?? {};
	} catch {
		// 用空的。
	}
	const basic = profile.basic as { name?: unknown } | undefined;
	const name = typeof basic?.name === "string" && basic.name.trim() ? basic.name.trim() : "用户";
	const fields: AboutProfile["fields"] = [];
	for (const section of SECTIONS) {
		const values = profile[section];
		if (typeof values !== "object" || values === null) continue;
		for (const [key, raw] of Object.entries(values)) {
			const path = `${section}.${key}`;
			const label = profileLabel(path);
			if (HIDDEN.has(path) || label === path) continue;
			const value = Array.isArray(raw) ? raw.filter((item) => typeof item === "string").join("、") : typeof raw === "string" ? raw : "";
			if (value.trim()) fields.push({ label, value: value.trim() });
		}
	}
	return { name, fields };
}
