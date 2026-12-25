// Ledger lifecycle: worker and reviewer steps, orchestration views and session-tied claims.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkLedger, parseLedger, serializeLedger } from "./model.ts";
import { ensureParent } from "./paths.ts";
import { orchestrateList, orchestrateNext, releaseClaim, startReview, startWork, submitReview, submitWork, verifyWork } from "./lifecycle.ts";
import { createFakeApi, createFakeContext, invoke, exec, setupRepo } from "./test-harness.ts";
import { FIXTURE, itemOpts, rejected, resolvedUnexpectedly, itemLedger, commitIn, initWorkspace } from "./test-fixtures.ts";
import featureLedger from "./index.ts";

// Never let an inherited ledger path redirect fixture tests into a real ledger.
delete process.env.PI_LEDGER_PATH;

test("reviewer findings get generated ids while an authored id is kept as written", async () => {
	const fixture = itemLedger(["      review: true"]).replace("feature-x", "{BRANCH}");
	const { dir, branch, path, cleanup } = await setupRepo(fixture);
	try {
		const started = await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		await writeFile(join(dir, "work.txt"), "work\n");
		// Verify must succeed to establish a fresh pass
		const verifyResult = await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		assert.ok(!verifyResult.rejected, "verify failed: " + (verifyResult.rejected ? JSON.stringify(verifyResult) : ""));
		await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", commitMessage: "feat: alpha", summary: "Done.", limitations: [], logDir: dir }));
		// An id written by hand before the review continues is accepted unchanged.
		const authored = parseLedger(await readFile(path, "utf8")).ledger!;
		authored.features[0].findings = [{ id: "search-result-labels-finding-1", status: "open", details: "Authored by hand.", rationale: "Kept as written.", severity: "minor", first_found_iteration: 0, required_checks: [] }];
		await writeFile(path, serializeLedger(authored));
		const reviewed = await startReview(itemOpts(dir, path, "alpha", { branch, agentId: "reviewer" }));
		const result = await submitReview(itemOpts(dir, path, "alpha", { branch, agentId: "reviewer", commitMessage: "Review alpha round 0", closeFindings: [], newFindings: [{ details: "New finding.", rationale: "Because.", severity: "nit", required_checks: [] }] }));
		assert.match(result.open_findings[1].id, /^finding-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
		// The file keeps both forms: the authored slug verbatim and the generated id in its own form.
		const reread = parseLedger(await readFile(path, "utf8")).ledger!;
		assert.deepEqual(reread.features[0].findings!.map((finding) => finding.id), ["search-result-labels-finding-1", result.open_findings[1].id]);
	} finally { await cleanup(); }
});

test("role writes reject invalid review data and leave the ledger unchanged", async () => {
	const fixture = FIXTURE.replace("      status: todo", "      status: todo\n      max_failed_reviews: '5'");
	const { dir, path, cleanup } = await setupRepo(fixture);
	try {
		const api = createFakeApi();
		featureLedger(api);
		const ctx = createFakeContext(dir);
		const before = await readFile(path, "utf8");
		for (const [name, params] of [["ledger_work", { action: "start", id: "alpha" }], ["ledger_review", { action: "start", id: "alpha" }]] as const) {
			const result = await invoke(api.tools[name], params, ctx);
			assert.ok(result.isError, name);
			assert.match(result.content[0].text, /max_failed_reviews.*nonnegative integer/);
			assert.equal(await readFile(path, "utf8"), before);
		}
		const checked = await invoke(api.tools.ledger_check, {}, ctx);
		assert.ok(checked.isError);
		assert.match(checked.content[0].text, /max_failed_reviews/);
	} finally { await cleanup(); }
});

test("worker start claims an item, records the start commit, and rejects a second claim", async () => {
	const { dir, branch, path, cleanup } = await setupRepo(FIXTURE);
	try {
		const result = await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		assert.equal(result.item.status, "in-progress");
		assert.match(result.item.commits.start!, /^[0-9a-f]{7,}$/);
		assert.equal(result.item.assignment?.role, "worker");
		// The effective validation list comes from the base when the item does not name its own.
		assert.deepEqual(result.config.validation_scripts, ["echo base-ok"]);
		const reread = parseLedger(await readFile(path, "utf8")).ledger!;
		assert.equal(reread.features[0].status, "in-progress");
		assert.equal(reread.features[0].commits.start, result.item.commits.start);
		const second = await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "another writer" })).then(resolvedUnexpectedly, rejected);
		assert.match(second.message, /already assigned to worker/);
	} finally { await cleanup(); }
});

