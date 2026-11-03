import type { Writable } from "node:stream";
import type { Channel } from "../channel.ts";

/** 把回复直接打印出来，用于不开界面试用。没有人回答确认，所以一律拒绝，不会替用户同意任何操作。 */
export function createPrintChannel(output: Pick<Writable, "write"> = process.stdout): Channel {
	const print = (text: string) => output.write(`${text}\n`);
	return {
		beginReply() {
			let text = "";
			return {
				write(delta) {
					text += delta;
				},
				async end(footer) {
					print(`助理：${text.trim()}`);
					if (footer) print(footer.text);
				},
			};
		},
		async send(text) {
			print(text);
		},
		async confirm(request) {
			for (const line of request.details ?? []) print(line);
			print(`（需要确认，已自动拒绝：${request.question}）`);
			return "rejected";
		},
	};
}
