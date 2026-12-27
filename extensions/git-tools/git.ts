import { type ChildProcess, spawn } from "node:child_process";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { errorMessage } from "../../lib/errors.ts";
import { toolError } from "../../lib/tool-reply.ts";

const BYTES_PER_KIB = 1024;
// Default cap on the Git output a call captures: 64 KiB.
export const OUTPUT_LIMIT = 64 * BYTES_PER_KIB;
// Default time a Git call may run before it is stopped: 10 seconds.
export const TIMEOUT_MS = 10_000;
// Longest accepted dir or path string, in characters; also sizes the worktree guidance cap below.
const PATH_MAX_LENGTH = 4096;
// Most path strings one call may pass.
const PATHS_MAX_COUNT = 100;
// Longest accepted ref name, in characters.
const REF_MAX_LENGTH = 256;
// Log entries returned when the caller gives no limit, and the most a caller may ask for.
const LOG_DEFAULT_LIMIT = 20;
const LOG_MAX_LIMIT = 100;
// Length of the "worktree " prefix that starts a porcelain record.
const WORKTREE_PREFIX = "worktree ";
type Kind = "diff" | "status" | "log" | "show";
type Input = Record<string, unknown>;
// What report() needs to build its header: the caller's working directory, the resolved run directory, and the
// top level. top stays undefined until the discovery lookup resolves one, so a bare repository or a directory in
// no repository gets the run-directory part alone. Nothing is shown when nothing differs.
type ReportScope = { cwd: string; target: string; top?: string };
type RunOptions = { cwd: string; signal?: AbortSignal; timeoutMs?: number; outputLimit?: number; executable?: string };

type ProcessResult = { text: string; stdout: string; stderr: string; code: number | null; truncated: boolean; cancelled: boolean; timedOut: boolean; error?: string };

// A run that did not exit cleanly: non-zero exit, cancellation, timeout or spawn error. Truncation is judged separately because callers differ on it.
const failed = (result: ProcessResult) => result.code !== 0 || result.cancelled || result.timedOut || !!result.error;

// Keep Git's repository/config selection and pathspec interpretation independent of the caller's environment.
const GIT_FIXED_ARGS = ["--no-lazy-fetch", "--no-pager", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "color.ui=false", "-c", "diff.external=", "-c", "log.showSignature=false"];

function gitEnvironment() {
	const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")));
	return Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_PAGER: "cat", PAGER: "cat", LC_ALL: "C" });
}

const cleanOutput = (parts: Buffer[]) => stripVTControlCharacters(Buffer.concat(parts).toString("utf8")).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");

// Kill the POSIX process group and close pipes even if a descendant escaped it.
function killGit(child: ChildProcess) {
	if (process.platform !== "win32" && child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already exited */ } }
	else child.kill("SIGKILL");
	child.stdout?.destroy(); child.stderr?.destroy();
}

const emptyResult = (error?: string): ProcessResult => ({ text: "", stdout: "", stderr: "", code: null, truncated: false, cancelled: false, timedOut: false, error });

// The child process, or the spawn error message when it could not start.
function spawnGit(args: string[], options: RunOptions): ChildProcess | string {
	try { return spawn(options.executable ?? "git", [...GIT_FIXED_ARGS, ...args], { cwd: options.cwd, env: gitEnvironment(), stdio: ["ignore", "pipe", "pipe"], shell: false, detached: process.platform !== "win32" }); }
	catch (error) { return errorMessage(error); }
}

// What a run has captured so far. `chunks` is the combined text, `size` counts every byte seen, including bytes past the limit.
type Capture = { chunks: Buffer[]; size: number; truncated: boolean };

// A data handler that keeps at most `limit` bytes into the combined text and `target`, and calls `onOverflow` once the limit is passed.
function collector(capture: Capture, limit: number, target: Buffer[], onOverflow: () => void) {
	return (chunk: Buffer) => {
		const remaining = Math.max(0, limit - capture.size);
		if (remaining) { const part = chunk.subarray(0, remaining); capture.chunks.push(part); target.push(part); }
		capture.size += chunk.length;
		if (capture.size > limit) { capture.truncated = true; onOverflow(); }
	};
}

