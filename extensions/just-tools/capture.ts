// Runs the just process and captures its output: private capture files, cancellation of the
// process group, and the final log. Display and grep filtering are in filter.ts.
import { spawn, type ChildProcess } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, link } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { errorCode, errorMessage } from "../../lib/errors.ts";
import { Display, header, filterOutput } from "./filter.ts";

// After the process exits, streams that stay silent this long are closed by force.
const PIPE_IDLE_MS = 2000;
// Time between SIGTERM and SIGKILL when a run is cancelled.
const KILL_GRACE_MS = 1000;
// How many /proc entries are read at the same time when snapshotting a process group.
const PROC_READ_CONCURRENCY = 32;
// Buffer size for reading the smaller capture when appending it to the larger one.
const APPEND_BUFFER_BYTES = 64 * 1024;

export type RunJustOptions = { cwd: string; signal?: AbortSignal; grep?: RegExp; tail?: number; outputDir?: string };

// The outcome of one just run. These fields are always present: stdout, stderr,
// code, killed, cancelled, truncated, incomplete, filterIncomplete, fullOutputPath.
// The other fields appear only in the situations named on them.
//
// Valid combinations:
// - cancelled or killed implies incomplete.
// - filterIncomplete is true only when a grep pattern was given.
// - Exactly one of three log outcomes holds:
//   - outputUnavailable: the output directory is gone. fullOutputLines and capturePaths are
//     absent and logError is present. fullOutputPath names a file that cannot be reached.
//   - log not finalized (directory still there): capturePaths and logError are present and
//     fullOutputLines is absent. fullOutputPath is set but its file exists only if capturePaths
//     lists it.
//   - log finalized: capturePaths is absent. fullOutputLines is present unless a capture write
//     failed, which also sets logError.
// - logError can also be present with a finalized log (for example a failed cleanup).
// - truncated describes only the displayed stdout and stderr. It can be true with no match
//   and false for a cancelled run.
export type RunJustResult = {
	stdout: string;
	stderr: string;
	code: number;
	killed: boolean;
	cancelled: boolean;
	truncated: boolean;
	incomplete: boolean;
	filterIncomplete: boolean;
	fullOutputPath: string;
	/** Present only when a grep pattern was given. */
	matched?: boolean;
	/** Present only when the log was finalized, the output directory exists, and the count is reliable. */
	fullOutputLines?: number;
	/** Present only when something went wrong while capturing or finalizing the log. */
	logError?: string;
	/** Present only when the log was not finalized and the output directory exists. */
	capturePaths?: string[];
	/** Present (true) only when the output directory was removed or cannot be located. */
	outputUnavailable?: boolean;
};

type CaptureFiles = { stdout: FileHandle; stderr: FileHandle };

export type ProcessCapture = {
	code: number;
	killed: boolean;
	// A capture problem or an abnormal end. Cancellation is added when the result is built.
	incomplete: boolean;
	errors: string[];
	lineCounts: { stdout: number; stderr: number };
	lineCountReliable: boolean;
};

export type LogFinalization = { committed: boolean; linked: boolean; filterIncomplete: boolean; error?: string };

export async function writeAll(file: FileHandle, buffer: Buffer, onWrite?: (chunk: Buffer) => void): Promise<void> {
	let offset = 0;
	while (offset < buffer.length) {
		const { bytesWritten } = await file.write(buffer, offset, buffer.length - offset);
		if (!bytesWritten) throw new Error("Could not write output file");
		onWrite?.(buffer.subarray(offset, offset + bytesWritten));
		offset += bytesWritten;
	}
}

function countNewlines(buffer: Buffer): number {
	let count = 0;
	for (let offset = 0; (offset = buffer.indexOf(10, offset)) !== -1; offset++) count++;
	return count;
}

export async function privateDir(path: string): Promise<FileHandle> {
	await mkdir(path, { recursive: true, mode: 0o700 });
	const before = await lstat(path);
	if (!isPrivateDir(before)) throw new Error(`Output directory is not a private directory owned by the current user: ${path}`);
	const dir = await open(path, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0));
	try {
		const after = await dir.stat();
		if (before.dev !== after.dev || before.ino !== after.ino || !isPrivateDir(after)) {
			throw new Error(`Output directory changed or is not private: ${path}`);
		}
		return dir;
	} catch (error) { await dir.close(); throw error; }
}

// A directory is private when it is a directory, owned by the current user, and has no group/other bits.
function isPrivateDir(stat: { isDirectory(): boolean; uid?: number; mode: number }): boolean {
	const owned = typeof process.getuid === "function" ? stat.uid === process.getuid() : true;
	return stat.isDirectory() && owned && (stat.mode & 0o077) === 0;
}

