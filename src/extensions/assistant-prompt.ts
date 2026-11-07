import { readFile } from "node:fs/promises";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { MemoryRepository } from "../memory/repository.ts";
import { formatMemory, searchMemories, topMemories } from "../memory/search.ts";
import type { Memory } from "../memory/store.ts";
import { EXTERNAL_CONTENT_RULE } from "../security/external.ts";

export interface AssistantPromptOptions {
	profilePath: string;
	promptPath: string;
	memories: Pick<MemoryRepository, "read">;
	/** 取走要告诉模型的事，只说一次。比如用户刚撤销了一条记忆。 */
	takeNotices?: () => string[];
	/** 有返回外部内容的工具时加上防注入规则。 */
	externalContentRule?: boolean;
	/** 模型能用的工具名称。有的话写进提示词，让它知道哪些事做不到。 */
	toolLabels?: string[];
}

/** 能做的事从工具列表生成，以后加了工具这里自动跟着变，不会说漏或说多。 */
export function capabilityRule(labels: string[]): string {
	return [
		"## 你能做的事",
		`你现在能用的工具只有：${labels.join("、")}。除此之外的事都做不到，比如发消息、打电话、发邮件、订票、下单、设提醒、操作别的软件。`,
		"- 用户让你做做不到的事：第一句话就直说做不到，再给替代办法，比如帮用户写好要发的话。",
		"- 不要拿“记下来”代替用户真正要你做的事，也不要假装做了。",
		"- 工具没有真的调用成功，就不要说“已经记下了”“已经作废了”。",
	].join("\n");
}

interface Profile {
	basic?: { name?: unknown; timezone?: unknown };
	routine?: { quiet_hours?: unknown };
}

const TURN_CONTEXT_TYPE = "turn_context";
const MAX_INJECTED_MEMORIES = 8;
const FALLBACK_MEMORIES = 3;
// 提示词文件丢了也不能退回 Pi 默认的编程助手身份。
const FALLBACK_TEMPLATE = "你是 {{owner_name}} 的私人助理。回答简洁直接。\n\n关于用户：\n{{profile}}";

/**
 * 每次对话前重读提示词和画像，换掉 Pi 默认的编程助手提示词，改了文件下一句就生效。
 *
 * 当前时间和相关记忆不放进系统提示词，而是跟在用户这句话后面：DeepSeek 不支持对话中途的系统消息，
 * 系统提示词一变，Pi 就要重发开头，整段对话的缓存都会失效，缓存命中的单价相差约 50 倍。
 */
export function createAssistantPromptExtension({
	profilePath,
	promptPath,
	memories,
	takeNotices,
	externalContentRule,
	toolLabels,
}: AssistantPromptOptions): ExtensionFactory {
	const rules = [
		toolLabels && toolLabels.length > 0 ? capabilityRule(toolLabels) : "",
		externalContentRule ? EXTERNAL_CONTENT_RULE : "",
	].filter(Boolean);
	return (pi) => {
		// 文件存到一半或写错时沿用上一份，助理不会因为一个逗号突然不认识用户。
		let template = FALLBACK_TEMPLATE;
		let profile: Profile | undefined;

		pi.on("before_agent_start", async (event) => {
			template = (await readOrWarn(promptPath, (raw) => raw)) ?? template;
			profile = (await readOrWarn(profilePath, (raw) => JSON.parse(raw) as Profile)) ?? profile;
			event.systemPromptOptions.customPrompt = [renderPrompt(template, profile), ...rules].join("\n\n");

			if (event.messageType !== "user") return undefined;
			const related = await relatedMemories(memories, event.prompt);
			return {
				message: {
					customType: TURN_CONTEXT_TYPE,
					content: renderTurnContext(profile, related, takeNotices?.() ?? []),
					display: false,
					// 记下这句话实际带上了哪些编号，以后用来校验模型标的依据是不是编造的。
					details: { memoryIds: related.map((memory) => memory.id) },
				},
			};
		});
	};
}

// 记忆读不出来也不该让这句话发不出去，这次就不带记忆。
async function relatedMemories(memories: Pick<MemoryRepository, "read">, prompt: string): Promise<Memory[]> {
	try {
		const active = (await memories.read()).filter((memory) => memory.status === "active");
		const found = searchMemories(active, prompt, MAX_INJECTED_MEMORIES);
		return found.length > 0 ? found : topMemories(active, FALLBACK_MEMORIES);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		console.warn(`\n[记忆] 读取失败，这句话没有带上记忆：${reason}`);
		return [];
	}
}

async function readOrWarn<T>(path: string, parse: (raw: string) => T): Promise<T | undefined> {
	try {
		// Windows 记事本可能保存成带 BOM 的 UTF-8，JSON.parse 不接受 BOM。
		return parse((await readFile(path, "utf8")).replace(/^﻿/, ""));
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		console.warn(`\n[提示词] 读取 ${path} 失败：${reason}`);
		return undefined;
	}
}

function renderPrompt(template: string, profile: Profile | undefined): string {
	const values: Record<string, string> = {
		owner_name: text(profile?.basic?.name) ?? "用户",
		profile: profile ? JSON.stringify(profile, null, 2) : "（暂无）",
		timezone: timezoneOf(profile),
		quiet_hours: text(profile?.routine?.quiet_hours) ?? "未设置",
	};
	// 一次替换完：画像内容里即使写了 {{timezone}} 这样的字样，也不会被再替换一遍。
	return template.replace(/\{\{(\w+)\}\}/g, (placeholder, name: string) => values[name] ?? placeholder);
}

function renderTurnContext(profile: Profile | undefined, memories: Memory[], notices: string[]): string {
	const timezone = timezoneOf(profile);
	const now = new Intl.DateTimeFormat("zh-CN", {
		timeZone: timezone,
		dateStyle: "full",
		timeStyle: "short",
		hourCycle: "h23",
	}).format(new Date());
	const lines = [`当前时间：${now}（${timezone}）`];
	if (memories.length > 0) lines.push("可能相关的记忆：", ...memories.map(formatMemory));
	lines.push(...notices);
	return `<turn_context>\n${lines.join("\n")}\n</turn_context>`;
}

function timezoneOf(profile: Profile | undefined): string {
	const timezone = text(profile?.basic?.timezone);
	const fallback = Intl.DateTimeFormat().resolvedOptions().timeZone;
	if (!timezone) return fallback;
	try {
		new Intl.DateTimeFormat("zh-CN", { timeZone: timezone });
		return timezone;
	} catch {
		return fallback;
	}
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value : undefined;
}
