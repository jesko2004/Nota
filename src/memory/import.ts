import { access, lstat, open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { scrubText } from "../security/audit.ts";
import { MEMORY_TYPES, type Memory, type MemoryType } from "./store.ts";

export interface ImportEnv {
	homeDir: string;
}

export interface ImportCandidate {
	id: string;
	content: string;
	type: MemoryType;
	sourceLabel: string;
	filePath?: string;
	/** true 表示更偏个人偏好/通用习惯，默认勾选；false 表示可能偏单一项目工程规则，默认不勾选防污染。 */
	recommended: boolean;
	reason?: string;
	alreadyExists: boolean;
}

export interface ImportSourceSummary {
	sourceLabel: string;
	filePath: string;
	candidateCount: number;
}

export interface ImportScanResult {
	sources: ImportSourceSummary[];
	candidates: ImportCandidate[];
}

export interface ImportItemInput {
	content: string;
	type: MemoryType;
	sourceLabel: string;
}

const MAX_CONTENT_LENGTH = 100;
const MIN_CONTENT_LENGTH = 4;
const MAX_FILE_BYTES = 128 * 1024;
const MAX_CLAUDE_PROJECT_DIRS = 40;
const MAX_MEMORY_FILES_PER_PROJECT = 20;
const MAX_JSON_DEPTH = 20;
const MAX_CANDIDATES = 500;

export function defaultImportEnv(): ImportEnv {
	return { homeDir: homedir() };
}

async function exists(path: string): Promise<boolean> {
	try {
		await access(path);
		return true;
	} catch {
		return false;
	}
}

/** 严格只读且受限读取：拒绝符号链接/非普通文件/二进制文件，最多只读 128 KB，防止大文件 OOM 或管道阻塞。 */
async function readTextSafe(path: string): Promise<string | undefined> {
	try {
		const linkInfo = await lstat(path);
		if (!linkInfo.isFile() || linkInfo.isSymbolicLink()) return undefined;
		const handle = await open(path, "r");
		try {
			const info = await handle.stat();
			if (!info.isFile() || info.size === 0) return undefined;
			const toRead = Math.min(info.size, MAX_FILE_BYTES);
			const buf = Buffer.alloc(toRead);
			const { bytesRead } = await handle.read(buf, 0, toRead, 0);
			const slice = buf.subarray(0, bytesRead);
			// 含 NUL 字节视为二进制文件，直接跳过
			if (slice.includes(0)) return undefined;
			return slice.toString("utf8").replace(/^\uFEFF/, "");
		} finally {
			await handle.close();
		}
	} catch {
		return undefined;
	}
}

export function sanitizeSourceLabel(raw: string | undefined, fallback = "外部 AI"): string {
	const cleaned = String(raw ?? "")
		.replace(/\p{Cc}+/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 32);
	if (!cleaned || scrubText(cleaned) !== cleaned) return fallback;
	return cleaned;
}

/** 只读扫描本机常见 Agent（Claude Code / Codex / Cursor / Antigravity）的旧记忆与规则文件。绝不修改原文件。 */
export async function scanAgentMemories(existingMemories: Memory[], env: ImportEnv = defaultImportEnv()): Promise<ImportScanResult> {
	const files: { sourceLabel: string; filePath: string }[] = [];

	// 1. Claude Code 全局指令 + 各项目 memory/*.md
	const claudeGlobal = join(env.homeDir, ".claude", "CLAUDE.md");
	if (await exists(claudeGlobal)) files.push({ sourceLabel: "Claude Code", filePath: claudeGlobal });

	const claudeProjectsDir = join(env.homeDir, ".claude", "projects");
	if (await exists(claudeProjectsDir)) {
		const projectDirs = (await readdir(claudeProjectsDir, { withFileTypes: true }).catch(() => []))
			.filter((entry) => entry.isDirectory())
			.slice(0, MAX_CLAUDE_PROJECT_DIRS);
		for (const dir of projectDirs) {
			const memDir = join(claudeProjectsDir, dir.name, "memory");
			if (!(await exists(memDir))) continue;
			const mdFiles = (await readdir(memDir, { withFileTypes: true }).catch(() => []))
				.filter((entry) => entry.isFile() && /\.(md|json)$/i.test(entry.name) && entry.name.toLowerCase() !== "memory.md")
				.slice(0, MAX_MEMORY_FILES_PER_PROJECT);
			for (const file of mdFiles) {
				files.push({ sourceLabel: "Claude Code", filePath: join(memDir, file.name) });
			}
		}
	}

	// 2. Codex 全局指令
	for (const name of ["AGENTS.md", "instructions.md"]) {
		const candidate = join(env.homeDir, ".codex", name);
		if (await exists(candidate)) files.push({ sourceLabel: "Codex", filePath: candidate });
	}

	// 3. Cursor 全局规则
	const cursorRulesDir = join(env.homeDir, ".cursor", "rules");
	if (await exists(cursorRulesDir)) {
		const ruleFiles = (await readdir(cursorRulesDir, { withFileTypes: true }).catch(() => []))
			.filter((entry) => entry.isFile() && /\.(mdc|md)$/i.test(entry.name))
			.slice(0, MAX_MEMORY_FILES_PER_PROJECT);
		for (const file of ruleFiles) {
			files.push({ sourceLabel: "Cursor", filePath: join(cursorRulesDir, file.name) });
		}
	}

	// 4. Antigravity 全局规则
	const agyGlobal = join(env.homeDir, ".gemini", "config", "GEMINI.md");
	if (await exists(agyGlobal)) files.push({ sourceLabel: "Antigravity", filePath: agyGlobal });

	const activeSet = new Set(
		existingMemories.filter((memory) => memory.status === "active").map((memory) => normalizeForDedupe(memory.content)),
	);
	const seenInScan = new Set<string>();
	const sources: ImportSourceSummary[] = [];
	const candidates: ImportCandidate[] = [];
	let seq = 1;

	for (const file of files) {
		if (candidates.length >= MAX_CANDIDATES) break;
		const raw = await readTextSafe(file.filePath);
		if (!raw?.trim()) continue;
		const remaining = MAX_CANDIDATES - candidates.length;
		const parsed = parseMemoryText(raw, {
			sourceLabel: file.sourceLabel,
			filePath: file.filePath,
			existingActive: activeSet,
			seen: seenInScan,
			startIndex: seq,
			limit: remaining,
		});
		seq += parsed.length;
		if (parsed.length > 0) {
			sources.push({ sourceLabel: file.sourceLabel, filePath: file.filePath, candidateCount: parsed.length });
			candidates.push(...parsed);
		}
	}

	return { sources, candidates };
}

/** 解析用户粘贴或本地读取的 Markdown / JSON 记忆内容，拆成干净的候选条目（0 key 本地规则解析，自动过滤密钥）。 */
export function parsePastedMemories(raw: string, sourceLabel: string, existingMemories: Memory[]): ImportCandidate[] {
	const activeSet = new Set(
		existingMemories.filter((memory) => memory.status === "active").map((memory) => normalizeForDedupe(memory.content)),
	);
	return parseMemoryText(raw, {
		sourceLabel: sanitizeSourceLabel(sourceLabel, "手动粘贴"),
		existingActive: activeSet,
		seen: new Set<string>(),
		startIndex: 1,
		limit: MAX_CANDIDATES,
	});
}

interface ParseOptions {
	sourceLabel: string;
	filePath?: string;
	existingActive: Set<string>;
	seen: Set<string>;
	startIndex: number;
	limit: number;
}

function parseMemoryText(raw: string, options: ParseOptions): ImportCandidate[] {
	const trimmed = raw.trim();
	if (!trimmed) return [];

	// 1. JSON 记忆文件（兼容数组 / { memories: [...] } / 键值对对象）
	if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
		const jsonItems = tryExtractFromJson(trimmed);
		if (jsonItems) return finalizeCandidates(jsonItems, options);
	}

	// 2. Markdown（支持 Claude Code memory frontmatter: name / description / type）
	const { frontmatter, body } = stripFrontmatter(trimmed);
	const fmType = frontmatter.type?.toLowerCase() ?? "";
	const rawEntries: { text: string; fmType?: string; heading?: string }[] = [];

	const lines = body.split(/\r?\n/);
	let inCodeBlock = false;
	let currentHeading = "";
	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (line.startsWith("```")) {
			inCodeBlock = !inCodeBlock;
			continue;
		}
		if (inCodeBlock || !line) continue;
		if (line.startsWith("<!--") || line.startsWith("---")) continue;
		if (/^\|.*\|$/.test(line)) continue; // 跳过表格行

		const headingMatch = line.match(/^#{1,6}\s+(.+)$/);
		if (headingMatch) {
			currentHeading = headingMatch[1].trim();
			continue;
		}

		const bulletMatch = line.match(/^(?:[-*+]|\d+[.)])\s+(.+)$/);
		const candidateLine = bulletMatch ? bulletMatch[1] : line;
		const cleaned = cleanMarkdownInline(candidateLine);
		// 跳过 Claude Code 记忆文件中的辅助说明行（Why / How to apply），避免把原因和细则拆成零散记忆
		if (!cleaned || /^(?:why|how to apply)\s*[:：]/i.test(cleaned)) continue;
		rawEntries.push({ text: cleaned, fmType, heading: currentHeading });
	}

	// 若整篇只有 frontmatter description（无正文列表）也兜底收进来
	if (rawEntries.length === 0 && frontmatter.description) {
		const cleaned = cleanMarkdownInline(frontmatter.description);
		if (cleaned) rawEntries.push({ text: cleaned, fmType });
	}

	return finalizeCandidates(rawEntries, options);
}

