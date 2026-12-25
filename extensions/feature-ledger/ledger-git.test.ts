// Ledger git helpers: the porcelain parse, addable entries and the repository root.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureParent } from "./paths.ts";
import { addablePaths, isAddableEntry, isAddableStatus, parsePorcelain, resolveRepoRoot, workTreeFingerprint } from "./git.ts";
import { startWork, submitWork, verifyWork } from "./lifecycle.ts";
import { exec, setupRepo } from "./test-harness.ts";
import { FIXTURE, itemOpts, rejected, resolvedUnexpectedly } from "./test-fixtures.ts";

// Never let an inherited ledger path redirect fixture tests into a real ledger.
delete process.env.PI_LEDGER_PATH;

test("the entry filter keeps regular files, symbolic links, and directories", () => {
	const entry = (kind: string) => ({
		isFile: () => kind === "file",
		isSymbolicLink: () => kind === "symlink",
		isDirectory: () => kind === "directory",
	});
	assert.ok(isAddableEntry(entry("file")));
	assert.ok(isAddableEntry(entry("symlink")));
	assert.ok(isAddableEntry(entry("directory")));
	assert.ok(!isAddableEntry(entry("character device")));
	assert.ok(!isAddableEntry(entry("block device")));
	assert.ok(!isAddableEntry(entry("socket")));
	// A removal or a rename is recorded by git, so those entries are addable without a path on disk.
	assert.ok(isAddableStatus(" D"));
	assert.ok(isAddableStatus("D "));
	assert.ok(isAddableStatus("R "));
	assert.ok(!isAddableStatus("??"));
	assert.ok(!isAddableStatus(" M"));
	// A conflict code is addable too: git add on an unmerged path records the working-tree version,
	// which resolves the conflict.
	assert.ok(isAddableStatus("DU"));
	assert.ok(isAddableStatus("UD"));
	assert.ok(isAddableStatus("DD"));
});

// Rename bytes captured from one real run, fixed here as a static string. Captured through the test
// harness in an isolated temporary repository (git 2.53): commit `old` and `src/old.txt`, move each into
// place, then read `git status --porcelain -z -M`. Plain porcelain does not report R records without
// rename detection, so the capture asked for it with -M; without it git reports a delete and an add.
// The test must not call git to rebuild these bytes.
const CAPTURED_RENAME = "R  src/new name.txt\0old\0R  src/renamed.ts\0src/old.txt\0";

test("the pathspec is built from the addable entries only", async () => {
	const kinds: Record<string, string> = {
		".pi-dotfile": "character device",
		"src/a.ts": "file",
		"docs/link.md": "symlink",
		"artifacts": "directory",
		"src/new name.txt": "file",
		"src/renamed.ts": "file",
	};
	const fakeStat = async (path: string) => {
		const kind = kinds[path.slice("/repo/".length)];
		return {
			isFile: () => kind === "file",
			isSymbolicLink: () => kind === "symlink",
			isDirectory: () => kind === "directory",
		};
	};
	// A D entry has no path on disk, so it is kept by its status letter. A rename is two records with
	// no arrow: the destination first, then the source. The destination is the path that exists.
	// Only the stat kinds are invented here; the rename bytes are the captured ones above.
	const porcelain = ["?? .pi-dotfile", "?? src/a.ts", "?? docs/link.md", "?? artifacts", " D deleted.txt", CAPTURED_RENAME].join("\0");
	assert.deepEqual(await addablePaths(porcelain, "/repo", fakeStat), ["src/a.ts", "docs/link.md", "artifacts", "deleted.txt", "src/new name.txt", "src/renamed.ts"]);
});

test("a path with a space is kept through the -z parse", async () => {
	// With -z the records are NUL-separated and the paths are not quoted.
	const porcelain = ["?? notes with a space.md", " D old name.txt"].join("\0");
	assert.deepEqual(parsePorcelain(porcelain), [
		{ status: "??", path: "notes with a space.md" },
		{ status: " D", path: "old name.txt" },
	]);
	const fakeStat = async () => ({ isFile: () => true, isSymbolicLink: () => false, isDirectory: () => false });
	assert.deepEqual(await addablePaths(porcelain, "/repo", fakeStat), ["notes with a space.md", "old name.txt"]);
});