// onStdout, when given, receives each stdout chunk instead of stdout being collected or counted against outputLimit.
export function runGit(args: string[], options: RunOptions, onStdout?: (chunk: Buffer) => void): Promise<ProcessResult> {
	const limit = options.outputLimit ?? OUTPUT_LIMIT;
	return new Promise((resolve) => {
		const child = spawnGit(args, options);
		if (typeof child === "string") { resolve(emptyResult(child)); return; }
		const capture: Capture = { chunks: [], size: 0, truncated: false };
		const stdout: Buffer[] = [], stderr: Buffer[] = [];
		let cancelled = false, timedOut = false, settled = false;
		let error: string | undefined;
		const finish = (code: number | null) => {
			if (settled) return;
			settled = true; clearTimeout(timer); options.signal?.removeEventListener("abort", abort);
			resolve({ text: cleanOutput(capture.chunks), stdout: cleanOutput(stdout), stderr: cleanOutput(stderr), code, truncated: capture.truncated, cancelled, timedOut, error });
		};
		const stop = () => { killGit(child); finish(null); };
		const abort = () => { cancelled = true; stop(); };
		const timer = setTimeout(() => { timedOut = true; stop(); }, options.timeoutMs ?? TIMEOUT_MS);
		options.signal?.addEventListener("abort", abort, { once: true });
		child.stdout!.on("data", onStdout ?? collector(capture, limit, stdout, stop)); child.stderr!.on("data", collector(capture, limit, stderr, stop));
		child.on("error", (e) => { error = e.message; });
		child.on("close", (code) => finish(code));
		if (options.signal?.aborted) abort();
	});
}

// Parse NUL-delimited index records without retaining paths or the complete index.
export function createSubmoduleIndexParser() {
	let header = "", inPath = false, pathLength = 0, invalid = false, hasSubmodule = false;
	return {
		write(chunk: Buffer) {
			for (const byte of chunk) {
				if (inPath) {
					if (byte === 0) { if (!pathLength) invalid = true; inPath = false; pathLength = 0; }
					else pathLength = 1;
				} else if (byte === 9) {
					if (!/^(?:100644|100755|120000|160000) (?:[0-9a-f]{40}|[0-9a-f]{64}) [0-3]$/.test(header)) invalid = true;
					if (header.startsWith("160000 ")) hasSubmodule = true;
					header = ""; inPath = true;
				} else if (byte === 0 || header.length >= 80 || byte > 127) invalid = true;
				else header += String.fromCharCode(byte);
			}
		},
		finish() { return { invalid: invalid || inPath || header.length > 0, hasSubmodule }; },
	};
}

// The index listing is parsed as it streams, so its stdout is bounded by the timeout and not by outputLimit: a large index must scan completely, and a partial scan could miss a submodule. Only stderr counts against the limit here.
async function scanSubmodules(cdup: string, options: RunOptions) {
	const parser = createSubmoduleIndexParser();
	const result = await runGit(["ls-files", "--stage", "--full-name", "-z", "--", ...(cdup ? [cdup] : [])], options, parser.write);
	return { result, ...parser.finish() };
}

// Fails closed on the discovery lookup's output shape: one absolute path, or the chain of ".." segments that is the prefix from the run directory to the top level (empty at the top level itself, and accepting either Git's "../" form or the derived ".." form). clean() keeps tab and newline, so these patterns reject them as well.
const ROOT_PATH = /^(?:[A-Za-z]:)?[\\/][^\x00-\x1f\x7f]*$/;
const PREFIX_CHAIN = /^(?:\.\.\/?)*$/;
// Over-limit keeps its own wording because a truncated-but-successful lookup proves Git found a repository; reporting no-repository-found there would be wrong.
const ROOT_OVER_LIMIT = "Working-tree inspection refused: repository root check exceeded output limit.";
const UNEXPECTED_ROOT_OUTPUT = "Could not locate repository root: unexpected Git output";
// A bare repository has no top level, so the lookup answers with this fatal instead of printing one. Working-tree commands report the same fatal there, so it is matched as a stable substring only, never as a full sentence.
const WORK_TREE_FATAL = /must be run in a work tree/i;

