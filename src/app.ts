import { connectModel, prepareApp, startAssistant } from "./bootstrap.ts";
import { QUIT_NOTICE, type RunningChannel } from "./plugins/api.ts";

/** 启动助理和指定的渠道，一直运行到用户退出。网页渠道支持 0 key 直接进入记忆工作台。 */
export async function runApp(channelIds: string[]): Promise<void> {
	const base = await prepareApp();
	const connected = await connectModel(base);
	const { assistant, modelName, registry, setup } = await startAssistant(base, connected, {
		allowNoModel: channelIds.includes("web"),
	});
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

	const host = { assistant, modelName, setup, quit: (message?: string) => void quit(message) };
	for (const id of channelIds) running.push(await registry.channel(id).start(host));
	// 渠道都启动了才开始后台任务：第二个助理启动时发现端口被占就会退出，不能让它也跑备份。
	await registry.startServices(assistant);

	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => void quit(QUIT_NOTICE));
	// Windows 托盘启动时：托盘点“退出”就关掉给助理的输入，助理照常整理完记忆再退出。
	// 只在托盘启动时这样做：Docker 里没有输入，一启动就会读到结尾。
	if (process.env.PA_TRAY === "1") {
		process.stdin.on("end", () => void quit(QUIT_NOTICE));
		process.stdin.resume();
	}
}
