import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkFilesystem } from "./filesystem-check.ts";
import { exec } from "./test-harness.ts";
import { parseLedger } from "./model.ts";

// A ledger with one item. The item names a workspace, one input file and a plan file, so one run
// reaches all three filesystem checks. Fixtures live under a temporary directory only.
const ledgerText = (workspace: string) => `ledger:
  workspace: ${workspace}
  branch: feature-x
  features:
    - id: alpha
      status: todo
      goal: Option 1 of plan/named-plan.md. Do the thing.
      short_goal: Do the thing.
      acceptance_criteria:
        - Done.
      constraints:
        - None.
      files:
        in:
          - notes.md
        out: []
      tests:
        - tests/a.test.ts
      limitations: []
      summary: ''
      commits: {}
`;

const errnoError = (code: string) => Object.assign(new Error(`${code}: simulated failure`), { code });

// An access that fails with the given code for the paths ending in a suffix and succeeds otherwise.
const failingAccess = (code: string, ...suffixes: string[]) => async (path: string): Promise<void> => {
	if (suffixes.some((suffix) => path.endsWith(suffix))) throw errnoError(code);
};

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "feature-ledger-fs-"));
	try { await run(root); } finally { await rm(root, { recursive: true }); }
}

test("checkFilesystem keeps the wording for a missing workspace, a missing files.in entry and a missing plan file", async () => {
	await withRoot(async (root) => {
		const parsed = parseLedger(ledgerText("sub"));
		const workspace = join(root, "sub");
		assert.deepEqual(await checkFilesystem(parsed, { cwd: root, exec }), {
			problems: [`features[0] (alpha): workspace does not exist (${workspace})`],
			warnings: [],
		});
		// Present workspace outside a repository: the next line of the check, the git one.
		await mkdir(workspace);
		const present = await checkFilesystem(parsed, { cwd: root, exec });
		assert.deepEqual(present.problems, [
			`features[0] (alpha): workspace is not inside a git repository (${workspace})`,
			"features[0] (alpha): goal names a plan file that does not exist (plan/named-plan.md)",
		]);
		assert.deepEqual(present.warnings, [`features[0] (alpha): files.in names a path that does not exist yet (${join(root, "notes.md")})`]);
	});
});

test("checkFilesystem treats ENOENT and ENOTDIR as a missing path", async () => {
	await withRoot(async (root) => {
		for (const code of ["ENOENT", "ENOTDIR"]) {
			const result = await checkFilesystem(parseLedger(ledgerText("sub")), { cwd: root, exec, access: failingAccess(code, "sub", "notes.md", "named-plan.md") });
			assert.deepEqual(result.problems, [`features[0] (alpha): workspace does not exist (${join(root, "sub")})`], code);
		}
		await mkdir(join(root, "sub"));
		const inputOnly = await checkFilesystem(parseLedger(ledgerText("sub")), { cwd: root, exec, access: failingAccess("ENOTDIR", "notes.md") });
		assert.deepEqual(inputOnly.warnings, [`features[0] (alpha): files.in names a path that does not exist yet (${join(root, "notes.md")})`]);
	});
});

test("checkFilesystem reports a permission or I/O failure as a path that cannot be checked, not as a missing one", async () => {
	await withRoot(async (root) => {
		const parsed = parseLedger(ledgerText("sub"));
		const workspace = join(root, "sub");
		// The workspace cannot be examined: no repository check follows, and no "does not exist" line.
		const workspaceFailure = await checkFilesystem(parsed, { cwd: root, exec, access: failingAccess("EACCES", "sub") });
		assert.deepEqual(workspaceFailure.problems, [`features[0] (alpha): workspace cannot be checked (${workspace}): EACCES`]);
		assert.deepEqual(workspaceFailure.warnings, []);
		// A files.in entry and a plan file that cannot be examined are problems, never the missing-path warning.
		await mkdir(workspace);
		const inputFailure = await checkFilesystem(parsed, { cwd: root, exec, access: failingAccess("EIO", "notes.md", "named-plan.md") });
		assert.deepEqual(inputFailure.problems, [
			`features[0] (alpha): workspace is not inside a git repository (${workspace})`,
			`features[0] (alpha): files.in cannot be checked (${join(root, "notes.md")}): EIO`,
			"features[0] (alpha): goal cannot be checked (plan/named-plan.md): EIO",
		]);
		assert.deepEqual(inputFailure.warnings, []);
		// A failure without an errno code is still reported, not swallowed as missing.
		const noCode = await checkFilesystem(parsed, { cwd: root, exec, access: async (path) => { if (path.endsWith("sub")) throw new Error("boom"); } });
		assert.deepEqual(noCode.problems, [`features[0] (alpha): workspace cannot be checked (${workspace}): unknown error`]);
	});
});

test("checkFilesystem finds nothing to check in a file with no ledger model", async () => {
	assert.deepEqual(await checkFilesystem(parseLedger("other: value\n"), { cwd: tmpdir(), exec }), { problems: [], warnings: [] });
});
