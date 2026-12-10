import { join, resolve } from "node:path";

// 先于 paths.ts 加载 app 目录下的 .env，确保 PA_DATA_DIR 在所有启动方式下一致生效。
const appDir = resolve(import.meta.dirname, "..");
try {
	process.loadEnvFile(join(appDir, ".env"));
} catch {}

const { runApp } = await import("./app.ts");
await runApp(["web"]);
