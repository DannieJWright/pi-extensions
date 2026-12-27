// Runs one just recipe: opens the private capture files, runs the process, finalizes the
// log, and builds the result. Process capture is in capture.ts, output filtering in filter.ts.
import { randomUUID } from "node:crypto";
import { mkdtemp, open, readlink, rm } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { join, resolve } from "node:path";
import { errorMessage } from "../../lib/errors.ts";
import { Display, header } from "./filter.ts";
import { captureProcess, finalizeLog, privateDir, writeAll } from "./capture.ts";
import type { LogFinalization, ProcessCapture, RunJustOptions, RunJustResult } from "./capture.ts";

// Where output logs go when the caller gives no output directory.
const DEFAULT_OUTPUT_PARENT = "/tmp/just-tools";
const DEFAULT_OUTPUT_DIR = "/tmp/just-tools/outputs";
// Newlines in a finalized log beyond the captured lines: the two header lines and two separators.
const LOG_SEPARATOR_NEWLINES = 4;

// On Linux the output directory is reached through its open descriptor, so the
// descriptor shows where the directory is now, or that it was removed.
async function locateOutputDir(anchor: string, outputDir: string): Promise<{ actualDir: string; unavailable?: string }> {
	if (process.platform !== "linux") return { actualDir: outputDir };
	try {
		const actualDir = await readlink(anchor);
		if (actualDir.endsWith(" (deleted)")) return { actualDir, unavailable: "Output directory was removed; its files are unavailable by path" };
		return { actualDir };
	} catch (error) {
		return { actualDir: outputDir, unavailable: `Cannot locate output directory: ${errorMessage(error)}` };
	}
}

const captureDirName = (workDir: string) => workDir.slice(workDir.lastIndexOf("/") + 1);

// Closes both capture files and returns one message per failed close. Closing is
// repeatable: finalization already closed both files when it succeeded.
async function closeCaptures(files: { stdout: FileHandle; stderr: FileHandle }): Promise<string[]> {
	const closed = await Promise.allSettled([files.stdout.close(), files.stderr.close()]);
	return closed.flatMap((result) => result.status === "rejected" ? [`Capture close failed: ${errorMessage(result.reason)}`] : []);
}

// Removes the capture directory once the log is final. Returns a message on failure.
async function removeCaptureDir(workDir: string): Promise<string[]> {
	try { await rm(workDir, { recursive: true, force: true }); return []; }
	catch (error) { return [`Capture cleanup failed: ${errorMessage(error)}`]; }
}

// Closes the output directory descriptor. Returns a message on failure.
async function closeOutputDir(dir: FileHandle): Promise<string[]> {
	try { await dir.close(); return []; }
	catch (error) { return [`Output directory close failed: ${errorMessage(error)}`]; }
}

type SettledRun = { incomplete: boolean; errors: string[]; actualDir: string; unavailable: boolean };

// Closes the capture files, locates the output directory, removes the capture
// directory when the log is final, and closes the output directory.
async function settleRun(input: { capture: ProcessCapture; log: LogFinalization; files: { stdout: FileHandle; stderr: FileHandle }; workDir: string; anchor: string; outputDir: string; dir: FileHandle }): Promise<SettledRun> {
	const { capture, log, files, workDir, dir } = input;
	const errors = [...capture.errors];
	if (log.error) errors.push(log.error);
	errors.push(...await closeCaptures(files));
	const located = await locateOutputDir(input.anchor, input.outputDir);
	if (located.unavailable) errors.push(located.unavailable);
	// Failures so far leave the output incomplete; a cleanup failure does not.
	let incomplete = capture.incomplete || errors.length > capture.errors.length;
	if (log.committed) errors.push(...await removeCaptureDir(workDir));
	const closeErrors = await closeOutputDir(dir);
	if (closeErrors.length) incomplete = true;
	errors.push(...closeErrors);
	return { incomplete, errors, actualDir: located.actualDir, unavailable: located.unavailable !== undefined };
}

