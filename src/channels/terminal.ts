import { createInterface, type Interface as ReadlineInterface } from "node:readline";
import { Writable } from "node:stream";
import type { Assistant } from "../assistant.ts";
import type { Channel, ChannelReply } from "../channel.ts";

export interface TerminalChannel extends Channel {
	/** 不断读输入并交给助理，直到用户退出。结束时收尾这段对话。 */
	run(assistant: Assistant, banner: string): Promise<void>;
	/** 不走 run 单独用它时，用完要关掉，否则程序不会退出。 */
	close(): void;
}

export interface TerminalStreams {
	input: NodeJS.ReadableStream;
	output: NodeJS.WritableStream & { isTTY?: boolean };
}

/** 终端渠道。 */
export function createTerminalChannel(streams: TerminalStreams = { input: process.stdin, output: process.stdout }): TerminalChannel {
	const { input, output } = streams;
	// 回答期间用户也能打字，但 readline 每收到一个键就会重画“你：”，和“助理：”混在一行。
	// 所以这段时间让它只收键、不显示，等回答完由提示符把打的字一起显示出来。
	let silent = false;
	const screen = new Writable({
		write(chunk, encoding, done) {
			// 马上算写完：等回调的话后面的内容要排队，顺序会和直接打印的内容错开。
			if (!silent) output.write(chunk, encoding);
			done();
		},
	}) as Writable & { isTTY?: boolean; columns?: number; rows?: number };
	screen.isTTY = output.isTTY;
	const sized = output as { columns?: number; rows?: number };
	Object.defineProperty(screen, "columns", { get: () => sized.columns });
	Object.defineProperty(screen, "rows", { get: () => sized.rows });
	// 提示符开头不能带换行：多行提示符重绘时光标会上移一行，把刚打印的通知擦掉。
	const rl = createInterface({ input, output: screen, prompt: "你：", terminal: Boolean(output.isTTY) });
	let closed = false;
	// 正在处理一句话时不显示提示符，处理完由 run 显示；等输入时收到通知要自己补上。
	let waitingForInput = false;
	// 回答期间打完按了回车的话，当时没有显示，轮到它时要补上。
	let unshownLines = 0;

	rl.once("close", () => {
		closed = true;
	});
	rl.on("line", () => {
		if (silent) unshownLines++;
	});
	// 定时器不会拦住退出，但 Ctrl+C 要走到 run 的收尾，这段对话才会正常结束。
	rl.on("SIGINT", () => rl.close());

	const print = (text: string) => output.write(`${text}\n`);
	const showPrompt = () => {
		if (closed) return;
		silent = false;
		print("");
		// true 保留用户正在输入的内容，通知可能在打字时出现。
		rl.prompt(true);
	};
	const dim = (text: string) => (output.isTTY ? `\x1b[2m${text}\x1b[0m` : text);

	return {
		beginReply: () => createTerminalReply(output, dim),
		async send(text) {
			if (!waitingForInput) {
				print(text);
				return;
			}
			print(`\n${text}`);
			showPrompt();
		},
		async confirm(request, signal) {
			for (const line of request.details ?? []) print(line);
			// 问问题时要能看到输入。之前打了一半的字不能算进回答里。
			const wasSilent = silent;
			silent = false;
			const typing = rl as unknown as { line: string; cursor: number };
			typing.line = "";
			typing.cursor = 0;
			const answer = await askYesNo(rl, `${request.question} (y/n) `, signal);
			silent = wasSilent;
			return answer;
		},
		async run(assistant, banner) {
			print(banner);
			waitingForInput = true;
			showPrompt();
			for await (const line of rl) {
				if (line.trim() === "exit") break;
				waitingForInput = false;
				silent = true;
				if (unshownLines > 0) {
					unshownLines--;
					print(`你：${line}`);
				}
				await assistant.handleMessage(line, this);
				waitingForInput = true;
				showPrompt();
			}
			waitingForInput = false;
			rl.close();
			await assistant.close();
		},
		close: () => rl.close(),
	};
}

// “助理：”等第一个字来了才打印：发消息前可能先切分、先打印整理记忆的提示。
function createTerminalReply(output: TerminalStreams["output"], dim: (text: string) => string): ChannelReply {
	let started = false;
	return {
		write(text) {
			if (!text) return;
			if (!started) output.write("助理：");
			started = true;
			output.write(text);
		},
		async end(footer) {
			if (started && !footer) output.write("\n");
			if (started && footer) output.write(`\n${dim(footer.text)}\n`);
		},
	};
}

function askYesNo(rl: ReadlineInterface, question: string, signal: AbortSignal): Promise<"approved" | "rejected"> {
	return new Promise((resolve) => {
		const onClose = () => resolve("rejected");
		rl.once("close", onClose);
		signal.addEventListener("abort", () => rl.off("close", onClose));
		try {
			// 问题只写一行，原因同提示符。
			rl.question(question, { signal }, (answer) => {
				rl.off("close", onClose);
				resolve(/^(y|yes|是|同意)$/i.test(answer.trim()) ? "approved" : "rejected");
			});
		} catch {
			rl.off("close", onClose);
			resolve("rejected");
		}
	});
}
