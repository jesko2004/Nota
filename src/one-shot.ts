import {
	type CreateAgentSessionOptions,
	createAgentSession,
	DefaultResourceLoader,
	getAgentDir,
	type ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";

export interface OneShotOptions {
	model: NonNullable<CreateAgentSessionOptions["model"]>;
	modelRuntime: ModelRuntime;
	cwd: string;
	systemPrompt: string;
	timeoutMs: number;
}

/** 单独问模型一次：不带工具、不带扩展、不留会话文件，用于后台整理记忆这类活。 */
export function createOneShotCompletion(options: OneShotOptions): (prompt: string) => Promise<string> {
	return async (prompt) => {
		const resourceLoader = new DefaultResourceLoader({
			cwd: options.cwd,
			agentDir: getAgentDir(),
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
			systemPromptOverride: () => options.systemPrompt,
			appendSystemPromptOverride: () => [],
		});
		await resourceLoader.reload();

		const { session } = await createAgentSession({
			cwd: options.cwd,
			model: options.model,
			modelRuntime: options.modelRuntime,
			resourceLoader,
			tools: [],
			thinkingLevel: "off",
			sessionManager: SessionManager.inMemory(options.cwd),
		});

		// 网络卡住时不能一直等，发消息和切分都排在它后面。
		const timer = setTimeout(() => void session.abort(), options.timeoutMs);
		try {
			await session.prompt(prompt);
			const last = session.state.messages.at(-1);
			if (last?.role !== "assistant") throw new Error("模型没有回复");
			if (last.stopReason === "error" || last.stopReason === "aborted") {
				throw new Error(last.errorMessage ?? `模型调用未完成（${last.stopReason}）`);
			}
			return last.content.map((block) => (block.type === "text" ? block.text : "")).join("");
		} finally {
			clearTimeout(timer);
			session.dispose();
		}
	};
}
