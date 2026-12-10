import { describeMemoryChange, findLastMemoryChange, memoryHistory, undoMemoryChange } from "./memory/history.ts";
import { searchMemories } from "./memory/search.ts";
import { MEMORY_TYPES, type Memory, type MemoryType } from "./memory/store.ts";

export interface CommandContext {
	memoriesDir: string;
	readMemories: () => Promise<Memory[]>;
	/** 问用户一个是非题。撤销前先让用户看清要撤销哪一条。 */
	confirm: (question: string) => Promise<boolean>;
	/** 撤销成功后调用，让这段对话也知道这件事。 */
	onUndone: (description: string) => void;
	/** /status 显示的运行状况和花费。 */
	statusReport: () => Promise<string>;
}

const MEMORY_LIST_LIMIT = 100;
const TYPE_LABELS: Record<MemoryType, string> = { preference: "偏好", event: "事件", decision: "决定", fact: "事实", person: "人物" };

// 指令少而精：特色的三个放最上面，对外介绍也只讲这三个。
export const COMMAND_HELP = [
	"特色指令",
	"/memory [关键词]  看记住了什么；带关键词时连修改记录一起看",
	"/back [更正内容]  撤回上一条回答，这一轮的记忆变化也一起撤销",
	"/undo  撤销最近一次记忆变化，对话不变",
	"",
	"其他",
	"/new  开始新对话",
	"/incognito [on|off]  开关不记模式",
	"/stop  打断正在写的回答",
	"/about [关键词]  打开记忆账本（网页）",
	"/connect  接入 Claude Code / Codex / Cursor 等其他 AI（网页）",
	"/import  只读扫描并勾选导入其他 AI 已有旧记忆（网页）",
	"/copy  复制个人背景上下文，粘贴给网页版 AI（网页）",
	"/export  导出记忆文档（网页）",
	"/theme  切换深浅色模式（网页）",
	"/status  看运行状况和花费",
	"/help  看所有指令",
].join("\n");

/** 处理用户的命令，这些不发给模型。和具体渠道无关，返回要显示的文字；用户取消时返回空，什么都不用说。 */
export async function runCommand(line: string, context: CommandContext): Promise<string> {
	const [name, ...rest] = line.trim().split(/\s+/);
	const argument = rest.join(" ");
	switch (name) {
		case "/memory":
			return listMemories(context, argument);
		// 已经合并进 /memory，不再列在帮助里，用过的人照样能用。
		case "/history":
			return showHistory(context, argument);
		case "/undo":
			return undo(context);
		// /cost 已经合并进 /status，用过的人照样能用。
		case "/cost":
		case "/status":
			return context.statusReport();
		case "/help":
			return COMMAND_HELP;
		default:
			return `不认识 ${name}。\n\n${COMMAND_HELP}`;
	}
}

/** 不带关键词时按类型分组列出；带关键词时列出相关记忆和它们的修改记录。 */
async function listMemories({ readMemories, memoriesDir }: CommandContext, keyword: string): Promise<string> {
	const active = (await readMemories()).filter((memory) => memory.status === "active");
	if (!keyword) {
		if (active.length === 0) return "还没有记忆。";
		const shown = active.slice(-MEMORY_LIST_LIMIT);
		const more = active.length > shown.length ? `（只显示最近 ${shown.length} 条，共 ${active.length} 条）\n\n` : "";
		const groups = MEMORY_TYPES.flatMap((type) => {
			const items = shown.filter((memory) => memory.type === type);
			return items.length > 0 ? [`${TYPE_LABELS[type]}（${items.length}）\n${items.map(memoryLine).join("\n")}`] : [];
		});
		return more + groups.join("\n\n");
	}

	const matched = searchMemories(active, keyword, MEMORY_LIST_LIMIT);
	const changes = await memoryHistory(memoriesDir, keyword);
	if (matched.length === 0 && changes.length === 0) return `没有和“${keyword}”相关的记忆。`;
	const sections = [matched.length > 0 ? `相关记忆\n${matched.map(memoryLine).join("\n")}` : "现在没有生效的相关记忆。"];
	if (changes.length > 0) sections.push(`修改记录\n${changes.map(changeLine).join("\n")}`);
	return sections.join("\n\n");
}

async function showHistory({ memoriesDir }: CommandContext, keyword: string): Promise<string> {
	const lines = await memoryHistory(memoriesDir, keyword || undefined);
	if (lines.length === 0) return keyword ? `没有和“${keyword}”相关的修改。` : "还没有修改历史。";
	return lines.map(changeLine).join("\n");
}

async function undo({ memoriesDir, confirm, onUndone }: CommandContext): Promise<string> {
	const change = await findLastMemoryChange(memoriesDir);
	if (!change) return "没有可以撤销的记忆变化。";
	const description = describeMemoryChange(change.subject);
	if (!(await confirm(`要撤销“${description}”吗？`))) return "";
	await undoMemoryChange(memoriesDir, change);
	onUndone(description);
	return `已撤销：${description}`;
}

/** 如：- [m001] 喜欢喝茶（11 月 2 日） */
function memoryLine(memory: Memory): string {
	const date = memory.source.match(/\d{4}-(\d{2})-(\d{2})/);
	const when = date ? `（${Number(date[1])} 月 ${Number(date[2])} 日）` : "";
	return `- [${memory.id}] ${memory.content}${when}`;
}

/** Git 的一行记录换成人看得懂的：2026-11-02 新增 m001 「喜欢喝茶」。撤销的那次写成“撤销了：……”。 */
function changeLine(line: string): string {
	const match = line.match(/^\S+ (\d{4}-\d{2}-\d{2}) (.*)$/);
	if (!match) return line;
	const [, date, subject] = match;
	const reverted = subject.match(/^Revert "(.*)"$/);
	return reverted ? `${date} 撤销了：${describeMemoryChange(reverted[1])}` : `${date} ${describeMemoryChange(subject)}`;
}