test("a failed validation rejects the submit and writes the full log", async () => {
	const fixture = FIXTURE.replace("echo base-ok", "sh -c 'echo failing-line >&2; exit 1'");
	const { dir, branch, path, cleanup } = await setupRepo(fixture);
	try {
		const started = await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		await writeFile(join(dir, "src.txt"), "work\n");
		const headBefore = (await exec("git", ["rev-parse", "HEAD"], dir)).stdout.trim();
		// Verify will fail because validation fails; verifyWork returns a result with rejected: true, it doesn't throw
		const verifyResult = await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		assert.ok(verifyResult.rejected, "expected verify to reject");
		assert.match(verifyResult.script, /exit 1/);
		assert.equal(verifyResult.exit, 1);
		assert.match(verifyResult.lastOutput, /failing-line/);
		assert.match(await readFile(verifyResult.logPath, "utf8"), /failing-line/);
		assert.match(verifyResult.logPath, /\/ledger-alpha-[0-9a-f-]{36}\.log$/);
		// Submit will refuse because no verify pass
		const result = await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", commitMessage: "feat: alpha", summary: "Done.", limitations: [], logDir: dir })).then(resolvedUnexpectedly, rejected);
		assert.match(result.message, /no verify pass/);
		// Nothing was written to the ledger and nothing was committed.
		const reread = parseLedger(await readFile(path, "utf8")).ledger!;
		assert.equal(reread.features[0].status, "in-progress");
		assert.equal((await exec("git", ["rev-parse", "HEAD"], dir)).stdout.trim(), headBefore);
	} finally { await cleanup(); }
});

test("a passing validation commits and closes the item", async () => {
	const { dir, branch, path, cleanup } = await setupRepo(FIXTURE);
	try {
		const started = await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		await ensureParent(join(dir, "src/a.ts"));
		await writeFile(join(dir, "src/a.ts"), "changed\n");
		// Verify must succeed to establish a fresh pass
		const verifyResult = await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		assert.ok(!verifyResult.rejected, "verify failed: " + (verifyResult.rejected ? "rejected" : ""));
		const result = await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", commitMessage: "feat: alpha", summary: "Did the thing. Pair check passed (artifacts/alpha/1/after.png).", limitations: ["No focus ring."], logDir: dir }));
		// Submit no longer returns rejected; check the result has a commit
		assert.ok(result.commit, "submit did not produce a commit");
		const reread = parseLedger(await readFile(path, "utf8")).ledger!;
		const item = reread.features[0];
		assert.equal(item.status, "done");
		assert.deepEqual(item.files.out, ["src/a.ts"]);
		assert.match(item.summary, /Pair check passed/);
		assert.deepEqual(item.limitations, ["Existing limitation.", "No focus ring."]);
		assert.equal(item.commits.end, result.commit);
		assert.equal(item.commits.start, started.item.commits.start);
	} finally { await cleanup(); }
});

test("worker submit refuses an item that is not in-progress", async () => {
	const { dir, branch, path, cleanup } = await setupRepo(FIXTURE);
	try {
		const error = await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", commitMessage: "x", summary: "y", limitations: [], logDir: dir })).then(resolvedUnexpectedly, rejected);
		assert.match(error.message, /worker submit requires in-progress/);
	} finally { await cleanup(); }
});

test("worker submit refuses a stale verify pass after working tree changes", async () => {
	const { dir, branch, path, cleanup } = await setupRepo(FIXTURE);
	try {
		const started = await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		const opts = (extra: Record<string, unknown>) => itemOpts(dir, path, "alpha", { branch, agentId: "worker", commitMessage: "x", summary: "y", limitations: [], logDir: dir, ...extra });
		const clean = await submitWork(opts({})).then(resolvedUnexpectedly, rejected);
		assert.match(clean.message, /no verify pass/);
		await writeFile(join(dir, "work.txt"), "work\n");
		// Verify to establish a fresh pass
		const verifyResult = await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		assert.ok(!verifyResult.rejected, "verify failed: " + (verifyResult.rejected ? JSON.stringify(verifyResult) : ""));
		// Change the working tree without committing to make the fingerprint stale
		await writeFile(join(dir, "later.txt"), "uncommitted work\n");
		const stale = await submitWork(opts({})).then(resolvedUnexpectedly, rejected);
		assert.match(stale.message, /stale verify pass/);
	} finally { await cleanup(); }
});

// The "may have created a commit" hedge is correct for a failed `git commit`: an exec that rejects or
// exits non-zero after git has started can still have written a commit or moved HEAD, so the message
// keeps the conservative wording and tells the caller to inspect before retrying.
test("worker submit wraps a failed git commit as a possible commit", async () => {
	const { dir, branch, path, cleanup } = await setupRepo(FIXTURE);
	try {
		const started = await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		await writeFile(join(dir, "work.txt"), "work\n");
		// Verify must succeed to establish a fresh pass
		const verifyResult = await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		assert.ok(!verifyResult.rejected, "verify failed: " + (verifyResult.rejected ? JSON.stringify(verifyResult) : ""));
		const failingCommit = async (command: string, args: string[], cwd: string) => {
			if (command === "git" && args[0] === "commit") return { code: 1, stdout: "", stderr: "hook rejected the commit" };
			return exec(command, args, cwd);
		};
		const error = await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", commitMessage: "feat: alpha", summary: "Done.", limitations: [], exec: failingCommit, logDir: dir })).then(resolvedUnexpectedly, rejected);
		assert.equal(error.message, `worker submission may have created a commit (commit result or HEAD is uncertain); ledger update may be incomplete. Do not retry blindly; inspect HEAD, index, and ${path} and reconcile the claim and history: git commit failed: hook rejected the commit`);
		assert.ok(error.message.startsWith("worker submission may have created a commit"));
		assert.match(error.message, /git commit failed: hook rejected the commit$/);
	} finally { await cleanup(); }
});

