import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** 只提交指定的一个文件，返回是否产生了新提交。其他已暂存或未保存的改动都不会被带上。 */
export async function commitFile(cwd: string, file: string, message: string): Promise<boolean> {
	await git(cwd, "add", "--", file);
	const { stdout } = await git(cwd, "status", "--porcelain", "--", file);
	if (!stdout.trim()) return false;
	await git(cwd, "commit", "-q", "-m", message, "--", file);
	return true;
}

function git(cwd: string, ...args: string[]): Promise<{ stdout: string; stderr: string }> {
	return run("git", args, { cwd, windowsHide: true });
}
