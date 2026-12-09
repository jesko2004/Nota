import {
	type CreateAgentSessionOptions,
	createAgentSession,
	DefaultResourceLoader,
	type ExtensionFactory,
	getAgentDir,
	type ModelRuntime,
	type SessionManager,
} from "@earendil-works/pi-coding-agent";
import { createAssistantPromptExtension } from "./extensions/assistant-prompt.ts";
import { createIncognitoExtension } from "./extensions/incognito.ts";
import { createToolSecurityExtension } from "./extensions/tool-security.ts";
import type { MemoryRepository } from "./memory/repository.ts";
import type { ConfirmToolCall, TieredTool } from "./security/tiers.ts";

export type AssistantModel = NonNullable<CreateAgentSessionOptions["model"]>;

export interface AssistantSessionOptions {
	model: AssistantModel;
	modelRuntime: ModelRuntime;
	cwd: string;
	profilePath: string;
	promptPath: string;
	logsDir: string;
	memories: MemoryRepository;
	/** 模型能用的全部工具，都要标明级别。 */
	tools: TieredTool[];
	sessionManager: SessionManager;
	/** L2 工具的确认渠道。没有时 L2 工具一律拦截。 */
	confirm?: ConfirmToolCall;
	/** 取走要告诉模型的事，只说一次。 */
	takeNotices?: () => string[];
	extraExtensions?: ExtensionFactory[];
	/** 不记模式：会改记忆的工具一律拦下。 */
	incognito?: boolean;
}

/** 创建一个助理会话：私人助理提示词、带级别的工具和审计都在这里装好。聊天、实测和以后的渠道共用。 */
export async function createAssistantSession(options: AssistantSessionOptions) {
	// 没列在 tools 里的，包括 Pi 内置的 bash 和文件工具，模型都拿不到。
	const { tools } = options;

	const resourceLoader = new DefaultResourceLoader({
		cwd: options.cwd,
		agentDir: getAgentDir(),
		// AGENTS.md 是写给编程助手的项目规则，不属于私人助理。
		noContextFiles: true,
		extensionFactories: [
			// 排在工具安全检查前面，先拦下就不会再弹确认。
			...(options.incognito ? [createIncognitoExtension()] : []),
			createAssistantPromptExtension({
				profilePath: options.profilePath,
				promptPath: options.promptPath,
				memories: options.memories,
				takeNotices: options.takeNotices,
				externalContentRule: tools.some((tool) => tool.external),
				toolLabels: tools.map((tool) => tool.definition.label),
			}),
			createToolSecurityExtension({ tools, logsDir: options.logsDir, confirm: options.confirm }),
			...(options.extraExtensions ?? []),
		],
	});
	await resourceLoader.reload();

	const { session } = await createAgentSession({
		cwd: options.cwd,
		model: options.model,
		modelRuntime: options.modelRuntime,
		resourceLoader,
		tools: tools.map((tool) => tool.definition.name),
		sessionManager: options.sessionManager,
	});
	return session;
}

/** 按“provider/id”找可用的模型，比如 deepseek/deepseek-flash。找不到返回 undefined。 */
export async function pickModel(modelRuntime: ModelRuntime, spec: string): Promise<AssistantModel | undefined> {
	const available = await modelRuntime.getAvailable();
	return available.find((model) => `${model.provider}/${model.id}` === spec);
}
