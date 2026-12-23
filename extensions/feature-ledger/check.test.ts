// Regression coverage for the check CLI: malformed YAML must produce one clean
// stderr line, not an uncaught parse exception. See extensions/feature-ledger/check.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const check = fileURLToPath(new URL("./check.ts", import.meta.url));

// Run the CLI the way a user does, with HOME under test control so no user state is reachable.
function runCheck(ledgerPath: string, home: string) {
	return spawnSync(process.execPath, [check, ledgerPath], {
		encoding: "utf8",
		env: { ...process.env, HOME: home },
	});
}

test("check reports a list-shaped ledger as one clean line and exits 1", async () => {
	const dir = await mkdtemp(join(tmpdir(), "feature-ledger-check-"));
	try {
		const ledger = join(dir, "list-ledger.yaml");
		await writeFile(ledger, "- alpha\n- beta\n");
		const result = runCheck(ledger, dir);
		assert.equal(result.status, 1);
		assert.equal(result.stdout, "");
		const lines = result.stderr.trimEnd().split("\n");
		assert.equal(lines.length, 1);
		assert.match(lines[0], /^feature-ledger check: .*top level must be a mapping, found a list on line 1$/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("check reports other malformed YAML as one clean line and exits 1", async () => {
	const dir = await mkdtemp(join(tmpdir(), "feature-ledger-check-"));
	try {
		const ledger = join(dir, "bad-line.yaml");
		await writeFile(ledger, "hello world\n");
		const result = runCheck(ledger, dir);
		assert.equal(result.status, 1);
		const lines = result.stderr.trimEnd().split("\n");
		assert.equal(lines.length, 1);
		assert.match(lines[0], /^feature-ledger check: .*bad line 1: hello world$/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("check prints the parses line and exits 0 for a valid ledger", async () => {
	const dir = await mkdtemp(join(tmpdir(), "feature-ledger-check-"));
	try {
		const ledger = join(dir, "valid.yaml");
		await writeFile(ledger, [
			"ledger:",
			"  branch: feature-x",
			"  features:",
			"    - id: alpha",
			"      status: todo",
			"      goal: Do the thing.",
			"      short_goal: Do the thing.",
			"      acceptance_criteria:",
			"        - Done.",
			"      constraints: []",
			"      files:",
			"        in: []",
			"        out: []",
			"      tests: []",
			"      limitations: []",
			"      summary: ''",
			"      commits: {}",
			"",
		].join("\n"));
		const result = runCheck(ledger, dir);
		assert.equal(result.status, 0);
		assert.match(result.stdout, /^feature-ledger check: .*parses \(1 features\)\n?$/);
		assert.equal(result.stderr, "");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("check prints the path line plus indented problems and exits 1 for a model-problem ledger", async () => {
	const dir = await mkdtemp(join(tmpdir(), "feature-ledger-check-"));
	try {
		const ledger = join(dir, "problems.yaml");
		await writeFile(ledger, "ledger:\n  features:\n    - id: alpha\n      status: todo\n");
		const result = runCheck(ledger, dir);
		assert.equal(result.status, 1);
		const lines = result.stderr.trimEnd().split("\n");
		assert.equal(lines[0], `feature-ledger check: ${ledger}`);
		assert.equal(lines[1], "  features[0] (alpha): missing short_goal");
		assert.equal(lines.length, 2);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("check keeps the cannot read line and exits 1 for an unreadable file", async () => {
	const dir = await mkdtemp(join(tmpdir(), "feature-ledger-check-"));
	try {
		const result = runCheck(join(dir, "missing.yaml"), dir);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /^feature-ledger check: cannot read .*missing\.yaml: /);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});