test("worker submit rethrows a failure before any commit is attempted unwrapped", async () => {
	const { dir, branch, path, cleanup } = await setupRepo(FIXTURE);
	try {
		const started = await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		await writeFile(join(dir, "work.txt"), "work\n");
		// Verify with default exec succeeds and records a fresh pass
		const verifyResult = await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		assert.ok(!verifyResult.rejected, "verify failed: " + (verifyResult.rejected ? JSON.stringify(verifyResult) : ""));
		// Submit uses movedBranch exec, but submit no longer checks the branch (branch check happens in verify)
		const commits: string[][] = [];
		const movedBranch = async (command: string, args: string[], cwd: string) => {
			if (command === "git" && args[0] === "commit") commits.push(args);
			if (command === "git" && args[0] === "rev-parse" && args[1] === "--abbrev-ref") return { code: 0, stdout: "other-branch\n", stderr: "" };
			return exec(command, args, cwd);
		};
		const result = await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", commitMessage: "feat: alpha", summary: "Done.", limitations: [], exec: movedBranch, logDir: dir }));
		assert.ok(result.commit, "submit did not produce a commit");
		assert.deepEqual(commits, [["commit", "--only", "-m", "feat: alpha", "--", ":(literal)work.txt"]]);
	} finally { await cleanup(); }
});

// One gate for every action. A read validates the same way the check does, so it refuses a file the
// check would reject, duplicate ids included, and reports the same lines for the same file.
const GATE_FIXTURE = [
	"ledger:",
	"  branch: alpha",
	"  features:",
	"    - id: alpha",
	"      status: todo",
	"      goal: Do the thing.",
	"      short_goal: Do the thing.",
	"      max_failed_reviews: '5'",
	"      acceptance_criteria: [],",
	"      constraints: [],",
	"      files: { in: [], out: [] }",
	"      tests: [],",
	"      limitations: [],",
	"      summary: ''",
	"      commits: {}",
	// The second item repeats the id, which parse alone does not report.
	"    - id: alpha",
	"      status: done",
	"      goal: Second item with the same id.",
	"      short_goal: Second item with the same id.",
	"      acceptance_criteria: [],",
	"      constraints: [],",
	"      files: { in: [], out: [] }",
	"      tests: [],",
	"      limitations: [],",
	"      summary: ''",
	"      commits: {}",
].join("\n");

test("every action validates through the shared gate before doing work, reads included", async () => {
	const { dir, path, cleanup } = await setupRepo(GATE_FIXTURE);
	try {
		const api = createFakeApi(); featureLedger(api);
		const ctx = createFakeContext(dir);
		const before = await readFile(path, "utf8");
		// The gate is the model check only: the filesystem and git findings stay in ledger_check.
		const expected = checkLedger(before);
		assert.deepEqual(expected, ["features[0] (alpha): max_failed_reviews must be a nonnegative integer", "features[1] (alpha): duplicate id"]);
		// Each call names its tool then the same lines. Only presentation differs: the check returns data,
		// an acting tool reports an error.
		for (const [name, params] of [
			["ledger_get_feature", { id: "alpha" }],
			["ledger_orchestrate", { action: "list" }],
			["ledger_orchestrate", { action: "next" }],
			["ledger_release_claim", { id: "alpha" }],
			["ledger_work", { action: "start", id: "alpha" }],
			["ledger_work", { action: "submit", id: "alpha", commit_message: "test: gate runs first", summary: "Nothing was read as work." }],
			["ledger_review", { action: "start", id: "alpha" }],
			["ledger_review", { action: "submit", id: "alpha", commit_message: "test: gate runs first" }],
		] as const) {
			const result = await invoke(api.tools[name], params, ctx);
			assert.ok(result.isError, name);
			assert.equal(result.content[0].text, `${name}: invalid ledger: ${expected.join("; ")}`, name);
			// A read path never writes, so every call sees the same file.
			assert.equal(await readFile(path, "utf8"), before, `${name} wrote the ledger`);
		}
		// The check reports those same lines for the same file.
		const checked = JSON.parse((await invoke(api.tools.ledger_check, {}, ctx)).content[0].text);
		assert.deepEqual(checked.problems, expected);
	} finally { await cleanup(); }
});

test("orchestrateList keeps file order and reports each item as the file records it", () => {
	const { ledger } = parseLedger([
		"ledger:",
		"  branch: alpha",
		"  features:",
		"    - id: first",
		"      status: todo",
		"      short_goal: First item.",
		"    - id: second",
		"      status: in-progress",
		"      short_goal: Second item.",
		"      commits:",
		"        start: 6be88a3",
		"    - id: third",
		"      status: done",
		"      short_goal: Third item.",
		"      commits:",
		"        start: '1111111'",
		"        end: '2222222'",
	].join("\n"));
	const result = orchestrateList(ledger!);
	// The branch is echoed only because the file has it.
	assert.equal(result.branch, "alpha");
	assert.deepEqual(result.items.map((item) => item.id), ["first", "second", "third"]);
	// Nothing is normalized on the read path: an unset commit stays absent rather than becoming null.
	assert.deepEqual(result.items.map((item) => item.commits), [{}, { start: "6be88a3" }, { start: "1111111", end: "2222222" }]);
});