function finalizeCandidates(
	entries: { text: string; fmType?: string; heading?: string; explicitType?: MemoryType }[],
	options: ParseOptions,
): ImportCandidate[] {
	const out: ImportCandidate[] = [];
	let index = options.startIndex;

	for (const entry of entries) {
		if (out.length >= options.limit) break;
		const content = compactContent(entry.text);
		if (!content || content.length < MIN_CONTENT_LENGTH) continue;
		// 自动拦截任何疑似密码 / API key / Token，绝不进入候选列表
		if (scrubText(content) !== content) continue;
		// 跳过纯网址或纯文件名
		if (/^https?:\/\/\S+$/i.test(content)) continue;

		const key = normalizeForDedupe(content);
		if (options.seen.has(key)) continue;
		options.seen.add(key);

		const alreadyExists = options.existingActive.has(key);
		const classification = classifyCandidate(content, entry.fmType, entry.heading, options.filePath);
		const type = entry.explicitType && MEMORY_TYPES.includes(entry.explicitType) ? entry.explicitType : classification.type;

		out.push({
			id: `imp-${index++}`,
			content,
			type,
			sourceLabel: options.sourceLabel,
			filePath: options.filePath,
			recommended: alreadyExists ? false : classification.recommended,
			reason: alreadyExists ? "记忆库里已有相同条目" : classification.reason,
			alreadyExists,
		});
	}

	return out;
}

