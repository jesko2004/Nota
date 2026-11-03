import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// 不开网页试几句话，用的是真实模型，默认放在临时文件夹，不碰真实数据：
//   npm run try -- "你好" "/cost"
//   npm run try -- --data D:\某个文件夹 "你好"   数据留在这个文件夹，下次接着用

const args = process.argv.slice(2);
const dataFlag = args.indexOf("--data");
const keptDir = dataFlag === -1 ? undefined : args.splice(dataFlag, 2)[1];
if (args.length === 0 || (dataFlag !== -1 && !keptDir)) {
	console.log('用法：npm run try -- [--data 文件夹] "第一句话" "第二句话"');
	process.exit(1);
}

const dataDir = keptDir ? resolve(keptDir) : await mkdtemp(join(tmpdir(), "pa-try-"));
// 要在加载助理之前设好，paths.ts 一加载就会读。.env 不会覆盖已有的值，所以试用不会推备份、发心跳。
process.env.PA_DATA_DIR = dataDir;
process.env.PA_BACKUP_REMOTE = "";
process.env.PA_HEARTBEAT_URL = "";

const { startAssistant } = await import("./bootstrap.ts");
const { createPrintChannel } = await import("./channels/print.ts");

const { assistant, modelName } = await startAssistant();
const channel = createPrintChannel();
console.log(`已连接 ${modelName}，数据在 ${dataDir}${keptDir ? "" : "（结束后删除）"}`);
for (const text of args) {
	console.log(`你：${text}`);
	await assistant.handleMessage(text, channel);
}
await assistant.close();
if (!keptDir) await rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
process.exit(0);
