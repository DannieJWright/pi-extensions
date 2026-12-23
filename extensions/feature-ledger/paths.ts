// Feature ledger path helpers: the ledger file path, the workspace an item works in, and the path
// arithmetic and check wording for them. No git calls; none of these helpers needs a Pi session.

import { mkdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { LedgerItem } from "./model.ts";

export async function ensureParent(path: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
}

// Pure path helper for the tools: no git and no filesystem access. The caller supplies the session
// root and the four sources; the pointer file (plan/ledger.path in the session root) is read by the
// caller, so this stays testable. Precedence: explicit, then env, then pointer, then default.
// Relative values resolve against the session root; absolute values are used as given. Any extension
// is accepted, so .yml and .yaml both work and nothing checks an extension. The default is required:
// a caller that trusts the result reads it as a file, so an empty result would be a directory.
export function resolveLedgerPath(cwd: string, opts: { explicit?: string; env?: string; pointer?: string; default: string }): string {
	const value = firstNonEmpty(opts.explicit, opts.env, opts.pointer, opts.default);
	if (!value) throw new Error("resolveLedgerPath: every source is empty, so there is no ledger file to read");
	return isAbsolute(value) ? value : resolve(cwd, value);
}

function firstNonEmpty(...values: (string | undefined)[]): string {
	for (const value of values) {
		if (value !== undefined && value !== "") return value;
	}
	return "";
}

// The directory the tools work from for an item: the item value, else the ledger-level
// workspace, else the session root. Relative to the session root; absolute as given.
// No git call and no filesystem check here, so it stays unit-testable.
export function resolveWorkspace(cwd: string, item: LedgerItem, ledgerDefault: string): string {
	const value = firstNonEmpty(item.workspace, ledgerDefault, ".");
	return isAbsolute(value) ? value : resolve(cwd, value);
}

// True when path is inside root. A path above root is not, so a change outside the item's
// own repository is reported as a warning instead of committed. Paths are compared as written;
// symlinks are not resolved.
export function isInside(path: string, root: string): boolean {
	const rel = relative(root, path);
	if (isAbsolute(rel)) return false;
	if (rel === "") return true;
	return rel.split(sep)[0] !== "..";
}

// Prefix a path reported by git so it reads from the session root. Git prints paths relative to the
// repository root even when run from a subdirectory, so each path is first converted to be relative to
// the workspace. A workspace that is the session root needs no prefix. A workspace above the session
// root cannot be expressed as a path from it, so those entries are absolute.
export function prefixFromRoot(cwd: string, workspace: string, repoRoot: string, paths: string[]): string[] {
	const fromWorkspace = (path: string) => relative(workspace, join(repoRoot, path));
	const prefix = relative(cwd, workspace);
	if (!prefix) return paths.map(fromWorkspace);
	// ".." as the first segment means the workspace is above the session root.
	if (!isAbsolute(prefix) && prefix.split(sep)[0] === "..") return paths.map((path) => join(workspace, fromWorkspace(path)));
	return paths.map((path) => join(prefix, fromWorkspace(path)));
}

// Two checks the tool wrapper runs because they need the filesystem or git. The wording follows the
// location line: the fact, then the consequence in parentheses.
export function planReference(goal: string): string | null {
	const match = goal.match(/plan\/[^\s,;:"']+\.md/);
	return match ? match[0] : null;
}

export function missingPlanProblem(at: string, ref: string): string {
	return `${at} names a plan file that does not exist (${ref})`;
}

// The check strings for the workspace, files.in, and plan checks. The tool wrapper runs the
// filesystem and git work and calls these, so the wording is fixed in the core. The field name
// comes from problemTarget, so these lines do not repeat it. A files.in entry is a warning, not a
// problem: an author may name a file an earlier step will create, so the check must not fail on it.
export function missingWorkspaceProblem(at: string, workspace: string): string {
	return `${at} does not exist (${workspace})`;
}

export function outsideRepoProblem(at: string, workspace: string): string {
	return `${at} is not inside a git repository (${workspace})`;
}

export function missingInputWarning(at: string, path: string): string {
	return `${at} names a path that does not exist yet (${path})`;
}

// A path that exists-or-not could not be decided: the filesystem refused or failed (EACCES, EIO, ...)
// rather than answering "not there". It is a problem for every field, files.in included, because the
// path is not a draft an earlier step will create. The code is the errno code, so the line is stable.
export function unreadablePathProblem(at: string, path: string, code: string): string {
	return `${at} cannot be checked (${path}): ${code}`;
}
