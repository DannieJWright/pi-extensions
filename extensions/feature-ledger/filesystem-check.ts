// The filesystem and git findings of ledger_check. model.ts holds the checks that need no filesystem;
// these need it, so they live apart. The caller supplies the session root and the git exec, and a test
// can supply a failing `access` to exercise a permission or I/O failure without real permissions.

import { access as fsAccess } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { errorCode } from "../../lib/errors.ts";
import { resolveRepoRoot, type Exec } from "./git.ts";
import { problemTarget, type ParsedLedger } from "./model.ts";
import { missingInputWarning, missingPlanProblem, missingWorkspaceProblem, outsideRepoProblem, planReference, resolveWorkspace, unreadablePathProblem } from "./paths.ts";

export type FilesystemCheckInput = {
	// The session root: plan references and relative files.in entries resolve against it, not the repository.
	cwd: string;
	exec: Exec;
	// Defaults to node:fs/promises access.
	access?: (path: string) => Promise<void>;
};

// Only ENOENT and ENOTDIR mean the path is not there. Any other failure (EACCES, EIO, ...) says nothing
// about whether the path exists, so it is returned as its error code for the caller to report as unreadable.
type PathState = "present" | "missing" | { unreadable: string };

async function pathState(path: string, access: (path: string) => Promise<void>): Promise<PathState> {
	try {
		await access(path);
		return "present";
	} catch (error) {
		const code = errorCode(error);
		if (code === "ENOENT" || code === "ENOTDIR") return "missing";
		return { unreadable: code ?? "unknown error" };
	}
}

// A missing files.in entry is a warning, since an author may name a file an earlier step will create.
// A path that cannot be examined is a problem: it is not a draft, it is a failure the author must resolve.
export async function checkFilesystem(parsed: ParsedLedger, input: FilesystemCheckInput): Promise<{ problems: string[]; warnings: string[] }> {
	const problems: string[] = [];
	const warnings: string[] = [];
	if (!parsed.ledger) return { problems, warnings };
	const access = input.access ?? fsAccess;
	for (const [i, item] of parsed.ledger.features.entries()) {
		const target = (field: string) => problemTarget(parsed.indexes[i], item.id, field);
		const workspace = resolveWorkspace(input.cwd, item, parsed.ledger.workspace);
		const workspaceState = await pathState(workspace, access);
		if (workspaceState === "missing") {
			problems.push(missingWorkspaceProblem(target("workspace"), workspace));
			continue;
		}
		if (workspaceState !== "present") {
			problems.push(unreadablePathProblem(target("workspace"), workspace, workspaceState.unreadable));
			continue;
		}
		if (!(await resolveRepoRoot(workspace, input.exec))) problems.push(outsideRepoProblem(target("workspace"), workspace));
		for (const entry of item.files.in) {
			const path = isAbsolute(entry) ? entry : join(input.cwd, entry);
			const state = await pathState(path, access);
			if (state === "missing") warnings.push(missingInputWarning(target("files.in"), path));
			else if (state !== "present") problems.push(unreadablePathProblem(target("files.in"), path, state.unreadable));
		}
		const ref = planReference(item.goal);
		if (ref) {
			const state = await pathState(join(input.cwd, ref), access);
			if (state === "missing") problems.push(missingPlanProblem(target("goal"), ref));
			else if (state !== "present") problems.push(unreadablePathProblem(target("goal"), ref, state.unreadable));
		}
	}
	return { problems, warnings };
}