// Nothing is auto-selected when discovery fails: the caller gets candidates for the dir parameter and re-issues. Candidates are immediate children that contain .git as a directory or file; dotfiles count, symlinks are not followed, and the depth limit is one level. Names come from fs.readdir, so they bypass clean(); names containing control characters or newlines are quoted rather than stripped, because stripping makes two different names collide. Candidate detection costs no Git invocation, so each name is an unverified hint: a stale gitfile answers with `fatal: invalid gitfile format: <path>`, exit 128, when the caller runs an inspection there.
const CANDIDATE_SCAN_LIMIT = 50;
const CANDIDATE_REPORT_LIMIT = 20;
const NEEDS_QUOTING = /[\x00-\x1f\x7f-\x9f]/;
// Byte-wise order as defined by the plan. For valid scalar values UTF-8 byte order equals code-point order, so this matches JS default sort; fixture names are restricted to ASCII.
const byteCompare = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
const quoteName = (name: string) => NEEDS_QUOTING.test(name) ? JSON.stringify(name) : name;

// Collect all candidate names first, then sort, then truncate. The scan cap counts every entry read, including entries skipped because they are symlinks or not directories.
async function scanCandidates(target: string) {
	const entries = await readdir(target, { withFileTypes: true }).catch(() => null);
	if (!entries) return { names: [], capped: false };
	const names: string[] = [];
	for (const entry of entries.slice(0, CANDIDATE_SCAN_LIMIT)) {
		if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
		// lstat keeps a symlinked .git from being counted through its target, consistent with not following symlinks.
		const marker = await lstat(path.join(target, entry.name, ".git")).catch(() => null);
		if (marker && (marker.isDirectory() || marker.isFile())) names.push(entry.name);
	}
	return { names: names.sort(byteCompare).slice(0, CANDIDATE_REPORT_LIMIT), capped: entries.length > CANDIDATE_SCAN_LIMIT };
}

// Guidance note for case 2: discovery succeeded and that repository has other registered worktrees. Only linked
// worktrees count toward the trigger — the main working tree never does, even though porcelain always prints it as
// the first record with no flag marking it — so the note fires only when a record after the first is not the resolved
// checkout. Whether that is true cannot be known without asking Git, so this costs one invocation on every successful
// non-bare discovery. Applicability is decided by parsing, not by guessing from the filesystem.
const WORKTREE_RECORD_LIMIT = 20;
// The appended message states its own bound instead of OUTPUT_LIMIT: it lists at most WORKTREE_RECORD_LIMIT records,
// and the note text itself is built outside the captured output. This cap comes from the same 4096-character path
// limit validate() applies, so a caller outputLimit smaller than the note still gets the full guidance.
const WORKTREE_GUIDANCE_LIMIT = WORKTREE_RECORD_LIMIT * PATH_MAX_LENGTH;

// What counts as an entry, matching the observed porcelain format on Git 2.53.0: each record begins with a line starting "worktree ",
// records are separated by a blank line, and later fields (HEAD, branch, detached) do not start one. Porcelain prints
// paths unquoted, so a path containing a newline is read as its first line only — the one case parsing cannot reconstruct.
function parseWorktreeRecords(text: string): string[] {
	const records: string[] = [];
	let current: string | undefined;
	const flush = () => { if (current !== undefined) { records.push(current); current = undefined; } };
	for (const line of text.split("\n")) {
		if (!line) { flush(); continue; }
		if (line.startsWith(WORKTREE_PREFIX)) { flush(); current = line.slice(WORKTREE_PREFIX.length).trimEnd(); continue; }
	}
	flush();
	return records.slice(0, WORKTREE_RECORD_LIMIT);
}

