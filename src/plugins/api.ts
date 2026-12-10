import type { Assistant } from "../assistant.ts";
import type { SetupInput } from "../channels/web/setup.ts";
import type { AppConfig } from "../config.ts";
import type { MemoryRepository } from "../memory/repository.ts";
import type { ModelChoice } from "../models.ts";
import type { TieredTool } from "../security/tiers.ts";

/** 网页工作台里可选的“配置模型 key”桥接：零 key 启动后也能随时填 key 开启内置对话。 */
export interface WebSetupBridge {
	options(): Promise<{ choices: ModelChoice[]; current: string; name: string }>;
	submit(input: SetupInput): Promise<string | undefined>;
}

/** 插件能用到的东西。 */
export interface PluginContext {
	config: AppConfig;
	memories: MemoryRepository;
	dataDir: string;
	logsDir: string;
	/** 后台有事要告诉用户时调用，用户下次说话时会看到，只说一次。 */
	alert(text: string): void;
}

/** 到点自己做的事，比如备份。定时器要 unref，不能拦住程序退出。 */
export interface Service {
	id: string;
	start(assistant: Assistant): void | Promise<void>;
	/** /status 里显示的一行。 */
	status?(): string | Promise<string>;
}

export interface ChannelHost {
	assistant: Assistant;
	modelName: string;
	/** 可选的模型配置桥接：让网页工作台支持 0 key 启动后随时按需配置模型。 */
	setup?: WebSetupBridge;
	/** 让整个程序收尾退出。再调用一次就不等了，直接退出。message 是收尾前要说的话。 */
	quit(message?: string): void;
}

export interface RunningChannel {
	/** 停止接收消息。助理的对话由程序收尾，这里不用管。 */
	stop(): void | Promise<void>;
}

/** 用户跟助理说话的地方。发消息的接口是 channel.ts 里的 Channel，见 contract.test.ts。 */
export interface ChannelPlugin {
	id: string;
	/** 开始接收消息，收到后调用 host.assistant.handleMessage。 */
	start(host: ChannelHost): Promise<RunningChannel>;
}

export interface PluginApi {
	context: PluginContext;
	/** 工具：助理能做的事。必须标明级别，见 security/tiers.ts。 */
	registerTool(tool: TieredTool): void;
	registerService(service: Service): void;
	registerChannel(channel: ChannelPlugin): void;
}

/** 新增能力的统一入口：写一个插件，把它加进 plugins/builtin.ts 的列表，不用改核心代码。 */
export interface Plugin {
	id: string;
	register(api: PluginApi): void;
}

export const QUIT_NOTICE = "正在整理这段对话的记忆，请稍等。不想等的话再按一次。";