// Builds the result from the captured output and the settled run state.
function buildResult(input: { options: RunJustOptions; capture: ProcessCapture; log: LogFinalization; settled: SettledRun; stdout: Display; stderr: Display; workDir: string; name: string }): RunJustResult {
	const { options, capture, log, settled, stdout, stderr } = input;
	const captureDir = join(settled.actualDir, captureDirName(input.workDir));
	const fullOutputPath = join(settled.actualDir, input.name);
	// The finalized log has two header newlines and two separator newlines.
	const fullOutputLines = capture.lineCounts.stdout + capture.lineCounts.stderr + LOG_SEPARATOR_NEWLINES;
	const stdoutText = stdout.finish();
	const stderrText = stderr.finish();
	// Cancellation is read last: the signal can abort at any point until the result is built.
	const cancelled = !!options.signal?.aborted;
	const reachable = !settled.unavailable;
	return {
		stdout: stdoutText, stderr: stderrText, code: capture.code, killed: capture.killed, cancelled,
		truncated: stdout.truncated || stderr.truncated, ...(options.grep ? { matched: stdout.matched } : {}),
		filterIncomplete: log.filterIncomplete, fullOutputPath, incomplete: settled.incomplete || cancelled,
		...(log.committed && reachable && capture.lineCountReliable && Number.isSafeInteger(fullOutputLines) ? { fullOutputLines } : {}),
		...(settled.errors.length ? { logError: settled.errors.join("; ") } : {}),
		...(!log.committed && reachable ? { capturePaths: [join(captureDir, "stdout"), join(captureDir, "stderr"), ...(log.linked ? [fullOutputPath] : [])] } : {}),
		...(settled.unavailable ? { outputUnavailable: true } : {}),
	};
}

function checkTail(tail: number | undefined): void {
	if (tail !== undefined && (!Number.isSafeInteger(tail) || tail < 1)) throw new Error("tail must be a positive integer");
}

export async function runJust(argv: string[], options: RunJustOptions): Promise<RunJustResult> {
	checkTail(options.tail);
	const outputDir = resolve(options.outputDir ?? DEFAULT_OUTPUT_DIR);
	if (!options.outputDir) { const parent = await privateDir(DEFAULT_OUTPUT_PARENT); await parent.close(); }
	const dir = await privateDir(outputDir);
	const anchor = process.platform === "linux" ? `/proc/self/fd/${dir.fd}` : outputDir;
	const name = `${randomUUID()}.out`;
	let workDir: string | undefined;
	let stdoutFile: FileHandle | undefined;
	let stderrFile: FileHandle | undefined;
	let dirClosed = false;
	try {
		workDir = await mkdtemp(join(anchor, ".capture-"));
		stdoutFile = await open(join(workDir, "stdout"), "wx+", 0o600);
		stderrFile = await open(join(workDir, "stderr"), "wx+", 0o600);
		await writeAll(stdoutFile, header("stdout", 0));
		await writeAll(stderrFile, header("stderr", 0));
		const files = { stdout: stdoutFile, stderr: stderrFile };
		const stdout = new Display(options.tail);
		const stderr = new Display(options.tail);

		const capture = await captureProcess(argv, options, files, { stdout, stderr });
		const log = await finalizeLog({ options, files, workDir, anchor, name, stdout, captureIncomplete: capture.incomplete });
		const settled = await settleRun({ capture, log, files, workDir, anchor, outputDir, dir });
		dirClosed = true;
		return buildResult({ options, capture, log, settled, stdout, stderr, workDir, name });
	} catch (error) {
		const location = workDir ? `; captures retained in ${join(outputDir, captureDirName(workDir))}` : "";
		throw new Error(`${errorMessage(error)}${location}`, { cause: error });
	} finally {
		await Promise.allSettled([stdoutFile?.close(), stderrFile?.close()]);
		if (!dirClosed) await dir.close();
	}
}

export type { RunJustOptions, RunJustResult };