test("a rename is read as two records: the destination, then the source", async () => {
	// With -z the arrow is gone and the order is reversed, so the source record must not be read as a
	// record of its own. Both pairs come from the same captured run, including the trailing NUL.
	assert.deepEqual(parsePorcelain(CAPTURED_RENAME), [
		{ status: "R ", path: "src/new name.txt" },
		{ status: "R ", path: "src/renamed.ts" },
	]);
	// The short source path `old` is consumed too, so no garbage entry reaches the caller. After the
	// move neither source path exists on disk, so both destinations are kept by their status letter.
	const missingStat = async () => ({ isFile: () => false, isSymbolicLink: () => false, isDirectory: () => false });
	assert.deepEqual(await addablePaths(CAPTURED_RENAME, "/repo", missingStat), ["src/new name.txt", "src/renamed.ts"]);
	// A copy has the same shape.
	assert.deepEqual(parsePorcelain(["C  docs/new.md", "docs/old.md", "?? notes.md"].join("\0")), [
		{ status: "C ", path: "docs/new.md" },
		{ status: "??", path: "notes.md" },
	]);
});

test("a device entry is skipped and a deletion next to it is staged", async () => {
	const { dir, branch, path, cleanup } = await setupRepo(FIXTURE);
	// The sandbox view shows a project-root dotfile as a character device, which git add cannot
	// take. The stat is injected because the sandbox cannot create a device.
	const fakeStat = async (path: string) => ({
		isFile: () => path.endsWith("src/a.ts"),
		isSymbolicLink: () => false,
		isDirectory: () => false,
	});
	try {
		const started = await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		await ensureParent(join(dir, "src/a.ts"));
		await writeFile(join(dir, "src/a.ts"), "changed\n");
		// A tracked file removed in the working tree has no inode, so it is kept by its status letter.
		await rm(join(dir, "README.md"));
		const status = ["?? .pi-dotfile", " D README.md", "?? src/a.ts"].join("\0");
		const addArgs: string[][] = [];
		const recordingExec = async (command: string, args: string[], cwd: string) => {
			if (command === "git" && args[0] === "status") return { code: 0, stdout: status, stderr: "" };
			if (command === "git" && args[0] === "add") addArgs.push(args);
			return exec(command, args, cwd);
		};
		// Verify must succeed to establish a fresh pass, using the same exec that submit will use
		await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", exec: recordingExec }));
		const result = await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", commitMessage: "feat: alpha", summary: "Did the thing.", limitations: [], exec: recordingExec, logDir: dir, stat: fakeStat }));
		// Submit no longer returns rejected; check the result is not an error
		assert.ok(result.commit, "submit did not produce a commit");
		// Both surviving paths are staged with literal pathspecs, in status order.
		assert.deepEqual(addArgs[0], ["add", "-A", "--", ":(literal)README.md", ":(literal)src/a.ts"]);
		// files.out still comes from the commit diff, so the skipped device is not in it.
		assert.deepEqual(result.filesOut, ["README.md", "src/a.ts"]);
	} finally {
		await cleanup();
	}
});

test("a tree with only a device entry reports no changes", async () => {
	const { dir, branch, path, cleanup } = await setupRepo(FIXTURE);
	const fakeStat = async () => ({ isFile: () => false, isSymbolicLink: () => false, isDirectory: () => false });
	try {
		const started = await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		const noiseOnly = async (command: string, args: string[], cwd: string) => {
			if (command === "git" && args[0] === "status") return { code: 0, stdout: "?? .pi-dotfile", stderr: "" };
			return exec(command, args, cwd);
		};
		// Verify checks for implementation changes and reports none for a device-only tree
		const error = await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", exec: noiseOnly, logDir: dir, stat: fakeStat })).then(resolvedUnexpectedly, rejected);
		assert.match(error.message, /no implementation changes/);
	} finally {
		await cleanup();
	}
});

test("resolveRepoRoot reads the repository from the workspace, and gives nothing outside one", async () => {
	const { dir, cleanup } = await setupRepo(FIXTURE);
	try {
		// A workspace inside the repository resolves to the repository root.
		const workspace = join(dir, "sub-repo-1");
		await mkdir(workspace);
		await writeFile(join(workspace, ".keep"), "x");
		assert.equal(await resolveRepoRoot(workspace, exec), await realpath(dir));
		// Outside a git repository the result is empty, so the caller reports the workspace.
		const draft = await mkdtemp(join(tmpdir(), "feature-ledger-norepo-"));
		try {
			assert.equal(await resolveRepoRoot(draft, exec), "");
		} finally { await rm(draft, { recursive: true }); }
	} finally { await cleanup(); }
});

