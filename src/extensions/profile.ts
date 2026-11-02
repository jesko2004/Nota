import { readFile } from "node:fs/promises";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

const SECTION_NAME = "owner_profile";
const SECTION_INTRO = "下面是主人（正在和你对话的人）的资料。回答时直接使用，不要再问资料里已有的信息。";

/** 每次对话前重新读取画像文件，放进系统提示词，所以改了文件下一句就生效。 */
export function createProfileExtension(profilePath: string): ExtensionFactory {
	return (pi) => {
		// 文件存到一半或写错时沿用上一份，助理不会因为一个逗号突然不认识主人。
		let lastGood: string | undefined;

		pi.on("before_agent_start", async (event) => {
			try {
				lastGood = await readProfile(profilePath);
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				console.warn(`\n[画像] 读取 ${profilePath} 失败：${reason}`);
			}
			if (lastGood) event.systemPromptOptions.sections[SECTION_NAME] = `${SECTION_INTRO}\n${lastGood}`;
		});
	};
}

async function readProfile(profilePath: string): Promise<string> {
	const raw = await readFile(profilePath, "utf8");
	// Windows 记事本可能保存成带 BOM 的 UTF-8，JSON.parse 不接受 BOM。
	return JSON.stringify(JSON.parse(raw.replace(/^﻿/, "")), null, 2);
}
