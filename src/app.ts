import { startAssistant } from "./bootstrap.ts";
import { QUIT_NOTICE, type RunningChannel } from "./plugins/api.ts";

/** 启动助理和指定的渠道，一直运行到用户退出。退出前先整理记忆。 */
export async function runApp(channelIds: string[]): Promise<void> {
	const { assistant, modelName, registry } = await startAssistant();
	const running: RunningChannel[] = [];

	let shuttingDown = false;
	const quit = async (message?: string) => {
		if (shuttingDown) {
			console.log("不等了，直接退出。这段对话没有整理，原文还在。");
			process.exit(1);
		}
		shuttingDown = true;
		if (message) console.log(message);
		await assistant.close();
		for (const channel of running) await channel.stop();
		process.exit(0);
	};

	const host = { assistant, modelName, quit: (message?: string) => void quit(message) };
	for (const id of channelIds) running.push(await registry.channel(id).start(host));
	// 渠道都启动了才开始后台任务：第二个助理启动时发现端口被占就会退出，不能让它也跑备份。
	await registry.startServices(assistant);

	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => void quit(QUIT_NOTICE));
}