// Fingerprint tests: the function's contract is that the fingerprint changes on every working-tree
// change a submit could commit, stays stable otherwise, and excludes the ledger file. Each test uses
// a temporary git repository so the checks never touch real state.

async function withFingerprintRepo(fn: (dir: string, path: string) => Promise<void>): Promise<void> {
	const { dir, path, cleanup } = await setupRepo(FIXTURE);
	try { await fn(dir, path); } finally { await cleanup(); }
}

test("the fingerprint is stable on an unchanged tree", async () => {
	await withFingerprintRepo(async (dir, path) => {
		const first = await workTreeFingerprint(dir, path, exec);
		assert.equal(first, await workTreeFingerprint(dir, path, exec));
	});
});

test("the fingerprint changes when a tracked file's content changes", async () => {
	await withFingerprintRepo(async (dir, path) => {
		const base = await workTreeFingerprint(dir, path, exec);
		await writeFile(join(dir, "README.md"), "changed\n");
		assert.notEqual(await workTreeFingerprint(dir, path, exec), base);
	});
});

test("the fingerprint changes when a new untracked file is added", async () => {
	await withFingerprintRepo(async (dir, path) => {
		const base = await workTreeFingerprint(dir, path, exec);
		await writeFile(join(dir, "extra.txt"), "x\n");
		assert.notEqual(await workTreeFingerprint(dir, path, exec), base);
	});
});

test("the fingerprint changes when a tracked file is deleted", async () => {
	await withFingerprintRepo(async (dir, path) => {
		const base = await workTreeFingerprint(dir, path, exec);
		await rm(join(dir, "README.md"));
		assert.notEqual(await workTreeFingerprint(dir, path, exec), base);
	});
});

test("the fingerprint changes when a file is renamed", async () => {
	await withFingerprintRepo(async (dir, path) => {
		const base = await workTreeFingerprint(dir, path, exec);
		await exec("git", ["mv", "README.md", "README2.md"], dir);
		assert.notEqual(await workTreeFingerprint(dir, path, exec), base);
	});
});

test("the fingerprint changes when a change is staged", async () => {
	await withFingerprintRepo(async (dir, path) => {
		await writeFile(join(dir, "README.md"), "changed\n");
		const unstaged = await workTreeFingerprint(dir, path, exec);
		await exec("git", ["add", "README.md"], dir);
		const staged = await workTreeFingerprint(dir, path, exec);
		assert.notEqual(staged, unstaged);
	});
});

test("the fingerprint changes when HEAD changes", async () => {
	await withFingerprintRepo(async (dir, path) => {
		const base = await workTreeFingerprint(dir, path, exec);
		await writeFile(join(dir, "README.md"), "committed\n");
		await exec("git", ["add", "-A"], dir);
		await exec("git", ["commit", "-q", "-m", "new commit"], dir);
		assert.notEqual(await workTreeFingerprint(dir, path, exec), base);
	});
});

test("the fingerprint does not change when only the ledger file changes", async () => {
	// Custom repository: the ledger is not gitignored, so it appears in porcelain status and the
	// exclusion logic is actually exercised. The fixture repository ignores plan/, which would hide
	// the ledger from status and pass this test without testing the exclusion at all.
	const dir = await mkdtemp(join(tmpdir(), "feature-ledger-fp-"));
	try {
		await exec("git", ["init", "-q"], dir);
		await exec("git", ["config", "user.email", "ledger-test@localhost"], dir);
		await exec("git", ["config", "user.name", "Ledger Test"], dir);
		await writeFile(join(dir, "README.md"), "seed\n");
		const ledgerPath = join(dir, "ledger.yaml");
		await writeFile(ledgerPath, "features: []\n");
		await exec("git", ["add", "-A"], dir);
		await exec("git", ["commit", "-q", "-m", "seed"], dir);
		const base = await workTreeFingerprint(dir, ledgerPath, exec);
		await writeFile(ledgerPath, "features:\n  - id: x\n");
		// The ledger is tracked, so a change to it shows up in porcelain status.
		const status = await exec("git", ["status", "--porcelain", "-z", "--untracked-files=all", "--no-renames"], dir);
		assert.ok(status.stdout.includes("ledger.yaml"));
		assert.equal(await workTreeFingerprint(dir, ledgerPath, exec), base);
	} finally { await rm(dir, { recursive: true }); }
});