// Anomalies on this optional extra invocation cannot turn a successful inspection into an error, so nothing is appended
// when Git could not answer completely. The main working tree is shown in the note as the current repository whenever
// it is the resolved checkout, and the records keep porcelain order rather than being sorted.
async function worktreeGuidance(top: string, runAt: RunOptions) {
	const list = await runGit(["worktree", "list", "--porcelain"], { ...runAt, outputLimit: WORKTREE_GUIDANCE_LIMIT });
	// A truncated answer keeps its wording like the other calls do, so a partial list can still be reported with the caveat stated below.
	if (list.error || list.cancelled || list.timedOut || (!list.truncated && list.code !== 0)) return null;
	const records = parseWorktreeRecords(list.text);
	if (records.length < 2) return null;
	if (!records.slice(1).some((record) => record !== top)) return null;
	// Every bound that applies to this message is stated here, including the byte cap the lookup itself used.
	const bounds = [`${WORKTREE_RECORD_LIMIT} records maximum`, `${WORKTREE_GUIDANCE_LIMIT} bytes of Git output maximum`, "this appended message is not bounded by the tool output limit"];
	if (list.truncated) bounds.push("the list may be incomplete because Git output was cut off at that cap");
	// Names come from cleaned output, where control characters are already removed, so unlike the candidate list nothing here needs quoting.
	const label = (record: string) => record === top ? `${record} (current repository${record === records[0] ? ", main working tree" : ""})` : record;
	const parts = [`Worktree guidance (${bounds.join(", ")}):`, `Records in git worktree list --porcelain order, which lists the main working tree first: ${records.map(label).join(", ")}.`, `Nothing was auto-selected; pass the "dir" parameter with a path from this list that is inside the session working directory.`];
	return parts.join(" ");
}

// Built as a report() note so Git's own wording, content and details stay intact.
function noRepositoryNote(target: string, candidates: { names: string[]; capped: boolean }) {
	const limits = ["immediate children only", `at most ${CANDIDATE_SCAN_LIMIT} entries scanned${candidates.capped ? `, stopped at that limit` : ""}`, `first ${CANDIDATE_REPORT_LIMIT} reported sorted byte-wise`].join(", ");
	const parts = [`No repository found from ${target}.`, `Pass the "dir" parameter with a directory inside a Git repository or linked worktree.`, `Candidates under this directory (${limits}): ${candidates.names.map(quoteName).join(", ") || "none"}.`];
	if (candidates.names.length) parts.push("Some candidates may not resolve.");
	return parts.join(" ");
}

// Confirming bareness costs an extra invocation, so it runs only after a lookup failed with that fatal. It fails closed on the shape like the lookup above: anything other than exactly true falls back to reporting the failed lookup as no repository found.
async function confirmBare(options: RunOptions) {
	const result = await runGit(["rev-parse", "--is-bare-repository"], options);
	return !result.truncated && !failed(result) && result.stdout.trim() === "true";
}

const KIND_PARAMETERS: Record<Kind, string[]> = { diff: ["mode", "from", "to", "paths", "dir"], status: ["dir"], log: ["ref", "limit", "paths", "dir"], show: ["ref", "paths", "dir"] };
const simplePathString = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= PATH_MAX_LENGTH && !value.includes("\0");

// A ref name, checked as a simple commit, branch or tag name. Throws on anything else.
function requireRef(value: unknown, name: string): string {
	if (typeof value !== "string" || value.length > REF_MAX_LENGTH || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) || value.includes("..") || value.endsWith(".") || value.includes("//")) throw new Error(`Invalid ${name}: use a simple commit, branch, or tag name`);
	return value;
}

