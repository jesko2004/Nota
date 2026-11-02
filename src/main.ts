import { createInterface } from "node:readline";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { createAssistantSession, DEFAULT_MODEL, pickModel } from "./agent.ts";
import { type CitationFilter, createCitationFilter, formatCitations, shownMemoryIds } from "./citations.ts";
import { runCommand } from "./commands.ts";
import { createConversation } from "./conversation.ts";
import { createExtractBeforeCompactExtension } from "./extensions/extract-before-compact.ts";
import { createMemoryExtractor, type ExtractionSummary } from "./memory/extraction.ts";
import { createMemoryRepository } from "./memory/repository.ts";
import { createOneShotCompletion } from "./one-shot.ts";
import { EXTRACT_PROMPT_PATH, LOGS_DIR, MEMORIES_DIR, PROFILE_PATH, SESSIONS_DIR, SYSTEM_PROMPT_PATH } from "./paths.ts";
import { readOwnerName } from "./profile.ts";
import { askYesNo, createTerminalConfirm } from "./terminal-confirm.ts";

const DAILY_CUT_HOUR = Number(process.env.PA_DAILY_CUT_HOUR ?? 4);
const EXTRACT_TIMEOUT_MS = 90_000;
const MODEL_SPEC = process.env.PA_MODEL ?? DEFAULT_MODEL;

try {
	process.loadEnvFile(".env");
} catch {
	console.error("没有找到 .env 文件。请在 app 文件夹里新建 .env，写一行 DEEPSEEK_API_KEY=你的key。");
	process.exit(1);
}

const modelRuntime = await ModelRuntime.create();
const model = await pickModel(modelRuntime, MODEL_SPEC);
if (!model) {
	console.error(`找不到可用的模型 ${MODEL_SPEC}。请检查 .env 里的 API key。`);
	process.exit(1);
}

const cwd = process.cwd();
const memories = createMemoryRepository(MEMORIES_DIR);

const extractMemories = createMemoryExtractor({
	memoriesDir: MEMORIES_DIR,
	promptPath: EXTRACT_PROMPT_PATH,
	logsDir: LOGS_DIR,
	ownerName: () => readOwnerName(PROFILE_PATH),
	complete: createOneShotCompletion({
		model,
		modelRuntime,
		cwd,
		systemPrompt: "你负责整理记忆，只按要求输出 JSON。",
		timeoutMs: EXTRACT_TIMEOUT_MS,
	}),
});

function describeExtraction({ added, updated, invalidated }: ExtractionSummary): string {
	const parts = [
		added > 0 ? `新增 ${added} 条` : "",
		updated > 0 ? `更新 ${updated} 条` : "",
		invalidated > 0 ? `作废 ${invalidated} 条` : "",
	].filter(Boolean);
	return parts.length > 0 ? `（记忆整理完了：${parts.join("，")}）` : "（整理完了，没有需要记的）";
}

// 提示符开头不能带换行：多行提示符重绘时光标会上移一行，把刚打印的通知擦掉。
const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "你：" });
// 模型回答期间输入流可能已关闭（Ctrl+D、管道结束），这时再 prompt 会抛错。
let inputClosed = false;
rl.once("close", () => {
	inputClosed = true;
});

function showPrompt() {
	if (inputClosed) return;
	console.log();
	// true 保留用户正在输入的内容，自动切分的通知可能在打字时出现。
	rl.prompt(true);
}

// 自动切分的定时器不会拦住退出，但 Ctrl+C 要走到下面的收尾，这段对话才会正常结束。
rl.on("SIGINT", () => rl.close());

const confirm = createTerminalConfirm(rl);

// 当前这段对话的会话和“依据”过滤器，切分时换新的。
let currentSession: Awaited<ReturnType<typeof createAssistantSession>> | undefined;
let citationFilter: CitationFilter = createCitationFilter();

// /undo 只改记忆文件，这段对话的上下文里还留着原话，模型和结束时的提炼都不知道它不算数了，所以要告诉它们。
let undoneInConversation: string[] = [];
let undoNotices: string[] = [];

function recordUndo(description: string) {
	undoneInConversation.push(description);
	undoNotices.push(`用户刚撤销了这次记忆变化：${description}。它已经不算数，这段对话里之前相关的话也不要再当成事实，以记忆库现在的内容为准。`);
}

function takeUndoNotices(): string[] {
	const notices = undoNotices;
	undoNotices = [];
	return notices;
}

async function createSession() {
	const session = await createAssistantSession({
		model: model as NonNullable<typeof model>,
		modelRuntime,
		cwd,
		profilePath: PROFILE_PATH,
		promptPath: SYSTEM_PROMPT_PATH,
		logsDir: LOGS_DIR,
		memories,
		sessionManager: SessionManager.create(cwd, SESSIONS_DIR),
		confirm,
		takeNotices: takeUndoNotices,
		extraExtensions: [
			createExtractBeforeCompactExtension((messages, sessionId) =>
				extractMemories(messages, sessionId, undoneInConversation),
			),
		],
	});

	session.subscribe((event) => {
		if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
			process.stdout.write(citationFilter.feed(event.assistantMessageEvent.delta));
		}
		if (event.type === "message_end" && event.message.role === "assistant") {
			process.stdout.write(citationFilter.flush());
			if (event.message.stopReason === "error") {
				console.error(`\n模型调用失败：${event.message.errorMessage ?? "未知错误"}。请检查网络和账户余额。`);
			}
		}
	});
	currentSession = session;
	return session;
}

/** 回答结束后显示依据：去掉编造的编号，换成人能看懂的写法。 */
async function printCitations() {
	const tokens = citationFilter.citations();
	citationFilter = createCitationFilter();
	if (tokens.length === 0 || !currentSession) return;
	const line = formatCitations(tokens, await memories.read(), shownMemoryIds(currentSession.state.messages));
	if (line) console.log(process.stdout.isTTY ? `\x1b[2m${line}\x1b[0m` : line);
}

const conversation = await createConversation({
	createSession,
	logsDir: LOGS_DIR,
	dailyCutHour: DAILY_CUT_HOUR,
	async onSessionEnd(messages, _reason, sessionId) {
		console.log("\n（正在整理这段对话的记忆……）");
		const summary = await extractMemories(messages, sessionId, undoneInConversation);
		undoneInConversation = [];
		undoNotices = [];
		if (summary) console.log(describeExtraction(summary));
		return summary;
	},
	onAutoCut() {
		console.log("\n（到了每日切分时间，已开始新对话）");
		showPrompt();
	},
});

console.log(`已连接 ${model.provider}/${model.id}。输入 /help 看可用的命令。`);
showPrompt();

for await (const line of rl) {
	const text = line.trim();
	if (text === "exit") break;
	if (text === "/new") {
		console.log((await conversation.cut("manual")) ? "已开始新对话。" : "现在就是新对话。");
	} else if (text.startsWith("/")) {
		try {
			const context = {
				memoriesDir: MEMORIES_DIR,
				readMemories: () => memories.read(),
				confirm: async (question: string) => (await askYesNo(rl, question)) === "approved",
				onUndone: recordUndo,
			};
			console.log(await conversation.exclusive(() => runCommand(text, context)));
		} catch (error) {
			console.error(error instanceof Error ? error.message : String(error));
		}
	} else if (text) {
		try {
			process.stdout.write("助理：");
			await conversation.send(text);
			process.stdout.write("\n");
			await printCitations();
		} catch (error) {
			console.error(`\n出错了：${error instanceof Error ? error.message : String(error)}`);
		}
	}
	showPrompt();
}

rl.close();
await conversation.close();
