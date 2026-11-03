import { createTerminalChannel } from "../channels/terminal.ts";
import type { Plugin } from "./api.ts";

/** 终端渠道：npm run chat。 */
export const terminalPlugin: Plugin = {
	id: "terminal",
	register(api) {
		api.registerChannel({
			id: "terminal",
			async start({ assistant, modelName, quit }) {
				const terminal = createTerminalChannel();
				// run 结束时已经收尾了这段对话，这里只是让程序退出。
				void terminal.run(assistant, `已连接 ${modelName}。输入 /help 看可用的命令。`).then(() => quit());
				return { stop: () => terminal.close() };
			},
		});
	},
};
