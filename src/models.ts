/** 设置页里可以选的模型。只有 DeepSeek 完整测试过，其他是 Pi 支持、能用，但助理没有专门测过。 */
export interface ModelChoice {
	/** provider/id，和 PA_MODEL 的写法一样。 */
	spec: string;
	label: string;
	/** 去哪里拿 key，设置页上显示给用户看。 */
	keyUrl: string;
	tested: boolean;
	/** 国内直连可能不通的，提醒一下。 */
	overseas?: boolean;
}

export const DEFAULT_MODEL = "deepseek/deepseek-flash";

export const MODEL_CHOICES: ModelChoice[] = [
	{ spec: DEFAULT_MODEL, label: "DeepSeek V4.1 Flash", keyUrl: "https://platform.deepseek.com/api_keys", tested: true },
	{ spec: "moonshotai-cn/kimi-k2.6", label: "Kimi K2.6", keyUrl: "https://platform.moonshot.cn/console/api-keys", tested: false },
	{ spec: "minimax-cn/MiniMax-M3", label: "MiniMax M3", keyUrl: "https://platform.minimaxi.com", tested: false },
	{ spec: "xiaomi/mimo-v2.6-flash", label: "小米 MiMo V2.6 Flash", keyUrl: "https://platform.xiaomimimo.com", tested: false },
	{
		spec: "zai/glm-5.3",
		label: "智谱 GLM-5.3（Z.ai 国际站）",
		keyUrl: "https://z.ai/manage-apikey/apikey-list",
		tested: false,
		overseas: true,
	},
	{ spec: "openai/gpt-5-mini", label: "OpenAI GPT-5 mini", keyUrl: "https://platform.openai.com/api-keys", tested: false, overseas: true },
	{
		spec: "anthropic/claude-haiku-5-5",
		label: "Claude Haiku 5.5",
		keyUrl: "https://console.anthropic.com/settings/keys",
		tested: false,
		overseas: true,
	},
	{
		spec: "google/gemini-3.5-flash",
		label: "Gemini 3.5 Flash",
		keyUrl: "https://aistudio.google.com/apikey",
		tested: false,
		overseas: true,
	},
];

export function findModelChoice(spec: string): ModelChoice | undefined {
	return MODEL_CHOICES.find((choice) => choice.spec === spec);
}

export function providerOf(spec: string): string {
	return spec.slice(0, spec.indexOf("/"));
}

/** /status 里模型后面的说明。 */
export function modelNote(spec: string): string {
	return findModelChoice(spec)?.tested ? "" : "（支持，未完整测试）";
}