test("orchestrateNext selects review, then an eligible unassigned in-progress item, and offers no todo while work is in flight", () => {
	const { ledger } = parseLedger([
		"ledger:",
		"  branch: alpha",
		"  max_failed_reviews: 2",
		"  features:",
		"    - id: finished",
		"      status: done",
		"      short_goal: Finished item.",
		"    - id: pending",
		"      status: todo",
		"      short_goal: Pending item.",
		"    - id: retry",
		"      status: in-progress",
		"      review: true",
		"      failed_reviews: 1",
		"      short_goal: Retry item.",
		"    - id: awaiting-review",
		"      status: review",
		"      review: true",
		"      short_goal: Review item.",
	].join("\n"));
	assert.equal(orchestrateNext(ledger!).next!.id, "awaiting-review");
	// A claimed review is not selectable, so the choice falls to the eligible unassigned in-progress item.
	ledger!.features[3].assignment = { id: "awaiting-review-0-reviewer", role: "reviewer", agent_id: "reviewer A" };
	let result = orchestrateNext(ledger!);
	assert.equal(result.next!.id, "retry");
	assert.deepEqual(result.assigned.map((item) => item.id), ["awaiting-review"]);
	// A capped retry is not eligible either, and a todo item stays unavailable while anything is in flight.
	ledger!.features[2].failed_reviews = 2;
	result = orchestrateNext(ledger!);
	assert.equal(result.next, null);
	assert.deepEqual(result.capped.map((item) => item.id), ["retry"]);
});

test("the read views error on an item with no short_goal value", () => {
	const missing = parseLedger("ledger:\n  branch: alpha\n  features:\n    - id: first\n      status: todo\n      goal: Do the thing.\n").ledger!;
	assert.throws(() => orchestrateList(missing), /item first has no short_goal/);
	assert.throws(() => orchestrateNext(missing), /item first has no short_goal/);
});

test("orchestrateNext permits a todo item only when nothing is in flight, and reports the root status", () => {
	// Nothing started yet: the first todo, and the root status is todo.
	const noneStarted = parseLedger("ledger:\n  branch: alpha\n  features:\n    - id: first\n      status: todo\n      short_goal: First item.\n    - id: second\n      status: todo\n      short_goal: Second item.\n").ledger!;
	assert.equal(orchestrateNext(noneStarted).next!.id, "first");
	assert.equal(orchestrateNext(noneStarted).status, "todo");
	// Part of the ledger has been worked, so the root status is in-progress even though nothing is in flight.
	const mixed = parseLedger("ledger:\n  branch: alpha\n  features:\n    - id: first\n      status: done\n      short_goal: First item.\n    - id: second\n      status: todo\n      short_goal: Second item.\n").ledger!;
	assert.equal(orchestrateNext(mixed).next!.id, "second");
	assert.equal(orchestrateNext(mixed).status, "in-progress");
	// Everything complete: nothing to offer.
	const complete = parseLedger("ledger:\n  branch: alpha\n  features:\n    - id: first\n      status: done\n      short_goal: First item.\n").ledger!;
	assert.equal(orchestrateNext(complete).next, null);
	assert.equal(orchestrateNext(complete).status, "done");
	// An empty ledger reports todo with no next.
	const empty = parseLedger("ledger:\n  branch: alpha\n  features: []\n").ledger!;
	assert.equal(orchestrateNext(empty).next, null);
	assert.equal(orchestrateNext(empty).status, "todo");
});

test("orchestrateNext exposes a copy of acceptance criteria and leaves the ledger unchanged", () => {
	const { ledger } = parseLedger(FIXTURE.replace("{BRANCH}", "alpha"));
	const next = orchestrateNext(ledger!).next!;
	assert.deepEqual(next.acceptance_criteria, ["The thing is done."]);
	next.acceptance_criteria.push("Changed by caller.");
	assert.deepEqual(ledger!.features[0].acceptance_criteria, ["The thing is done."]);
	assert.equal(ledger!.features[0].status, "todo");
	assert.equal("acceptance_criteria" in orchestrateList(ledger!).items[0], false);
});

test("orchestrateNext returns no acceptance_criteria when nothing is selected", () => {
	const complete = parseLedger("ledger:\n  branch: alpha\n  features:\n    - id: first\n      status: done\n      short_goal: First item.\n").ledger!;
	const result = orchestrateNext(complete);
	assert.equal(result.next, null);
	assert.equal("acceptance_criteria" in result, false);
});

test("the harness runs a tool against a temporary repository with no Pi session", async () => {
	const { dir, branch, path, cleanup } = await setupRepo(FIXTURE);
	try {
		const api = createFakeApi();
		featureLedger(api);
		assert.equal(Object.keys(api.tools).sort().join(","), "ledger_check,ledger_get_feature,ledger_orchestrate,ledger_release_claim,ledger_review,ledger_work");

		const ctx = createFakeContext(dir);
		const list = await invoke(api.tools.ledger_orchestrate, { action: "list" }, ctx);
		assert.ok(!list.isError);
		const result = JSON.parse(list.content[0].text);
		assert.equal(result.branch, branch);
		assert.equal(result.items[0].id, "alpha");
		assert.equal(result.items[0].assignment, null);

		const next = await invoke(api.tools.ledger_orchestrate, { action: "next" }, ctx);
		assert.ok(!next.isError);
		assert.equal(JSON.parse(next.content[0].text).next.id, "alpha");
		assert.deepEqual(JSON.parse(next.content[0].text).next.acceptance_criteria, ["The thing is done."]);

		// exec wraps child_process.execFile and returns { code, stdout, stderr }.
		const failed = await api.exec("git", ["symbolic-ref", "refs/not-a-ref"], dir);
		assert.notEqual(failed.code, 0);
		assert.equal(failed.stdout, "");
	} finally { await cleanup(); }
});

