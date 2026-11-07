import { describeMemoryChange, findLastMemoryChange, memoryHistory, undoMemoryChange } from "./memory/history.ts";
import { formatMemory, searchMemories } from "./memory/search.ts";
import type { Memory } from "./memory/store.ts";

export interface CommandContext {
	memoriesDir: string;
	readMemories: () => Promise<Memory[]>;
	/** 问用户一个是非题。撤销前先让用户看清要撤销哪一条。 */
	confirm: (question: string) => Promise<boolean>;
	/** 撤销成功后调用，让这段对话也知道这件事。 */
	onUndone: (description: string) => void;
	/** /cost 显示的用量和花费。 */
	usageReport: () => Promise<string>;
	/** /status 显示的运行状况。 */
	statusReport: () => Promise<string>;
}

const MEMORY_LIST_LIMIT = 100;

export const COMMAND_HELP = [
	"/new 开始新对话",
	"/memory [关键词] 看记忆",
	"/history [关键词] 看修改历史",
	"/undo 撤销最近一次记忆变化，对话不变",
	"/back [更正内容] 撤回上一条回答，这一轮的记忆变化也一起撤销。直接说“这条说错了”也可以",
	"/cost 看用量和花费",
	"/status 看运行状况",
	"exit 退出",
].join("\n");

/** 处理用户的命令，这些不发给模型。和具体渠道无关，返回要显示的文字；用户取消时返回空，什么都不用说。 */
export async function runCommand(line: string, context: CommandContext): Promise<string> {
	const [name, ...rest] = line.trim().split(/\s+/);
	const argument = rest.join(" ");
	switch (name) {
		case "/memory":
			return listMemories(context, argument);
		case "/history":
			return showHistory(context, argument);
		case "/undo":
			return undo(context);
		case "/cost":
			return context.usageReport();
		case "/status":
			return context.statusReport();
		case "/help":
			return COMMAND_HELP;
		default:
			return `不认识 ${name}。可以用的命令：\n${COMMAND_HELP}`;
	}
}

async function listMemories({ readMemories }: CommandContext, keyword: string): Promise<string> {
	const active = (await readMemories()).filter((memory) => memory.status === "active");
	const memories = keyword ? searchMemories(active, keyword, MEMORY_LIST_LIMIT) : active.slice(-MEMORY_LIST_LIMIT);
	if (memories.length === 0) return keyword ? `没有和“${keyword}”相关的记忆。` : "还没有记忆。";
	const more = !keyword && active.length > memories.length ? `（只显示最近 ${memories.length} 条，共 ${active.length} 条）\n` : "";
	return more + memories.map(formatMemory).join("\n");
}

async function showHistory({ memoriesDir }: CommandContext, keyword: string): Promise<string> {
	const lines = await memoryHistory(memoriesDir, keyword || undefined);
	if (lines.length === 0) return keyword ? `没有和“${keyword}”相关的修改。` : "还没有修改历史。";
	return lines.join("\n");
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
