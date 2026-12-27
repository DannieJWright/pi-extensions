// Feature ledger git views: the git calls behind a work step, the porcelain parsing, the patch and
// diff views a start response carries, and the ledger repository lookup. Each helper takes the exec the
// caller supplies, so these stay testable without a Pi session.

import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { isInside } from "./paths.ts";

export type ExecResult = { code: number; stdout: string; stderr: string };
export type Exec = (command: string, args: string[], cwd: string) => Promise<ExecResult>;

// What the git views read: the injected exec, the repository a commit is made in, and the ledger file.
export interface GitContext {
	exec: Exec;
	repoRoot: string;
	ledgerPath: string;
}

// The repository an item's commit is made in. exec is passed in rather than called here, so the
// helper stays testable. An empty result means the workspace is not inside a git repository, which
// the caller reports with the workspace named.
export async function resolveRepoRoot(workspace: string, exec: Exec): Promise<string> {
	const root = (await exec("git", ["rev-parse", "--show-toplevel"], workspace)).stdout.trim();
	return root;
}

// git add can record a removal or a rename, so a D or R entry is addable without the path on disk.
// Every other entry needs the path to exist and be a regular file, a symbolic link, or a
// git-directory. The sandbox view shows project-root dotfiles as character devices, so `git add -A`
// fails on them with exit 128; those entries are skipped. The same filter answers whether the working
// tree has changes, so sandbox noise alone does not pass that check.
// Entries are read with `--porcelain -z`: records are NUL-separated and paths are not quoted, so a
// path with a space parses correctly. For a rename or a copy, -z writes the destination path first,
// then the source path, as two records with no arrow; the destination is the path that exists.
// Git 2.2 or later is assumed (this repository runs git 2.53).
export type EntryStat = (path: string) => Promise<Pick<Stats, "isFile" | "isSymbolicLink" | "isDirectory">>;

export function isAddableEntry(info: Pick<Stats, "isFile" | "isSymbolicLink" | "isDirectory">): boolean {
	return info.isFile() || info.isSymbolicLink() || info.isDirectory();
}

// The status field is the two-letter column of a porcelain record. Either letter being D or R means
// git can record the change. A conflict code (DU, UD, DD) is included: git add on an unmerged path
// records the working-tree version, which resolves the conflict.
export function isAddableStatus(field: string): boolean {
	return field.includes("D") || field.includes("R");
}

export interface PorcelainEntry {
	status: string;
	path: string;
}

export function parsePorcelain(porcelain: string): PorcelainEntry[] {
	const entries: PorcelainEntry[] = [];
	const records = porcelain.split("\0");
	for (let i = 0; i < records.length; i++) {
		const record = records[i];
		if (record.length < 4) continue;
		const status = record.slice(0, 2);
		const path = record.slice(3);
		entries.push({ status, path });
		// A rename or a copy is two records with no arrow: the destination first, then the source.
		// The destination is the entry, the path that exists; the source record is consumed here so
		// it is not read as a record of its own.
		if (status === "R " || status === "C ") i++;
	}
	return entries;
}

export async function addablePaths(porcelain: string, repoRoot: string, stat: EntryStat = lstat): Promise<string[]> {
	const paths: string[] = [];
	for (const entry of parsePorcelain(porcelain)) {
		if (isAddableStatus(entry.status)) { paths.push(entry.path); continue; }
		let info;
		try {
			info = await stat(join(repoRoot, entry.path));
		} catch {
			continue; // the entry is no longer there
		}
		if (isAddableEntry(info)) paths.push(entry.path);
	}
	return paths;
}

// The fingerprint a verify pass saves and a submit compares against: HEAD plus every working-tree
// change a submit could commit, with the ledger file excluded (plan 3.4.2). The porcelain status
// list is the one readWorkPaths uses; the ledger entry is dropped, the rest are sorted by path,
// and each entry hashes its status code, path, content byte length and content bytes. A file that
// cannot be read (a deletion, a broken link) hashes a fixed marker. The length prefix keeps the
// serialization unambiguous when content contains the NUL separators.
const UNREADABLE_MARKER = "<unreadable>";