// The git arguments and refs for a diff. Throws when mode, from and to do not fit together.
function diffArguments(input: Input): { args: string[]; refs: string[] } {
	const mode = input.mode === undefined ? "unstaged" : input.mode;
	if (!["unstaged", "staged", "range"].includes(mode as string)) throw new Error("mode must be unstaged, staged, or range");
	const refs: string[] = [];
	if (mode === "range") refs.push(requireRef(input.from, "from"), requireRef(input.to, "to"));
	else if (input.from !== undefined || input.to !== undefined) throw new Error("from and to are only valid for range diffs");
	return { args: ["diff", "--no-ext-diff", "--no-textconv", "--no-color", ...(mode === "staged" ? ["--cached"] : [])], refs };
}

// The git arguments and refs for a log. Throws when ref or limit is invalid.
function logArguments(input: Input): { args: string[]; refs: string[] } {
	const refs = input.ref === undefined ? [] : [requireRef(input.ref, "ref")];
	const limit = input.limit ?? LOG_DEFAULT_LIMIT;
	if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > LOG_MAX_LIMIT) throw new Error(`limit must be an integer from 1 to ${LOG_MAX_LIMIT}`);
	return { args: ["log", "--no-color", "--no-decorate", "--format=%H %s", `--max-count=${limit}`], refs };
}

// The git arguments and refs for the kind.
function kindArguments(kind: Kind, input: Input): { args: string[]; refs: string[] } {
	if (kind === "diff") return diffArguments(input);
	if (kind === "log") return logArguments(input);
	if (kind === "status") return { args: ["status", "--porcelain=v1", "--branch", "--untracked-files=all"], refs: [] };
	return { args: ["show", "--no-ext-diff", "--no-textconv", "--no-color", "--format=fuller", "--first-parent", "-m"], refs: [requireRef(input.ref, "ref")] };
}

// validate() stays synchronous: it resolves dir against the caller's working directory but does not check that it exists or lies inside that directory, because that is a validation-stage rejection answered by the plain catch path before any header can be built. The existence, directory-type and containment checks belong in inspectGit (checkRunDirectory), which also builds the ReportScope report() needs.
function validate(kind: Kind, input: Input, options: RunOptions): { dir: string; paths: string[]; refs: string[]; args: string[] } {
	if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected an argument object");
	const allowed = KIND_PARAMETERS[kind];
	for (const key of Object.keys(input)) if (!allowed.includes(key)) throw new Error(`Unknown parameter: ${key}`);
	// Through a tool call the schema maxLength answers first, so an over-long value never reaches this check; direct calls are rejected here with the same rule.
	if (input.dir !== undefined && !simplePathString(input.dir)) throw new Error(`dir must be a nonempty path string of at most ${PATH_MAX_LENGTH} characters`);
	const paths = input.paths === undefined ? [] : input.paths;
	if (!Array.isArray(paths) || paths.length > PATHS_MAX_COUNT || !paths.every(simplePathString)) throw new Error(`paths must be an array of at most ${PATHS_MAX_COUNT} nonempty path strings`);
	const { args, refs } = kindArguments(kind, input);
	return { dir: path.resolve(options.cwd, input.dir ?? "."), paths, refs, args };
}

type Report = ReturnType<typeof report>;
// What the discovery lookup learned about the run directory: whether it is a bare repository, the prefix from the run directory to the top level, and the notes to append to the final report.
type Repository = { bare: boolean; prefix: string; notes: string[] };

// dir must resolve inside the session working directory. Both sides are compared as real paths, so a symlink inside the working directory that points outside it is refused. A target that exists and is a directory is checked first; the existence message is a validation-stage rejection. Returns whether the target itself is a symlink, which decides how the submodule prefix is derived.
async function checkRunDirectory(dir: string, cwd: string) {
	// A passed dir may itself be a symlink that resolves to a directory; candidate children under it are never followed. lstat is used on the target so a symlink is identified as one instead of being reported by its target's type.
	const link = await lstat(dir).catch(() => null);
	const linked = !!link?.isSymbolicLink();
	const type = linked ? await stat(dir).catch(() => null) : link;
	if (!type?.isDirectory()) throw new Error(`dir must exist and be a directory: ${dir}`);
	const relative = path.relative(await realpath(cwd), await realpath(dir));
	if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error(`dir must be inside the session working directory: ${dir}`);
	return linked;
}