function signalProcess(child: ChildProcess, signal: NodeJS.Signals): void {
	if (!child.pid) return;
	try {
		if (process.platform !== "win32") process.kill(-child.pid, signal);
		else child.kill(signal);
	} catch { /* The process or group may already have exited. */ }
}

// Fields of /proc/<pid>/stat that cancellation needs. The command name in
// field 2 may contain spaces and parentheses, so parsing starts after the last
// ")". The remaining fields are numbered from field 3 (the state), so
// index 2 is field 5 (process group ID) and index 19 is field 22 (start time).
function parseProcStat(stat: string): { state: string; processGroup: number; startTime: string } {
	const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
	return { state: fields[0], processGroup: Number(fields[2]), startTime: fields[19] };
}

// A process group ID can be reused after its last member exits. On Linux, only
// signal an exited leader's group if a member from the cancellation snapshot is
// still in that group with the same process start time.
async function groupMembers(group: number): Promise<Map<number, string>> {
	const members = new Map<number, string>();
	if (process.platform !== "linux") return members;
	const names = await readdir("/proc");
	let next = 0;
	await Promise.all(Array.from({ length: PROC_READ_CONCURRENCY }, async () => {
		while (next < names.length) {
			const name = names[next++];
			if (!/^\d+$/.test(name)) continue;
			try {
				const stat = parseProcStat(await readFile(`/proc/${name}/stat`, "utf8"));
				if (stat.processGroup === group) members.set(Number(name), stat.startTime);
			} catch { /* Processes can disappear while /proc is read. */ }
		}
	}));
	return members;
}

async function sameGroupMember(group: number, members: Map<number, string>): Promise<boolean> {
	for (const [pid, start] of members) {
		try {
			const stat = parseProcStat(await readFile(`/proc/${pid}/stat`, "utf8"));
			if (stat.processGroup === group && stat.startTime === start && stat.state !== "Z") return true;
		} catch { /* This member has exited. */ }
	}
	return false;
}

// Sends SIGTERM, waits for the grace period, then sends SIGKILL. An exited leader's
// group is signalled only while a verified member from the snapshot survives.
async function stopProcess(child: ChildProcess, hasExited: () => boolean, errors: string[]): Promise<void> {
	let members = new Map<number, string>();
	let canVerifyGroup = process.platform === "linux";
	if (child.pid && canVerifyGroup) {
		try { members = await groupMembers(child.pid); } catch { canVerifyGroup = false; }
	}
	if (!hasExited() || (child.pid && await sameGroupMember(child.pid, members))) signalProcess(child, "SIGTERM");
	await new Promise((resolveWait) => setTimeout(resolveWait, KILL_GRACE_MS));
	if (!hasExited() || (child.pid && await sameGroupMember(child.pid, members))) signalProcess(child, "SIGKILL");
	else if (!canVerifyGroup) errors.push("Cannot verify the exited process group; descendant force-kill was skipped to avoid signalling a reused group ID");
}

// Shared between the process callbacks while one run is captured.
type StreamState = { forcedClose: boolean; activeWrites: number };

// Copies one stream into its capture file and, when it is not filtered, into its display.
// A write failure stops writing to the file but keeps draining the stream.
async function copyStream(input: { stream: Readable; file: FileHandle; display: Display; filtered: boolean; which: "stdout" | "stderr"; capture: ProcessCapture; state: StreamState; refreshPipeTimer: () => void }): Promise<void> {
	const { stream, file, display, filtered, which, capture, state } = input;
	let writable = true;
	try {
		for await (const chunk of stream) {
			const buffer = chunk as Buffer;
			if (writable) {
				state.activeWrites++;
				try { await writeAll(file, buffer, (written) => { capture.lineCounts[which] += countNewlines(written); }); }
				catch (error) { writable = false; capture.lineCountReliable = false; capture.incomplete = true; capture.errors.push(`Capture write failed: ${errorMessage(error)}`); }
				finally { state.activeWrites--; }
			}
			if (!filtered) display.write(buffer);
			input.refreshPipeTimer();
		}
	} catch (error) {
		if (!state.forcedClose || errorCode(error) !== "ERR_STREAM_PREMATURE_CLOSE") {
			capture.incomplete = true; capture.errors.push(`Capture read failed: ${errorMessage(error)}`);
		}
	}
}

