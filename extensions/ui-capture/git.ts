import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// The one place ui-capture runs git. Arguments are always an argument array, never a shell string.
// A non-zero exit rejects with the child-process error, so a caller can read its `code`.
export async function runGit(cwd: string, args: string[]): Promise<string> {
	const { stdout } = await execFileAsync("git", args, { cwd });
	return stdout.trim();
}