// One bounded discovery lookup runs before anything else, for every kind, so target selection does not depend on which kind needs a working tree. Its result also feeds the submodule scan instead of a second call. Returns the finished report when no repository resolves.
async function locateRepository(dir: string, linked: boolean, scope: ReportScope, runAt: RunOptions): Promise<Repository | Report> {
	const root = await runGit(["rev-parse", "--show-toplevel"], runAt);
	if (root.truncated) throw new Error(ROOT_OVER_LIMIT);
	// Anomalies on this lookup — timeout, cancellation, spawn failure, any non-zero exit — go under the no-repository label, except the work-tree fatal, which is how a bare repository answers. A bare repository has no top level to resolve or print, but log and show still work there, so that case is confirmed before the label is used.
	if (failed(root)) {
		if (!(WORK_TREE_FATAL.test(root.text) && await confirmBare(runAt))) return report(root, "Could not locate repository root", scope, [noRepositoryNote(dir, await scanCandidates(dir))]);
		return { bare: true, prefix: "", notes: [] };
	}
	const top = root.stdout.trim();
	if (!ROOT_PATH.test(top)) throw new Error(UNEXPECTED_ROOT_OUTPUT);
	scope.top = top;
	// This branch cannot be reached from a bare repository, which has no top level to compare records against, so there is no note there.
	const notes: string[] = [];
	const guidance = await worktreeGuidance(top, runAt);
	if (guidance) notes.push(guidance);
	// Prefix for the submodule scan. Deriving it compares the run directory against the physical top level, which is wrong when the target was reached through a symlink: measured on Git 2.53.0 --show-toplevel printed the physical path while --show-cdup printed "../" from the same run directory. So derive only for a direct target and ask Git otherwise, which costs one more invocation. Git reports the physical path, so the two derivations are not equivalent in all cases.
	let prefix: string;
	if (linked) {
		const cdup = await runGit(["rev-parse", "--show-cdup"], runAt);
		if (cdup.truncated) throw new Error(ROOT_OVER_LIMIT);
		if (failed(cdup)) return report(cdup, "Could not locate repository root", scope, notes);
		prefix = cdup.stdout.trim();
	} else {
		prefix = path.relative(dir, top);
	}
	if (!PREFIX_CHAIN.test(prefix)) throw new Error(UNEXPECTED_ROOT_OUTPUT);
	return { bare: false, prefix, notes };
}

// Worktree comparisons and status can run repository-configured clean/process filters. Refuse rather than silently produce an unfiltered, misleading comparison. Returns a finished report when Git could not answer.
async function refuseFilteredWorkingTree(repository: Repository, scope: ReportScope, runAt: RunOptions): Promise<Report | undefined> {
	const filters = await runGit(["config", "--get-regexp", "^filter\\."], runAt);
	if (filters.truncated) throw new Error("Working-tree inspection refused: filter configuration check exceeded output limit.");
	if (filters.code !== 1 || filters.cancelled || filters.timedOut || filters.error) {
		if (!failed(filters)) throw new Error("Working-tree inspection refused: repository config contains filter drivers.");
		return report(filters, "Could not check repository filter configuration", scope, repository.notes);
	}
	// In a bare repository ls-files --stage returns empty output with exit 0, which cannot be read as success, so this scan is skipped there. The kinds that need a working tree reach Git's own fatal instead.
	if (repository.bare) return undefined;
	// Git may inspect a submodule's working tree using that repository's filters. Check the whole superproject index even when called from a subdirectory, using the prefix above.
	const index = await scanSubmodules(repository.prefix, runAt);
	if (index.result.truncated) throw new Error("Working-tree inspection refused: submodule check exceeded output limit.");
	if (failed(index.result)) return report(index.result, "Could not check repository submodules", scope, repository.notes);
	if (index.invalid) throw new Error("Working-tree inspection refused: unexpected submodule check output.");
	if (index.hasSubmodule) throw new Error("Working-tree inspection refused: index contains submodules, whose filters cannot be safely checked.");
	return undefined;
}

