import { alreadyRunningNotice, openBrowser, pageUrl, printableUrl, readOrCreateToken } from "../channels/web/launch.ts";
import { watchQuitKeys } from "../channels/web/quit-keys.ts";
import { createWebChannel } from "../channels/web/server.ts";
import { type Plugin, QUIT_NOTICE } from "./api.ts";

/** 网页渠道：npm run web，服务器上也用它。 */
export const webPlugin: Plugin = {
	id: "web",
	register(api) {
		const { host, port, token: configuredToken, allowedHosts, openBrowser: shouldOpenBrowser } = api.context.config.web;
		api.registerChannel({
			id: "web",
			async start({ assistant, modelName, setup, quit }) {
				const token = configuredToken ?? (await readOrCreateToken());
				const channel = createWebChannel({ assistant, token, host, port, allowedHosts, setup });

				try {
					const actualPort = await channel.listen();
					console.log(assistant.isChatReady() ? `已连接 ${modelName}。` : `已启动 Nota 记忆工作台（${modelName}）。`);
					console.log(`网页地址：${printableUrl(host, actualPort, token, Boolean(configuredToken))}`);
					// 在 Docker 里没有窗口可以按。
					if (process.stdin.isTTY) console.log("关闭助理：在这个窗口按 Ctrl+C 或 Q，会先整理这段对话的记忆。");
					if (shouldOpenBrowser) openBrowser(pageUrl(host, actualPort, token));
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
					// 已经开着一个了：打开那个就好。两个助理同时写记忆会撞编号，所以不再启动第二个。
					console.log(alreadyRunningNotice(port));
					if (shouldOpenBrowser) openBrowser(pageUrl(host, port, token));
					process.exit(0);
				}

				watchQuitKeys(process.stdin, () => quit(QUIT_NOTICE));
				return { stop: () => channel.close() };
			},
		});
	},
};
