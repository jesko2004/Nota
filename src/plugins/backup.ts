import { backupData, startDailyJob } from "../background.ts";
import { backupAlert, describeBackup, readLastBackup, recordBackup, shortReason } from "../status.ts";
import type { Plugin } from "./api.ts";

/** 每晚提交数据并推到备份仓库，失败时告诉用户。 */
export const backupPlugin: Plugin = {
	id: "backup",
	register({ context, registerService }) {
		const { config, dataDir, logsDir, alert } = context;
		const remote = config.backupRemote;
		registerService({
			id: "backup",
			async start(assistant) {
				// 启动时也要看一眼：上次的提醒可能还没说，程序就重启了。
				if (remote) {
					const message = backupAlert(await readLastBackup(logsDir));
					if (message) alert(message);
				}
				startDailyJob(config.backupHour, () =>
					assistant.exclusive(async () => {
						try {
							await backupData({ dataDir, remote });
							await recordBackup(logsDir, { ok: true, pushed: Boolean(remote) });
						} catch (error) {
							const reason = shortReason(error instanceof Error ? error.message : String(error));
							await recordBackup(logsDir, { ok: false, pushed: false, error: reason });
							alert(`（备份失败：${reason}。明天会再试，发 /status 可以查看。）`);
							throw error;
						}
					}),
				);
			},
			status: async () => `备份：${describeBackup(await readLastBackup(logsDir), config.backupHour, Boolean(remote))}`,
		});
	},
};