// Runs just, copies both streams into the capture files, and fills the displays.
// A signal that is already aborted means the process is never started.
export async function captureProcess(argv: string[], options: RunJustOptions, files: CaptureFiles, displays: { stdout: Display; stderr: Display }): Promise<ProcessCapture> {
	const capture: ProcessCapture = { code: -1, killed: false, incomplete: false, errors: [], lineCounts: { stdout: 0, stderr: 0 }, lineCountReliable: true };
	if (options.signal?.aborted) return capture;
	const child = spawn("just", argv, { cwd: options.cwd, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32", shell: false });
	const state: StreamState = { forcedClose: false, activeWrites: 0 };
	let exited = false;
	let pipeTimer: ReturnType<typeof setTimeout> | undefined;
	let stopTask: Promise<void> | undefined;
	const refreshPipeTimer = () => {
		if (!exited) return;
		if (pipeTimer) clearTimeout(pipeTimer);
		pipeTimer = setTimeout(() => {
			if (state.activeWrites) { refreshPipeTimer(); return; }
			capture.incomplete = true;
			state.forcedClose = true;
			child.stdout?.destroy();
			child.stderr?.destroy();
		}, PIPE_IDLE_MS);
	};
	const status = new Promise<void>((resolveStatus) => {
		child.once("error", (error) => { capture.errors.push(`Process error: ${error.message}`); capture.incomplete = true; exited = true; resolveStatus(); });
		child.once("exit", (exitCode, signal) => {
			exited = true; capture.code = exitCode ?? -1; capture.killed = signal !== null;
			if (capture.killed) capture.incomplete = true;
			refreshPipeTimer(); resolveStatus();
		});
	});
	// The signal was checked above with no await since, so it cannot already be aborted here.
	const onAbort = () => { stopTask ??= stopProcess(child, () => exited, capture.errors); };
	options.signal?.addEventListener("abort", onAbort, { once: true });
	const common = { capture, state, refreshPipeTimer };
	try {
		await Promise.all([
			status,
			copyStream({ stream: child.stdout!, file: files.stdout, display: displays.stdout, filtered: !!options.grep, which: "stdout", ...common }),
			copyStream({ stream: child.stderr!, file: files.stderr, display: displays.stderr, filtered: false, which: "stderr", ...common }),
		]);
	} finally {
		options.signal?.removeEventListener("abort", onAbort);
		if (pipeTimer) clearTimeout(pipeTimer);
	}
	if (stopTask) await stopTask;
	return capture;
}

async function rewriteHeader(file: FileHandle, name: string, size: number): Promise<void> {
	const data = header(name, size);
	let offset = 0;
	while (offset < data.length) {
		const { bytesWritten } = await file.write(data, offset, data.length - offset, offset);
		if (!bytesWritten) throw new Error("Could not write output header");
		offset += bytesWritten;
	}
}

// Applies the grep filter, writes the real sizes into the headers, hard-links the
// larger capture into place as the final log, appends the smaller one, and closes
// both files. A failure is returned, not thrown, so the caller can report where
// the captures remain.
export async function finalizeLog(input: { options: RunJustOptions; files: CaptureFiles; workDir: string; anchor: string; name: string; stdout: Display; captureIncomplete: boolean }): Promise<LogFinalization> {
	const { options, files, workDir, anchor, name, stdout } = input;
	let linked = false;
	let filterIncomplete = false;
	try {
		const sizes = { stdout: (await files.stdout.stat()).size - header("stdout", 0).length, stderr: (await files.stderr.stat()).size - header("stderr", 0).length };
		if (options.grep) filterIncomplete = (await filterOutput(files.stdout, sizes.stdout, options.grep, stdout, options.signal)) || input.captureIncomplete || !!options.signal?.aborted;
		await rewriteHeader(files.stdout, "stdout", sizes.stdout);
		await rewriteHeader(files.stderr, "stderr", sizes.stderr);
		// Hard-link the larger capture into place and append only the smaller
		// one. On failure both original captures remain available.
		const first = sizes.stdout >= sizes.stderr ? "stdout" : "stderr";
		const second = first === "stdout" ? "stderr" : "stdout";
		await link(join(workDir, first), join(anchor, name));
		linked = true;
		await writeAll(files[first], Buffer.from("\n"));
		const buffer = Buffer.allocUnsafe(APPEND_BUFFER_BYTES);
		let position = 0;
		for (;;) {
			const { bytesRead } = await files[second].read(buffer, 0, buffer.length, position);
			if (!bytesRead) break;
			await writeAll(files[first], buffer.subarray(0, bytesRead));
			position += bytesRead;
		}
		await writeAll(files[first], Buffer.from("\n"));
		await files.stdout.close();
		await files.stderr.close();
		return { committed: true, linked, filterIncomplete };
	} catch (error) {
		return { committed: false, linked, filterIncomplete: !!options.grep, error: `Log finalization failed: ${errorMessage(error)}` };
	}
}

