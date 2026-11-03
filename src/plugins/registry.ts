import type { Assistant } from "../assistant.ts";
import { type TieredTool, TOOL_TIERS } from "../security/tiers.ts";
import type { ChannelPlugin, Plugin, PluginContext, Service } from "./api.ts";

export interface PluginRegistry {
	tools: TieredTool[];
	/** 按名字找渠道，找不到时说明有哪些可用。 */
	channel(id: string): ChannelPlugin;
	startServices(assistant: Assistant): Promise<void>;
	/** 各后台服务在 /status 里显示的内容。 */
	statusLines(): Promise<string[]>;
}

/** 让每个插件登记自己的能力。有问题就启动失败并说清是哪个插件，不带着残缺的能力运行。 */
export function createPluginRegistry(plugins: Plugin[], context: PluginContext): PluginRegistry {
	const tools = new Map<string, TieredTool>();
	const services = new Map<string, Service>();
	const channels = new Map<string, ChannelPlugin>();
	const pluginIds = new Set<string>();

	const addUnique = <T>(items: Map<string, T>, kind: string, id: string, item: T) => {
		if (items.has(id)) throw new Error(`${kind} ${id} 重复了`);
		items.set(id, item);
	};

	for (const plugin of plugins) {
		try {
			if (pluginIds.has(plugin.id)) throw new Error("编号重复了");
			pluginIds.add(plugin.id);
			plugin.register({
				context,
				registerTool(tool) {
					// 没标级别的工具运行时也会被拦截，但不如一开始就发现。
					if (!TOOL_TIERS.includes(tool.tier)) throw new Error(`工具 ${tool.definition.name} 没有标明级别`);
					addUnique(tools, "工具", tool.definition.name, tool);
				},
				registerService: (service) => addUnique(services, "服务", service.id, service),
				registerChannel: (channel) => addUnique(channels, "渠道", channel.id, channel),
			});
		} catch (error) {
			throw new Error(`插件 ${plugin.id} 注册失败：${error instanceof Error ? error.message : String(error)}`);
		}
	}

	return {
		tools: [...tools.values()],
		channel(id) {
			const channel = channels.get(id);
			if (!channel) throw new Error(`没有渠道 ${id}，可以用的有：${[...channels.keys()].join("、")}`);
			return channel;
		},
		async startServices(assistant) {
			for (const service of services.values()) await service.start(assistant);
		},
		async statusLines() {
			const lines: string[] = [];
			for (const service of services.values()) {
				if (service.status) lines.push(await service.status());
			}
			return lines;
		},
	};
}
