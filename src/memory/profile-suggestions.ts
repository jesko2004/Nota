import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { commitFiles } from "../git.ts";
import { scrubText } from "../security/audit.ts";

/** 整理记忆时提出的画像修改，要用户点头才生效。 */
export interface ProfileSuggestion {
	path: string;
	value: string;
	reason?: string;
}

const LABELS: Record<string, string> = {
	"basic.name": "名字",
	"basic.city": "城市",
	"basic.timezone": "时区",
	"basic.language": "语言",
	"preferences.food": "饮食",
	"preferences.reply_style": "回答风格",
	"routine.quiet_hours": "免打扰时段",
};
const MAX_VALUE_LENGTH = 100;

export function profileLabel(path: string): string {
	return LABELS[path] ?? path;
}

/** 只留格式对的建议：只能改基本信息、偏好和作息里的一项文字，不能带密码这类内容。 */
export function validSuggestions(raw: unknown[]): ProfileSuggestion[] {
	const result: ProfileSuggestion[] = [];
	for (const item of raw) {
		if (typeof item !== "object" || item === null) continue;
		const { path, value, reason } = item as Record<string, unknown>;
		if (typeof path !== "string" || !/^(basic|preferences|routine)\.[a-z_]+$/.test(path)) continue;
		if (typeof value !== "string") continue;
		const text = value.trim();
		if (!text || text.length > MAX_VALUE_LENGTH || scrubText(text) !== text) continue;
		if (path === "basic.timezone" && !isValidTimeZone(text)) continue;
		result.push({ path, value: text, reason: typeof reason === "string" && reason.trim() ? reason.trim() : undefined });
	}
	return result;
}

/** 存起来等用户下次说话时问。同一项后来的建议覆盖前面的。 */
export async function savePendingSuggestions(file: string, suggestions: ProfileSuggestion[]): Promise<void> {
	if (suggestions.length === 0) return;
	const merged = new Map((await readPending(file)).map((item) => [item.path, item]));
	for (const item of suggestions) merged.set(item.path, item);
	await writeFile(file, `${JSON.stringify([...merged.values()], null, "\t")}\n`, "utf8");
}

export async function takePendingSuggestions(file: string): Promise<ProfileSuggestion[]> {
	const pending = await readPending(file);
	if (pending.length > 0) await writeFile(file, "[]\n", "utf8");
	return pending;
}

/** 画像里这一项现在的值。不是文字（比如列表）的返回 undefined：这类不让模型改。 */
export async function currentProfileValue(profilePath: string, path: string): Promise<string | undefined> {
	const profile = await readProfile(profilePath);
	const value = getPath(profile, path);
	if (value === undefined || value === null) return "";
	return typeof value === "string" ? value : undefined;
}

/**
 * 改画像并提交。提交信息用 memory: 开头，这样 /undo 和 /memory 的修改记录都能看到它。
 * 内容用中文引号，不用记忆的「」：撤销后提炼会拦截「」里的内容，不能因此拦掉所有提到这个城市的记忆。
 */
export async function applyProfileChange(profilePath: string, suggestion: ProfileSuggestion): Promise<void> {
	const profile = await readProfile(profilePath);
	setPath(profile, suggestion.path, suggestion.value);
	await writeFile(profilePath, `${JSON.stringify(profile, null, "\t")}\n`, "utf8");
	await commitFiles(
		dirname(profilePath),
		[basename(profilePath)],
		`memory: 画像 ${profileLabel(suggestion.path)} 改为“${suggestion.value}”`,
	);
}

async function readPending(file: string): Promise<ProfileSuggestion[]> {
	try {
		const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
		return Array.isArray(parsed) ? validSuggestions(parsed) : [];
	} catch {
		return [];
	}
}

async function readProfile(profilePath: string): Promise<Record<string, unknown>> {
	const parsed: unknown = JSON.parse((await readFile(profilePath, "utf8")).replace(/^﻿/, ""));
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("画像文件格式不对");
	return parsed as Record<string, unknown>;
}

function getPath(object: Record<string, unknown>, path: string): unknown {
	return path
		.split(".")
		.reduce<unknown>(
			(value, key) => (typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined),
			object,
		);
}

function setPath(object: Record<string, unknown>, path: string, value: string): void {
	const keys = path.split(".");
	let current = object;
	for (const key of keys.slice(0, -1)) {
		const next = current[key];
		if (typeof next !== "object" || next === null || Array.isArray(next)) current[key] = {};
		current = current[key] as Record<string, unknown>;
	}
	current[keys[keys.length - 1]] = value;
}

function isValidTimeZone(timeZone: string): boolean {
	try {
		new Intl.DateTimeFormat("en", { timeZone });
		return true;
	} catch {
		return false;
	}
}
