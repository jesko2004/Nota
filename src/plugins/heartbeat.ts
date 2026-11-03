import { startHeartbeat } from "../background.ts";
import type { Plugin } from "./api.ts";

/** 定时向监控服务报平安。没设地址时什么都不做。 */
export const heartbeatPlugin: Plugin = {
	id: "heartbeat",
	register({ context, registerService }) {
		const url = context.config.heartbeatUrl;
		let failing = false;
		registerService({
			id: "heartbeat",
			start() {
				if (!url) return;
				startHeartbeat(url, undefined, (ok) => {
					failing = !ok;
				});
			},
			status() {
				if (!url) return "心跳：没设置";
				return failing ? "心跳：发送失败" : "心跳：正常";
			},
		});
	},
};
