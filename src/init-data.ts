import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { git } from "./git.ts";

const DEFAULTS_DIR = resolve(import.meta.dirname, "../defaults");
const FOLDERS = ["memories", "logs", "prompts", "sessions"];
const DEFAULT_FILES = ["profile.json", "prompts/system.md", "prompts/extract.md"];
// settings.json 里有 key，不能进 Git，也就不会跟着备份推出去。
const IGNORED = ["memory.db", "settings.json"];
const GIT_FILES: Record<string, string> = {
	// 不让 Git 转换换行，否则在 Windows 上撤销之后文件内容会变。
	".gitattributes": "* -text\n",
};

/**
 * 确保数据文件夹可用：第一次运行时建好文件夹、放好默认提示词和画像、建成 Git 仓库。
 * 已有的文件一律不动，可以放心每次启动都调用。
 */
export async function ensureDataRepo(dataDir: string, defaultsDir = DEFAULTS_DIR): Promise<void> {
	for (const folder of FOLDERS) {
		await mkdir(join(dataDir, folder), { recursive: true });
		await writeIfMissing(join(dataDir, folder, ".gitkeep"), "");
	}
	for (const file of DEFAULT_FILES) {
		const target = join(dataDir, file);
		if (!(await exists(target))) await copyFile(join(defaultsDir, file), target);
	}
	for (const [file, content] of Object.entries(GIT_FILES)) await writeIfMissing(join(dataDir, file), content);
	const ignoreChanged = await ensureIgnored(join(dataDir, ".gitignore"), IGNORED);

	const isNew = !(await exists(join(dataDir, ".git")));
	if (isNew) await git(dataDir, "init", "-q", "-b", "main");
	// 从备份克隆过来的仓库也要检查：身份设置不会跟着克隆走。
	await setIdentityIfMissing(dataDir);
	if (!isNew) {
		// 只补老仓库里已经提交过的 .gitignore；别的情况原样留给用户处理。
		const tracked = ignoreChanged && (await git(dataDir, "ls-files", ".gitignore")).stdout.trim();
		if (tracked) {
			await git(dataDir, "add", ".gitignore");
			await git(dataDir, "commit", "-q", "-m", "init: 补上不进 Git 的文件");
		}
		return;
	}
	await git(dataDir, "add", "-A");
	await git(dataDir, "commit", "-q", "-m", "init: 建立数据仓库");
}

// 服务器上通常没配过 Git 身份，没有的话记忆提交全部会失败。只设在这个仓库里。
async function setIdentityIfMissing(dataDir: string): Promise<void> {
	for (const [key, value] of [
		["user.name", "assistant"],
		["user.email", "assistant@localhost"],
	]) {
		const configured = await git(dataDir, "config", key).catch(() => undefined);
		if (!configured?.stdout.trim()) await git(dataDir, "config", key, value);
	}
}

// 老的数据仓库也要补上新加的忽略项，已有的内容不动。
async function ensureIgnored(path: string, names: string[]): Promise<boolean> {
	const content = await readFile(path, "utf8").catch(() => "");
	const lines = content.split(/\r?\n/).map((line) => line.trim());
	const missing = names.filter((name) => !lines.includes(name));
	if (missing.length === 0) return false;
	const prefix = content && !content.endsWith("\n") ? "\n" : "";
	await writeFile(path, `${content}${prefix}${missing.join("\n")}\n`, "utf8");
	return true;
}

async function writeIfMissing(path: string, content: string): Promise<void> {
	if (!(await exists(path))) await writeFile(path, content, "utf8");
}

async function exists(path: string): Promise<boolean> {
	return stat(path).then(
		() => true,
		() => false,
	);
}