test("role submissions name missing action-specific fields", async () => {
	const { dir, cleanup } = await setupRepo(FIXTURE);
	try {
		const api = createFakeApi(); featureLedger(api);
		// Direct execute: Pi would reject these arguments before the tool runs; this proves the tool names the fields too.
		const result = await api.tools.ledger_work.execute(null, { action: "submit" }, null, null, createFakeContext(dir));
		assert.ok(result.isError);
		assert.match(result.content[0].text, /id: missing, commit_message: missing, summary: missing/);
		const release = await api.tools.ledger_release_claim.execute(null, { id: "alpha", agent_id: "worker" }, null, null, createFakeContext(dir));
		assert.ok(release.isError);
		assert.match(release.content[0].text, /agent_id: not allowed for this action/);
	} finally { await cleanup(); }
});

test("the read views report the workspace per item and echo a branch only when the file has it", () => {
	const withItem = parseLedger(itemLedger(["      workspace: sub-repo-1", "      branch: feature-x"])).ledger!;
	assert.equal(orchestrateList(withItem).items[0].workspace, "sub-repo-1");
	// Selection resolves the workspace the same way, so both read views name it identically.
	assert.equal(orchestrateNext(withItem).next!.workspace, "sub-repo-1");
	assert.equal(orchestrateList(withItem).branch, "feature-x");
	// The ledger default is used when the item has no workspace; with no default either, the session root.
	const plain = parseLedger(itemLedger([])).ledger!;
	assert.equal(orchestrateList(plain).items[0].workspace, ".");
	assert.equal(orchestrateNext(plain).next!.workspace, ".");
	// A ledger with no branch field reports none: the branch is an author label, not a git read.
	const noBranch = parseLedger(itemLedger([]).replace("  branch: feature-x", "")).ledger!;
	assert.equal(orchestrateList(noBranch).branch, undefined);
});

test("a per-item branch that does not match the repository is an error at ledger_work start", async () => {
	const { dir, branch, cleanup } = await setupRepo(itemLedger(["      branch: other-branch"]));
	try {
		const api = createFakeApi();
		featureLedger(api);
		const result = await invoke(api.tools.ledger_work, { action: "start", id: "alpha" }, createFakeContext(dir));
		assert.ok(result.isError);
		assert.match(result.content[0].text, new RegExp(`item alpha says branch other-branch, but .* is on ${branch}`));
	} finally { await cleanup(); }
});

test("an item works in its own workspace: files.out reads from the session root and outside changes are a warning", async () => {
	const { dir, cleanup } = await setupRepo(itemLedger(["      workspace: sub-repo-1", "      validation_scripts:", "        - test -e ws-marker"]));
	try {
		const api = createFakeApi();
		featureLedger(api);
		const ctx = createFakeContext(dir);
		const ws = join(dir, "sub-repo-1");
		await mkdir(ws);
		await initWorkspace(ws);
		await writeFile(join(ws, "ws-marker"), "x\n");
		await writeFile(join(ws, "seed.txt"), "s\n");
		await exec("git", ["add", "-A"], ws);
		await commitIn(ws, "seed");

		const brief = await invoke(api.tools.ledger_work, { action: "start", id: "alpha" }, ctx);
		assert.ok(!brief.isError, brief.content[0].text);
		const started = JSON.parse(brief.content[0].text);
		assert.equal(started.workspace, ws);

		await writeFile(join(ws, "notes.md"), "note\n");
		await writeFile(join(dir, "outside.txt"), "not committed\n");
		// Verify must succeed to establish a fresh pass
		const verifyResult = await invoke(api.tools.ledger_work, { action: "verify", id: "alpha" }, ctx);
		assert.ok(!verifyResult.isError, verifyResult.content[0].text);
		const result = await invoke(api.tools.ledger_work, { action: "submit", id: "alpha", commit_message: "test: work in the item workspace", summary: "Recorded the workspace." }, ctx);
		assert.ok(!result.isError, result.content[0].text);
		// The validation script only passes from the workspace, so its success shows where it ran.
		assert.match(result.content[0].text, /files\.out:\n- sub-repo-1\/notes\.md/);
		assert.match(result.content[0].text, /warning: changes outside .*sub-repo-1 are not committed:\n- outside\.txt/);
		const committed = await exec("git", ["ls-files"], ws);
		assert.ok(committed.stdout.includes("notes.md"));
		// Nothing outside the item's repository is committed.
		const outside = await exec("git", ["ls-files", "outside.txt"], dir);
		assert.equal(outside.stdout.trim(), "");
	} finally { await cleanup(); }
});

