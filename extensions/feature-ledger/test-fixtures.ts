// Shared fixtures for the ledger test files. Test-only: the extension code must not import this file.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseLedger } from "./model.ts";
import { exec } from "./test-harness.ts";

// The write steps take the resolved context, so the tests build it the same way the tool does: the
// parsed ledger is read once and passed in.
export const itemOpts = <Extra extends object>(cwd: string, ledgerPath: string, id: string, extra: Extra) => ({
	cwd, ledgerPath, ledger: parseLedger(readFileSync(ledgerPath, "utf8")).ledger!, workspace: cwd, repoRoot: cwd, branch: "", id, exec, ...extra,
});

// For a call that must reject: the rejection as a checked Error, and a failure when the call resolves instead.
export const rejected = (error: unknown): Error => { assert.ok(error instanceof Error, "expected an Error"); return error; };

export const resolvedUnexpectedly = (): never => assert.fail("expected the call to reject");

export const FIXTURE = `ledger:
  description: Test fixture.
  workspace: .
  branch: {BRANCH}
  validation_scripts:
    - echo base-ok

  features:
    - id: alpha
      status: todo
      goal: >
        Do the thing.
      short_goal: Do the thing.
      acceptance_criteria:
        - The thing is done.
      constraints:
        - No new dependencies.
      files:
        in:
          - src/a.ts
        out: []
      tests:
        - tests/a.test.ts
      limitations:
        - Existing limitation.
      summary: ''
      commits: {}
`;

export const GOAL_WITH_PLAN = FIXTURE.replace(
	"      goal: >\n        Do the thing.",
	"      goal: Option 9 of plan/2026-11-18_missing-plan.md. Do the thing.",
);

// An item written by hand for the workspace tests. Fields go after short_goal, the order
// serializeLedger uses.
export function itemLedger(fields: string[]): string {
	return [
		"ledger:",
		"  branch: feature-x",
		"  features:",
		"    - id: alpha",
		"      status: todo",
		"      goal: Do the thing.",
		"      short_goal: Do the thing.",
		...fields,
		"      acceptance_criteria: [],",
		"      constraints: [],",
		"      files: { in: [], out: [] }",
		"      tests: [],",
		"      limitations: [],",
		"      summary: ''",
		"      commits: {}",
	].join("\n");
}

export const commitIn = (cwd: string, message: string) => exec("git", ["-c", "user.email=test@example.com", "-c", "user.name=Ledger Test", "commit", "-q", "-m", message], cwd);

export async function initWorkspace(cwd: string): Promise<void> {
	for (const args of [["init", "-q"], ["config", "user.email", "ledger-test@localhost"], ["config", "user.name", "Ledger Test"]]) {
		const result = await exec("git", args, cwd);
		assert.equal(result.code, 0, result.stderr);
	}
}
