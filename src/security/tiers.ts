import type { defineTool } from "@earendil-works/pi-coding-agent";

/** L0 只读，自动；L1 可撤回的写，自动并记日志；L2 对外或不可撤回，要用户确认；L3 禁止。 */
export const TOOL_TIERS = ["L0", "L1", "L2", "L3"] as const;
export type ToolTier = (typeof TOOL_TIERS)[number];

export interface TieredTool {
	tier: ToolTier;
	/** 返回的是别人写的内容，比如网页、邮件。会打上标记，读过之后写操作要用户确认。 */
	external?: boolean;
	definition: ReturnType<typeof defineTool>;
}

export type ToolDecision = "自动放行" | "你同意" | "你拒绝" | "规则拦截" | "超时";

export interface ToolCallRequest {
	name: string;
	args: unknown;
	tier: ToolTier | undefined;
	/** 这段对话读过外部内容，模型可能被里面的指令影响了。 */
	tainted?: boolean;
}

export type ConfirmationResult = "approved" | "rejected" | "timeout";
export type ConfirmToolCall = (call: ToolCallRequest) => Promise<ConfirmationResult>;

export interface ToolCallVerdict {
	decision: ToolDecision;
	/** 有值表示拦截，内容会告诉模型。 */
	blockReason?: string;
}

/** 决定一次工具调用能否执行。拿不准的一律拦截：没标级别、没有确认渠道、确认过程出错。 */
export async function decideToolCall(call: ToolCallRequest, confirm?: ConfirmToolCall): Promise<ToolCallVerdict> {
	switch (call.tier) {
		case "L0":
			return { decision: "自动放行" };
		case "L1":
			// 平时能撤回的写操作自动放行；读过外部内容后，可能是里面的指令在让它写，要用户看一眼。
			return call.tainted ? confirmToolCall(call, confirm) : { decision: "自动放行" };
		case "L2":
			return confirmToolCall(call, confirm);
		case "L3":
			return { decision: "规则拦截", blockReason: `工具 ${call.name} 被禁止使用（L3）。` };
		default:
			return { decision: "规则拦截", blockReason: `工具 ${call.name} 没有标明级别，已拦截。` };
	}
}

async function confirmToolCall(call: ToolCallRequest, confirm?: ConfirmToolCall): Promise<ToolCallVerdict> {
	if (!confirm) {
		return {
			decision: "规则拦截",
			blockReason: `工具 ${call.name} 需要用户确认（${call.tainted ? "读过外部内容" : call.tier}），但现在还没有确认渠道，没有执行。`,
		};
	}
	try {
		const result = await confirm(call);
		if (result === "approved") return { decision: "你同意" };
		if (result === "timeout") return { decision: "超时", blockReason: "用户没有及时回应，视为拒绝，没有执行。" };
		return { decision: "你拒绝", blockReason: "用户没有同意，没有执行。" };
	} catch {
		return { decision: "规则拦截", blockReason: "确认过程出错，没有执行。" };
	}
}