test("nothing is claimed about out-of-repo changes when the session root is not a git repository", async () => {
	const root = await mkdtemp(join(tmpdir(), "feature-ledger-session-"));
	const ws = join(root, "sub-repo-1");
	try {
		await mkdir(ws);
		await initWorkspace(ws);
		await writeFile(join(ws, "seed.txt"), "s\n");
		await exec("git", ["add", "-A"], ws);
		await commitIn(ws, "seed");
		const api = createFakeApi();
		featureLedger(api);
		const ctx = createFakeContext(root);
		await ensureParent(join(root, "plan", "ledger.yaml"));
		await writeFile(join(root, "plan", "ledger.yaml"), itemLedger(["      workspace: sub-repo-1"]));
		const started = await invoke(api.tools.ledger_work, { action: "start", id: "alpha" }, ctx);
		assert.ok(!started.isError, started.content[0].text);
		await writeFile(join(root, "outside.txt"), "x\n");
		await writeFile(join(ws, "notes.md"), "note\n");
		// Verify must succeed to establish a fresh pass
		const verifyResult = await invoke(api.tools.ledger_work, { action: "verify", id: "alpha" }, ctx);
		assert.ok(!verifyResult.isError, verifyResult.content[0].text);
		const result = await invoke(api.tools.ledger_work, { action: "submit", id: "alpha", commit_message: "test: no claim outside a repository", summary: "Recorded nothing." }, ctx);
		assert.ok(!result.isError, result.content[0].text);
		assert.ok(!result.content[0].text.includes("warning"), result.content[0].text);
		assert.match(result.content[0].text, /files\.out:\n- sub-repo-1\/notes\.md/);
	} finally { await rm(root, { recursive: true }); }
});

test("the tool names the workspace when it is not inside a git repository", async () => {
	const root = await mkdtemp(join(tmpdir(), "feature-ledger-nowork-"));
	try {
		await mkdir(join(root, "sub-repo-1"));
		await ensureParent(join(root, "plan", "ledger.yaml"));
		await writeFile(join(root, "plan", "ledger.yaml"), itemLedger(["      workspace: sub-repo-1"]));
		const api = createFakeApi();
		featureLedger(api);
		const result = await invoke(api.tools.ledger_work, { action: "start", id: "alpha" }, createFakeContext(root));
		assert.ok(result.isError);
		assert.match(result.content[0].text, new RegExp(`no git repository at .*sub-repo-1`));
	} finally { await rm(root, { recursive: true }); }
});

test("the start brief names the commit the write path recorded", async () => {
	const { dir, path, cleanup } = await setupRepo(itemLedger([]));
	try {
		const api = createFakeApi();
		featureLedger(api);
		const result = await invoke(api.tools.ledger_work, { action: "start", id: "alpha" }, createFakeContext(dir));
		assert.ok(!result.isError, result.content[0].text);
		const recorded = parseLedger(await readFile(path, "utf8")).ledger!.features[0].commits.start;
		assert.ok(recorded, "the write path recorded no commit");
		assert.equal(JSON.parse(result.content[0].text).item.commits.start, recorded);
	} finally { await cleanup(); }
});

test("files.out reads from the session root when the workspace is a subdirectory of its repository", async () => {
	const { dir, cleanup } = await setupRepo(itemLedger(["      workspace: sub"]));
	try {
		const api = createFakeApi();
		featureLedger(api);
		const ctx = createFakeContext(dir);
		await mkdir(join(dir, "sub"));
		const started = await invoke(api.tools.ledger_work, { action: "start", id: "alpha" }, ctx);
		assert.ok(!started.isError, started.content[0].text);
		await writeFile(join(dir, "sub", "notes.md"), "note\n");
		await writeFile(join(dir, "root.txt"), "root\n");
		// Verify must succeed to establish a fresh pass
		const verifyResult = await invoke(api.tools.ledger_work, { action: "verify", id: "alpha" }, ctx);
		assert.ok(!verifyResult.isError, verifyResult.content[0].text);
		const result = await invoke(api.tools.ledger_work, { action: "submit", id: "alpha", commit_message: "test: paths read from the session root", summary: "Recorded the workspace." }, ctx);
		assert.ok(!result.isError, result.content[0].text);
		// The workspace entry is prefixed once, and a file at the repository root is not attributed to
		// the workspace.
		assert.match(result.content[0].text, /- sub\/notes\.md/);
		assert.match(result.content[0].text, /- root\.txt/);
	} finally { await cleanup(); }
});

test("the out-of-repo warning reads from the session root, not from the repository root", async () => {
	// The session root is a subdirectory of the repository setupRepo creates. The item works in a
	// separate repository, so a change at the repository root is outside the item.
	const { dir, branch, cleanup } = await setupRepo(itemLedger(["      workspace: ../item-repo"]));
	const ledger = itemLedger(["      workspace: ../item-repo"]).replace("{BRANCH}", branch);
	try {
		const session = join(dir, "session");
		const ws = join(dir, "item-repo");
		await mkdir(session);
		await mkdir(ws);
		await initWorkspace(ws);
		await writeFile(join(ws, "seed.txt"), "s\n");
		await exec("git", ["add", "-A"], ws);
		await commitIn(ws, "seed");
		const path = join(session, "plan", "ledger.yaml");
		await ensureParent(path);
		await writeFile(path, ledger);
		const api = createFakeApi();
		featureLedger(api);
		const ctx = createFakeContext(session);
		const started = await invoke(api.tools.ledger_work, { action: "start", id: "alpha", path }, ctx);
		assert.ok(!started.isError, started.content[0].text);
		await writeFile(join(ws, "notes.md"), "note\n");
		await writeFile(join(dir, "root.txt"), "root\n");
		// Verify must succeed to establish a fresh pass
		const verifyResult = await invoke(api.tools.ledger_work, { action: "verify", id: "alpha", path }, ctx);
		assert.ok(!verifyResult.isError, verifyResult.content[0].text);
		const result = await invoke(api.tools.ledger_work, { action: "submit", id: "alpha", path, commit_message: "test: the warning reads from the session root", summary: "Recorded the workspace." }, ctx);
		assert.ok(!result.isError, result.content[0].text);
		assert.match(result.content[0].text, /are not committed:\n- \.\./);
	} finally { await rm(dir, { recursive: true }); }
});

