import { join, resolve } from "node:path";

// data 仓库默认和 app 同级；PA_DATA_DIR 用于测试和以后上云。
export const DATA_DIR = process.env.PA_DATA_DIR || resolve(import.meta.dirname, "../../data");
export const PROFILE_PATH = join(DATA_DIR, "profile.json");
export const SESSIONS_DIR = join(DATA_DIR, "sessions");
export const MEMORIES_DIR = join(DATA_DIR, "memories");
export const LOGS_DIR = join(DATA_DIR, "logs");
export const SYSTEM_PROMPT_PATH = join(DATA_DIR, "prompts", "system.md");
export const EXTRACT_PROMPT_PATH = join(DATA_DIR, "prompts", "extract.md");