// Resolves each ref to a commit hash. Returns the hashes, or the finished report for the first ref Git could not resolve.
async function resolveRefs(refs: string[], scope: ReportScope, notes: string[], runAt: RunOptions): Promise<string[] | Report> {
	const hashes: string[] = [];
	for (const ref of refs) {
		const result = await runGit(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], runAt);
		if (failed(result) || result.truncated) return report(result, `Could not resolve ref ${ref}`, scope, notes);
		const hash = result.stdout.trim();
		if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash)) throw new Error(`Could not resolve ref ${ref}: unexpected Git output`);
		hashes.push(hash);
	}
	return hashes;
}

const isReport = (value: unknown): value is Report => typeof value === "object" && value !== null && "content" in value;

export async function inspectGit(kind: Kind, input: Input, options: RunOptions) {
	try {
		const { dir, paths, refs, args } = validate(kind, input, options);
		// Compared after normalising, so a trailing separator or an unnormalised path in the caller's cwd does not make a header appear where nothing differs.
		const scope: ReportScope = { cwd: path.resolve(options.cwd), target: dir };
		const linked = await checkRunDirectory(dir, options.cwd);
		const runAt = { ...options, cwd: dir };
		const repository = await locateRepository(dir, linked, scope, runAt);
		if (isReport(repository)) return repository;
		if (kind === "status" || (kind === "diff" && (input.mode === undefined || input.mode === "unstaged"))) {
			const refusal = await refuseFilteredWorkingTree(repository, scope, runAt);
			if (refusal) return refusal;
		}
		const hashes = await resolveRefs(refs, scope, repository.notes, runAt);
		if (isReport(hashes)) return hashes;
		const result = await runGit([...args, ...hashes, "--", ...paths], runAt);
		return report(result, "Git inspection", scope, repository.notes);
	} catch (error) { return toolError(`git_r_${kind}`, error); }
}

// One note per anomaly the run showed, in the order the caller reads them.
function resultNotes(result: ProcessResult): string[] {
	const notes: string[] = [];
	if (result.truncated) notes.push("Output truncated at limit; process stopped.");
	if (result.timedOut) notes.push("Git timed out; process stopped.");
	if (result.cancelled) notes.push("Git cancelled; process stopped.");
	if (result.error) notes.push(`Could not start Git: ${result.error}`);
	if (!result.truncated && result.code !== 0 && !result.timedOut && !result.cancelled && !result.error) notes.push(`Git failed (exit ${result.code}).`);
	return notes;
}

// The header names the run directory and the repository top level only when either differs from the caller's working directory, so the ordinary case keeps the plain label and byte-for-byte output.
function report(result: ProcessResult, label: string, scope: ReportScope, extraNotes: string[] = []) {
	const differs = scope.target !== scope.cwd || (scope.top !== undefined && scope.top !== scope.cwd);
	const header = `${label}${differs ? ` (run directory ${scope.target}${scope.top ? `, repository ${scope.top}` : ""})` : ""}`;
	// Anomaly notes come first, then the guidance for the dir parameter, in the order the caller acts on them.
	const notes = [...resultNotes(result), ...extraNotes];
	return { content: [{ type: "text" as const, text: `${header}:\n${result.text}${notes.length ? `\n[${notes.join(" ")}]` : ""}` }], details: { exitCode: result.code, truncated: result.truncated, timedOut: result.timedOut, cancelled: result.cancelled }, isError: !!(result.error || result.timedOut || result.cancelled || (!result.truncated && result.code !== 0)) };
}
