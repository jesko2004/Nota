import type { Plugin } from "./api.ts";
import { backupPlugin } from "./backup.ts";
import { heartbeatPlugin } from "./heartbeat.ts";
import { memoryPlugin } from "./memory.ts";
import { terminalPlugin } from "./terminal.ts";
import { webPlugin } from "./web.ts";
import { webPagePlugin } from "./web-page.ts";
import { webSearchPlugin } from "./web-search.ts";

/** 助理带的全部能力。新增工具、渠道或后台服务，写好插件后加在这里。后台服务按这个顺序显示在 /status 里。 */
export const BUILTIN_PLUGINS: Plugin[] = [
	memoryPlugin,
	webSearchPlugin,
	webPagePlugin,
	backupPlugin,
	heartbeatPlugin,
	webPlugin,
	terminalPlugin,
];
