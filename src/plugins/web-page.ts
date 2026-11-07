import { createWebPageTool } from "../tools/web-page.ts";
import type { Plugin } from "./api.ts";

/** 读网页：用户发链接，助理读正文。内容是外部的，会打标记，读过后写操作要确认。 */
export const webPagePlugin: Plugin = {
	id: "web-page",
	register(api) {
		api.registerTool(createWebPageTool());
	},
};