export async function workTreeFingerprint(workspace: string, ledgerPath: string, exec: Exec): Promise<string> {
	const repoRoot = await resolveRepoRoot(workspace, exec);
	if (!repoRoot) throw new Error(`workspace ${workspace} is not inside a git repository`);
	const opts: GitContext = { exec, repoRoot, ledgerPath };
	const head = (await gitResult(opts, ["rev-parse", "HEAD"])).trim();
	const status = await gitResult(opts, ["status", "--porcelain", "-z", "--untracked-files=all", "--no-renames"]);
	const excluded = ledgerRepoPath(opts);
	const entries = parsePorcelain(status)
		.filter((entry) => entry.path !== excluded)
		.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	const hash = createHash("sha256");
	hash.update(`${head}\0`);
	for (const entry of entries) {
		let content: Buffer;
		try {
			content = await readFile(join(repoRoot, entry.path));
		} catch {
			content = Buffer.from(UNREADABLE_MARKER);
		}
		hash.update(`${entry.status}\0${entry.path}\0${content.length}\0`);
		hash.update(content);
	}
	return hash.digest("hex");
}

export interface PatchView {
	files: string[];
	stat: string;
	patch: string;
	truncated: boolean;
	full_patch_path?: string;
}

export interface DiffView {
	from: string;
	to: string;
	implementation: PatchView;
	ledger_metadata: PatchView;
	// Set when there is no base to compare against. The views are then empty and the note says why.
	note?: string;
}

// A start response can contain four patch previews: cumulative and latest, implementation and ledger
// metadata. They share one byte budget for the whole response rather than each getting its own bound,
// so a view includes only what remains of the allowance. An exhausted allowance returns files and stat
// with a note pointing at the full-patch artifacts. The note itself is not counted against the budget.
// 4 KiB: enough for a readable preview of the changes without filling the response.
const BYTES_PER_KIB = 1024;
export const PATCH_BUDGET_BYTES = 4 * BYTES_PER_KIB;

export type PatchBudget = { remaining: number };

