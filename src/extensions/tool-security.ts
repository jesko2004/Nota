import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { appendAuditEntry } from "../security/audit.ts";
import { branchHasExternalContent, markExternal } from "../security/external.ts";
import { type ConfirmToolCall, decideToolCall, type TieredTool, type ToolDecision } from "../security/tiers.ts";

export interface ToolSecurityOptions {
	tools: TieredTool[];
	logsDir: string;
	/** L2 工具的确认渠道。没有时 L2 工具一律拦截。 */
	confirm?: ConfirmToolCall;
}

/** 注册带级别的工具，每次调用前按级别放行或拦截，调用结束后记一行审计日志。 */
export function createToolSecurityExtension({ tools, logsDir, confirm }: ToolSecurityOptions): ExtensionFactory {
	const tiers = new Map(tools.map((tool) => [tool.definition.name, tool.tier]));
	const byName = new Map(tools.map((tool) => [tool.definition.name, tool]));
	const externalTools = new Set(tools.filter((tool) => tool.external).map((tool) => tool.definition.name));

	return (pi) => {
		for (const tool of tools) pi.registerTool(tool.definition);

		const calls = new Map<string, { args: unknown; decision?: ToolDecision }>();

		pi.on("tool_execution_start", (event) => {
			calls.set(event.toolCallId, { args: event.args });
		});

		pi.on("tool_call", async (event, ctx) => {
			const tainted = branchHasExternalContent(ctx.sessionManager.getBranch(), externalTools);
			// 工具算问题时出错，就按级别处理，不因此拦住调用。
			const confirmation = await byName
				.get(event.toolName)
				?.confirmation?.(event.input)
				.catch(() => undefined);
			const verdict = await decideToolCall(
				{ name: event.toolName, args: event.input, tier: tiers.get(event.toolName), tainted, confirmation },
				confirm,
			);
			const call = calls.get(event.toolCallId);
			if (call) call.decision = verdict.decision;
			return verdict.blockReason ? { block: true, reason: verdict.blockReason } : undefined;
		});

		// 外部内容一进上下文就打上标记，模型和审计日志看到的都是标记过的。
		pi.on("tool_result", async (event) => {
			if (!externalTools.has(event.toolName)) return undefined;
			return {
				content: event.content.map((block) =>
					block.type === "text" ? { ...block, text: markExternal(block.text, event.toolName) } : block,
				),
			};
		});

		pi.on("tool_execution_end", async (event) => {
			const call = calls.get(event.toolCallId);
			calls.delete(event.toolCallId);
			try {
				await appendAuditEntry(logsDir, {
					time: new Date().toISOString(),
					tool: event.toolName,
					tier: tiers.get(event.toolName) ?? null,
					decision: call?.decision ?? "未执行",
					args: call?.args,
					result: resultText(event.result),
					isError: event.isError,
					durationMs: event.durationMs ?? null,
				});
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				console.warn(`[审计] 工具 ${event.toolName} 的日志写入失败：${reason}`);
			}
		});
	};
}

function resultText(result: { content?: { type: string; text?: string }[] } | undefined): string {
	return (result?.content ?? []).map((block) => (block.type === "text" ? block.text : `[${block.type}]`)).join("\n");
}