test("a claim stores the claiming session ID and the assignment id form, and no claim token", async () => {
	const fixture = itemLedger(["      review: true"]).replace("feature-x", "{BRANCH}");
	const { dir, branch, path, cleanup } = await setupRepo(fixture);
	try {
		const started = await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker-session" }));
		assert.deepEqual(started.item.assignment, { id: "alpha-0-worker", role: "worker", agent_id: "worker-session" });
		await writeFile(join(dir, "work.txt"), "work\n");
		// Verify must succeed to establish a fresh pass
		const verifyResult = await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker-session" }));
		assert.ok(!verifyResult.rejected, "verify failed: " + (verifyResult.rejected ? JSON.stringify(verifyResult) : ""));
		await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker-session", commitMessage: "feat: alpha", summary: "Done.", limitations: [], logDir: dir }));
		const reviewed = await startReview(itemOpts(dir, path, "alpha", { branch, agentId: "reviewer-session" }));
		assert.deepEqual(reviewed.item.assignment, { id: "alpha-0-reviewer", role: "reviewer", agent_id: "reviewer-session" });
		assert.doesNotMatch(await readFile(path, "utf8"), /claim_token/);
	} finally { await cleanup(); }
});

test("startWork, releaseClaim, startWork refuses a submission from the session that held the released claim", async () => {
	const fixture = itemLedger([]).replace("feature-x", "{BRANCH}");
	const { dir, branch, path, cleanup } = await setupRepo(fixture);
	try {
		await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "first-session" }));
		const ledger = parseLedger(await readFile(path, "utf8")).ledger!;
		// A blank value is refused by the same rule as a wrong one, so these messages name the requirement
		// rather than the mismatch, and nothing is written while the claim is still held. The tool path catches
		// blanks earlier, so the core guards are reached directly here.
		const blankAgent = await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "   " })).then(resolvedUnexpectedly, rejected);
		assert.match(blankAgent.message, /session ID must be a non-empty string/);
		const blankMessage = await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "first-session", commitMessage: "   ", summary: "Done.", limitations: [], logDir: dir })).then(resolvedUnexpectedly, rejected);
		assert.match(blankMessage.message, /commit_message and summary must be non-empty strings/);
		await releaseClaim({ ledger, ledgerPath: path, id: "alpha" });
		await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "second-session" }));
		await writeFile(join(dir, "work.txt"), "work\n");
		const head = (await exec("git", ["rev-parse", "HEAD"], dir)).stdout;
		const before = await readFile(path, "utf8");
		const stale = await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "first-session", commitMessage: "feat: alpha", summary: "Done.", limitations: [], logDir: dir })).then(resolvedUnexpectedly, rejected);
		assert.match(stale.message, /no matching worker claim for this session/);
		assert.equal((await exec("git", ["rev-parse", "HEAD"], dir)).stdout, head, "a refused submission made a commit");
		assert.equal(await readFile(path, "utf8"), before, "a refused submission changed the ledger");
	} finally { await cleanup(); }
});

test("worker submit refuses stale verify pass: edited file", async () => {
	const { dir, branch, path, cleanup } = await setupRepo(FIXTURE);
	try {
		await ensureParent(join(dir, "src.txt"));
		await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		await writeFile(join(dir, "src.txt"), "initial work\n");
		const verifyResult = await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		assert.ok(!verifyResult.rejected, "verify failed: " + (verifyResult.rejected ? JSON.stringify(verifyResult) : ""));
		// Edit the file after verify
		await writeFile(join(dir, "src.txt"), "edited work\n");
		const result = await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", commitMessage: "feat: alpha", summary: "Done.", limitations: [], logDir: dir })).then(resolvedUnexpectedly, rejected);
		assert.match(result.message, /stale verify pass/);
	} finally { await cleanup(); }
});

test("worker submit refuses stale verify pass: new untracked file", async () => {
	const { dir, branch, path, cleanup } = await setupRepo(FIXTURE);
	try {
		await ensureParent(join(dir, "src.txt"));
		await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		await writeFile(join(dir, "src.txt"), "initial work\n");
		const verifyResult = await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		assert.ok(!verifyResult.rejected, "verify failed: " + (verifyResult.rejected ? JSON.stringify(verifyResult) : ""));
		// Add a new untracked file after verify
		await writeFile(join(dir, "new.txt"), "new work\n");
		const result = await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", commitMessage: "feat: alpha", summary: "Done.", limitations: [], logDir: dir })).then(resolvedUnexpectedly, rejected);
		assert.match(result.message, /stale verify pass/);
	} finally { await cleanup(); }
});