function tryExtractFromJson(trimmed: string): { text: string; explicitType?: MemoryType; heading?: string }[] | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		return undefined;
	}
	const out: { text: string; explicitType?: MemoryType; heading?: string }[] = [];

	const collect = (node: unknown, contextKey = "", depth = 0) => {
		if (depth > MAX_JSON_DEPTH || out.length >= MAX_CANDIDATES) return;
		if (typeof node === "string") {
			const cleaned = cleanMarkdownInline(node);
			if (cleaned) out.push({ text: contextKey ? `${contextKey}：${cleaned}` : cleaned, heading: contextKey });
			return;
		}
		if (Array.isArray(node)) {
			for (const item of node) {
				if (out.length >= MAX_CANDIDATES) break;
				if (item && typeof item === "object" && !Array.isArray(item)) {
					const obj = item as Record<string, unknown>;
					const textField = firstString(obj, ["content", "text", "memory", "summary", "fact", "rule", "description", "title"]);
					if (textField) {
						const rawType = typeof obj.type === "string" ? (obj.type as MemoryType) : undefined;
						out.push({ text: cleanMarkdownInline(textField), explicitType: rawType, heading: contextKey });
						continue;
					}
				}
				collect(item, contextKey, depth + 1);
			}
			return;
		}
		if (node && typeof node === "object") {
			const obj = node as Record<string, unknown>;
			const direct = firstString(obj, ["content", "text", "memory", "summary"]);
			if (direct && Object.keys(obj).length <= 8) {
				const rawType = typeof obj.type === "string" ? (obj.type as MemoryType) : undefined;
				out.push({ text: cleanMarkdownInline(direct), explicitType: rawType, heading: contextKey });
				return;
			}
			for (const [key, value] of Object.entries(obj)) {
				if (out.length >= MAX_CANDIDATES) break;
				if (/^(id|sha|created_?at|updated_?at|timestamp|version|schema|hash|uuid|status)$/i.test(key)) continue;
				collect(value, key, depth + 1);
			}
		}
	};

	collect(parsed);
	return out;
}

