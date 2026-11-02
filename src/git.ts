import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** 只提交指定的文件，返回是否产生了新提交。其他已暂存或未保存的改动都不会被带上。 */
export async function commitFiles(cwd: string, files: string[], message: string): Promise<boolean> {
	await git(cwd, "add", "--", ...files);
	const { stdout } = await git(cwd, "status", "--porcelain", "--", ...files);
	if (!stdout.trim()) return false;
	await git(cwd, "commit", "-q", "-m", message, "--", ...files);
	return true;
}

/** 在 cwd 里运行一条 git 命令，失败时抛错。 */
export function git(cwd: string, ...args: string[]): Promise<{ stdout: string; stderr: string }> {
	return run("git", args, { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
}