export async function gitResult(opts: GitContext, args: string[]): Promise<string> {
	const result = await opts.exec("git", args, opts.repoRoot);
	if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr || result.stdout}`);
	return result.stdout;
}

export function ledgerRepoPath(opts: GitContext): string | undefined {
	return isInside(opts.ledgerPath, opts.repoRoot) ? relative(opts.repoRoot, opts.ledgerPath) : undefined;
}

async function patchView(opts: GitContext, from: string, to: string, pathspec: string[], artifactDir: string, budget: PatchBudget): Promise<PatchView> {
	const args = [from, to, "--", ...pathspec];
	const files = (await gitResult(opts, ["diff", "--name-only", "-z", ...args])).split("\0").filter(Boolean);
	const stat = await gitResult(opts, ["diff", "--stat", ...args]);
	const fullPatch = await gitResult(opts, ["diff", "--binary", ...args]);
	const bytes = Buffer.from(fullPatch);
	if (!bytes.length || bytes.length <= budget.remaining) {
		budget.remaining -= bytes.length;
		return { files, stat, patch: fullPatch, truncated: false };
	}
	const dir = await mkdtemp(join(artifactDir, "ledger-patch-"));
	const fullPatchPath = join(dir, "full.patch");
	await writeFile(fullPatchPath, fullPatch);
	const share = Math.max(0, budget.remaining);
	budget.remaining -= share;
	return { files, stat, patch: `${bytes.subarray(0, share).toString("utf8")}\n[Patch truncated; full patch: ${fullPatchPath}]`, truncated: true, full_patch_path: fullPatchPath };
}

// The four views of one response share a single budget object created by the caller.
export async function workDiff(opts: GitContext, from: string, to: string, budget: PatchBudget, artifactDir = tmpdir()): Promise<DiffView> {
	const ledgerPath = ledgerRepoPath(opts);
	const implementation = await patchView(opts, from, to, ledgerPath ? [".", `:(exclude,literal)${ledgerPath}`] : ["."], artifactDir, budget);
	const ledger_metadata = ledgerPath
		? await patchView(opts, from, to, [`:(literal)${ledgerPath}`], artifactDir, budget)
		: { files: [], stat: "", patch: "", truncated: false };
	return { from, to, implementation, ledger_metadata };
}

const emptyPatch = (): PatchView => ({ files: [], stat: "", patch: "", truncated: false });

// A recorded submission commit can be the first commit in the repository, which has no parent, so `<sha>^`
// resolves to nothing. Report that as an empty latest view with the reason instead of failing inside
// gitResult. A commit that cannot be read at all still reports the git failure; only a readable commit
// with no parent gets the note. The cumulative view keeps resolving its base from the ledger record.
export async function latestDiff(opts: GitContext, sha: string, budget: PatchBudget, artifactDir = tmpdir()): Promise<DiffView> {
	const listed = await opts.exec("git", ["rev-list", "-n", "1", "--parents", sha], opts.repoRoot);
	if (listed.code !== 0) throw new Error(`git rev-list failed: ${listed.stderr || listed.stdout}`);
	const tokens = listed.stdout.trim().split(/\s+/);
	if (tokens.length < 2) return { from: "", to: sha, implementation: emptyPatch(), ledger_metadata: emptyPatch(), note: `Submission commit ${sha} is the first commit in the repository and has no parent, so the latest view is empty.` };
	return workDiff(opts, tokens[1], sha, budget, artifactDir);
}

// Resolve the ledger repository independently of the workspace. An untracked path is not committed.
export async function trackedLedger(opts: GitContext): Promise<{ root: string; path: string; head: string } | null> {
	const dir = dirname(opts.ledgerPath);
	const result = await opts.exec("git", ["rev-parse", "--show-toplevel"], dir);
	if (result.code !== 0) {
		if (/not a git repository/i.test(result.stderr)) return null;
		throw new Error(`cannot inspect ledger repository: ${result.stderr || result.stdout}`);
	}
	const root = result.stdout.trim();
	if (!root || !isInside(opts.ledgerPath, root)) throw new Error("cannot resolve ledger repository path");
	const path = relative(root, opts.ledgerPath);
	const files = await opts.exec("git", ["ls-files", "-z", "--", `:(literal)${path}`], root);
	if (files.code !== 0) throw new Error(`cannot check whether ledger is tracked: ${files.stderr || files.stdout}`);
	const head = await opts.exec("git", ["rev-parse", "--verify", "HEAD"], root);
	if (head.code !== 0 || !head.stdout.trim()) {
		if (head.stderr.includes("Needed a single revision")) {
			const branch = await opts.exec("git", ["symbolic-ref", "--quiet", "HEAD"], root);
			if (branch.code === 0 && branch.stdout.trim()) {
				if (!files.stdout.split("\0").includes(path)) return null;
				return { root, path, head: "(unborn)" };
			}
		}
		throw new Error(`cannot read ledger repository HEAD: ${head.stderr || head.stdout}`);
	}
	if (!files.stdout.split("\0").includes(path)) {
		// A path staged for deletion is absent from the index but remains tracked at HEAD.
		const tree = await opts.exec("git", ["ls-tree", "--name-only", "-z", "HEAD", "--", `:(literal)${path}`], root);
		if (tree.code !== 0) throw new Error(`cannot inspect ledger at HEAD: ${tree.stderr || tree.stdout}`);
		if (!tree.stdout.split("\0").includes(path)) return null;
	}
	return { root, path, head: head.stdout.trim() };
}
