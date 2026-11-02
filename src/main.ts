import { startAssistant } from "./bootstrap.ts";
import { createTerminalChannel } from "./channels/terminal.ts";

const { assistant, modelName } = await startAssistant();
await createTerminalChannel().run(assistant, `已连接 ${modelName}。输入 /help 看可用的命令。`);