function firstString(obj: Record<string, unknown>, keys: string[]): string {
	for (const key of keys) {
		const value = obj[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return "";
}

function stripFrontmatter(text: string): { frontmatter: Record<string, string>; body: string } {
	const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
	if (!match) return { frontmatter: {}, body: text };
	const frontmatter: Record<string, string> = {};
	for (const line of match[1].split(/\r?\n/)) {
		const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.+)$/);
		if (kv) frontmatter[kv[1].trim().toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, "");
	}
	return { frontmatter, body: match[2] };
}

function cleanMarkdownInline(line: string): string {
	return line
		.replace(/\[([^\][]+)\]\([^)]+\)/g, "$1")
		.replace(/[*_~`]+/g, "")
		.replace(/^>\s*/, "")
		.replace(/\s+/g, " ")
		.trim();
}

function compactContent(text: string): string {
	const cleaned = text.replace(/\s+/g, " ").trim();
	if (cleaned.length <= MAX_CONTENT_LENGTH) return cleaned;
	// 优先在第一个句末标点截断，避免生硬切半句
	const sentenceEnd = cleaned.slice(0, MAX_CONTENT_LENGTH).search(/[。！？；;.!?][^。！？；;.!?]*$/);
	if (sentenceEnd >= 12) return cleaned.slice(0, sentenceEnd + 1).trim();
	return `${cleaned.slice(0, MAX_CONTENT_LENGTH - 1).trim()}…`;
}

export function normalizeForDedupe(text: string): string {
	return text
		.toLowerCase()
		.replace(/[\s，。！？、；：,.!?;:'"“”‘’()（）[\]【】]+/g, "")
		.trim();
}

/** 判断一条候选记忆是“推荐导入的个人/通用记忆”，还是“可能偏单一项目工程规则（默认不勾选防污染）”。 */
function classifyCandidate(
	content: string,
	fmType?: string,
	heading?: string,
	filePath?: string,
): { type: MemoryType; recommended: boolean; reason?: string } {
	const context = `${heading ?? ""} ${filePath ? basename(filePath) : ""}`.toLowerCase();

	// 明显偏单项目路径、命令或代码规范的条目，默认不勾选，防污染全局记忆
	const looksProjectScoped =
		fmType === "project" ||
		fmType === "reference" ||
		/[A-Za-z]:\\|\/(?:src|app|dist|build|packages)\//.test(content) ||
		/\b(npm run|pnpm |yarn |git |docker |pytest |cargo |kubectl |localhost:\d+)\b/i.test(content) ||
		/(目录|仓库|端口|部署|服务器|分支|提交规范|构建命令|单测)/.test(content);

	// 个人习惯、沟通风格、身份背景、明确偏好
	const looksPersonal =
		fmType === "user" ||
		fmType === "feedback" ||
		/(喜欢|偏好|习惯|不吃|不要|先给结论|简洁|中文|英文|称呼|住在|城市|职业|角色|风格|拒绝|不要迎合|理性)/.test(content) ||
		/(user|profile|preference|feedback|style|偏好|习惯|关于我)/.test(context);

	let type: MemoryType = "fact";
	if (/(决定|采用|定为|选定|路线|架构)/.test(content)) type = "decision";
	else if (looksPersonal || /(喜欢|偏好|习惯|风格|简洁|不吃|回复|语气)/.test(content)) type = "preference";
	else if (/(同事|老板|朋友|家人|女儿|儿子|配偶|妈妈|爸爸)/.test(content)) type = "person";
	else if (/(昨天|上周|本月|计划|准备|上线|发布|搬家)/.test(content)) type = "event";

	// 原文件已明确标成 project / reference 时，一律默认不勾选，防污染全局个人记忆
	if (fmType === "project" || fmType === "reference") {
		return { type, recommended: false, reason: "来自单项目记忆文件，默认不勾选防污染" };
	}
	// 内容本身明确包含构建命令、本机路径或工程端口时，即使落在“全局习惯”标题下也默认不勾选防污染
	const hasExplicitProjectSignal =
		/[A-Za-z]:\\|\/(?:src|app|dist|build|packages)\//.test(content) ||
		/\b(npm run|pnpm |yarn |git |docker |pytest |cargo |kubectl |localhost:\d+)\b/i.test(content);
	if (hasExplicitProjectSignal || (looksProjectScoped && !looksPersonal)) {
		return { type, recommended: false, reason: "可能偏单项目工程规则，默认不勾选防污染" };
	}
	if (looksPersonal) {
		return { type, recommended: true, reason: "个人偏好 / 通用习惯（推荐导入）" };
	}
	return { type, recommended: true };
}
