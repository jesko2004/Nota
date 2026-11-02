import { join } from "node:path";
import { registerFauxProvider } from "@earendil-works/pi-ai/compat";
import {
	type AgentSession,
	createAgentSession,
	DefaultResourceLoader,
	type ExtensionFactory,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";

export interface FauxSession {
	session: AgentSession;
	faux: ReturnType<typeof registerFauxProvider>;
	dispose(): void;
}

/** 用假模型跑真实的 Pi 会话：不花钱、不联网，脚本决定模型说什么、调什么工具。 */
export async function createFauxSession(
	dir: string,
	extensionFactories: ExtensionFactory[],
	tools: string[] = [],
): Promise<FauxSession> {
	const faux = registerFauxProvider();
	const model = faux.getModel();
	const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null });
	modelRuntime.registerProvider(model.provider, {
		baseUrl: model.baseUrl,
		apiKey: "faux-key",
		api: faux.api,
		models: faux.models.map((m) => ({
			id: m.id,
			name: m.name,
			api: m.api,
			reasoning: m.reasoning,
			input: m.input,
			inputLimits: m.inputLimits,
			cost: m.cost,
			contextWindow: m.contextWindow,
			maxTokens: m.maxTokens,
			baseUrl: m.baseUrl,
		})),
	});

	const settingsManager = SettingsManager.inMemory();
	const resourceLoader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager, extensionFactories });
	await resourceLoader.reload();

	const { session } = await createAgentSession({
		cwd: dir,
		agentDir: dir,
		model,
		modelRuntime,
		resourceLoader,
		settingsManager,
		tools,
		sessionManager: SessionManager.inMemory(dir),
	});

	return {
		session,
		faux,
		dispose() {
			session.dispose();
			faux.unregister();
		},
	};
}