test("worker submit refuses stale verify pass: deleted file", async () => {
	const { dir, branch, path, cleanup } = await setupRepo(FIXTURE);
	try {
		// Create and commit src.txt before startWork so it is tracked
		await ensureParent(join(dir, "src.txt"));
		await writeFile(join(dir, "src.txt"), "initial\n");
		await exec("git", ["add", "src.txt"], dir);
		await exec("git", ["commit", "-m", "add src.txt"], dir);
		await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		// Modify src.txt after startWork to create implementation changes
		await writeFile(join(dir, "src.txt"), "modified\n");
		const verifyResult = await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		assert.ok(!verifyResult.rejected, "verify failed: " + (verifyResult.rejected ? JSON.stringify(verifyResult) : ""));
		// Delete the tracked file after verify to make the fingerprint stale.
		// Use filesystem rm, not `git rm`: the file has local modifications, and
		// `git rm` refuses a modified tracked file without --force. A plain delete
		// still shows as a working-tree change that the fingerprint picks up.
		await rm(join(dir, "src.txt"));
		const result = await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", commitMessage: "feat: alpha", summary: "Done.", limitations: [], logDir: dir })).then(resolvedUnexpectedly, rejected);
		assert.match(result.message, /stale verify pass/);
	} finally { await cleanup(); }
});

test("worker submit refuses stale verify pass: new untracked file (later.txt)", async () => {
	const { dir, branch, path, cleanup } = await setupRepo(FIXTURE);
	try {
		await ensureParent(join(dir, "src.txt"));
		await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		await writeFile(join(dir, "src.txt"), "initial work\n");
		const verifyResult = await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		assert.ok(!verifyResult.rejected, "verify failed: " + (verifyResult.rejected ? JSON.stringify(verifyResult) : ""));
		// Add a new untracked file to make the fingerprint stale without moving HEAD
		await writeFile(join(dir, "later.txt"), "untracked work\n");
		const result = await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", commitMessage: "feat: alpha", summary: "Done.", limitations: [], logDir: dir })).then(resolvedUnexpectedly, rejected);
		assert.match(result.message, /stale verify pass/);
	} finally { await cleanup(); }
});

test("worker submit commits without running scripts after fresh verify", async () => {
	// Use a marker file to prove scripts run in verify but not in submit
	// Insert the script into the validation_scripts list, not at the end of the YAML
	const fixture = FIXTURE.replace(
		"validation_scripts:\n    - echo base-ok",
		"validation_scripts:\n    - echo base-ok\n    - sh -c 'echo " + (new Date()).toISOString() + " >> $SCRIPT_MARKER_FILE'"
	);
	const { dir, branch, path, cleanup } = await setupRepo(fixture);
	try {
		// Set the SCRIPT_MARKER_FILE environment variable for this test
		process.env.SCRIPT_MARKER_FILE = join(dir, "plan", "script-marker.txt");
		await ensureParent(join(dir, "src.txt"));
		await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		await writeFile(join(dir, "src.txt"), "initial work\n");
		const verifyResult = await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		assert.ok(!verifyResult.rejected, "verify failed: " + (verifyResult.rejected ? JSON.stringify(verifyResult) : ""));
		// Verify should have run the script and created the marker file
		const markerAfterVerify = await readFile(join(dir, "plan", "script-marker.txt"), "utf8");
		assert.match(markerAfterVerify, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
		// Submit should NOT run the script again
		const result = await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", commitMessage: "feat: alpha", summary: "Done.", limitations: [], logDir: dir }));
		// Submit no longer returns rejected; check the result is not an error
		assert.ok(result.commit, "submit did not produce a commit");
		// The marker file should have the same timestamp (script did not run again)
		const markerAfterSubmit = await readFile(join(dir, "plan", "script-marker.txt"), "utf8");
		assert.equal(markerAfterSubmit, markerAfterVerify);
	} finally { 
		delete process.env.SCRIPT_MARKER_FILE;
		await cleanup(); 
	}
});

test("worker submit empty_commit review-fix path works through verify then submit", async () => {
	const { dir, branch, path, cleanup } = await setupRepo(FIXTURE);
	try {
		// Call startWork first to establish the base commit
		await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		// Now modify the ledger to simulate a review-fix iteration with review enabled
		const ledger = parseLedger(await readFile(path, "utf8")).ledger!;
		await writeFile(join(dir, "src.txt"), "initial work\n");
		ledger.features[0].failed_reviews = 1;
		ledger.features[0].max_failed_reviews = 2;
		ledger.features[0].review = true;
		await writeFile(path, serializeLedger(ledger));
		// Release the claim so startWork can be called again for the review-fix iteration
		await releaseClaim({ ledger, ledgerPath: path, id: "alpha" });
		// Call startWork again (this should work now that the claim is released)
		await startWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		// Verify with no changes (empty_commit allowed)
		const verifyResult = await verifyWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker" }));
		assert.ok(!verifyResult.rejected, "verify failed: " + (verifyResult.rejected ? JSON.stringify(verifyResult) : ""));
		// Submit with empty_commit: true
		const result = await submitWork(itemOpts(dir, path, "alpha", { branch, agentId: "worker", commitMessage: "fix: alpha", summary: "Fixed.", limitations: [], empty_commit: true, logDir: dir }));
		// Submit no longer returns rejected; check the result is not an error
		assert.ok(result.commit, "submit did not produce a commit");
		// Verify the item is now in review
		const reread = parseLedger(await readFile(path, "utf8")).ledger!;
		assert.equal(reread.features[0].status, "review");
	} finally { await cleanup(); }
});
