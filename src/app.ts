import { connectModel, prepareApp, startAssistant } from "./bootstrap.ts";
import { findModelChoice } from "./models.ts";
import { QUIT_NOTICE, type RunningChannel } from "./plugins/api.ts";
import { runSetup } from "./setup.ts";

/** 启动助理和指定的渠道，一直运行到用户退出。退出前先整理记忆。 */
export async function runApp(channelIds: string[]): Promise<void> {
	const base = await prepareApp();
	let connected = await connectModel(base);
	// PA_MODEL 指定的模型不在设置页的列表里，设置页帮不上忙，照旧报错退出。
	const canSetup = !base.config.model || findModelChoice(base.config.model);
	if (!connected.model && canSetup && channelIds.includes("web")) {
		// 第一次用：先在网页上设置。设置页已经开着，聊天页起来后它会自己刷新，不用再开一个浏览器窗口。
		await runSetup(base, connected.spec);
		connected = await connectModel(base);
		base.config = { ...base.config, web: { ...base.config.web, openBrowser: false } };
	}
	const { assistant, modelName, registry } = await startAssistant(base, connected);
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
	// Windows 托盘启动时：托盘点“退出”就关掉给助理的输入，助理照常整理完记忆再退出。
	// 只在托盘启动时这样做：Docker 里没有输入，一启动就会读到结尾。
	if (process.env.PA_TRAY === "1") {
		process.stdin.on("end", () => void quit(QUIT_NOTICE));
		process.stdin.resume();
	}
}
