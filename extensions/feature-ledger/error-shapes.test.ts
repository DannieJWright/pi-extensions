import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkLedger, parseLedger } from "./model.ts";
import { releaseClaim, startReview, startWork, submitReview, submitWork } from "./lifecycle.ts";
import featureLedger from "./index.ts";
import { createFakeApi, createFakeContext, invoke, exec, setupRepo } from "./test-harness.ts";

// These tests pin the wording and the error shape of the ledger core: the problem lines parseLedger and
// checkLedger report, the claim-fence refusals, and the wrapped write and commit failures. Consumers match
// these lines, so a refactor of the core must leave them byte-identical.

// Never let an inherited ledger path redirect fixture tests into a real ledger.
delete process.env.PI_LEDGER_PATH;

const rejected = (error: unknown): Error => { assert.ok(error instanceof Error, "expected an Error"); return error; };
const resolvedUnexpectedly = (): never => assert.fail("expected the call to reject");

const REVIEW_LEDGER = [
	"ledger:",
	"  branch: {BRANCH}",
	"  features:",
	"    - id: alpha",
	"      status: todo",
	"      goal: Do the thing.",
	"      short_goal: Do the thing.",
	"      review: true",
	"      acceptance_criteria: []",
	"      constraints: []",
	"      files: { in: [], out: [] }",
	"      tests: []",
	"      limitations: []",
	"      summary: ''",
	"      commits: {}",
].join("\n");

// The write steps take the resolved context, so the tests build it the way the tool does: the parsed
// ledger is read once from the file and passed in.
const contextFor = <Extra extends object>(cwd: string, ledgerPath: string, branch: string, extra: Extra) => ({
	cwd, ledgerPath, ledger: parseLedger(readFileSync(ledgerPath, "utf8")).ledger!, workspace: cwd, repoRoot: cwd, branch, id: "alpha", exec, ...extra,
});

type Repo = Awaited<ReturnType<typeof setupRepo>>;

async function workerStarted(repo: Repo) {
	const started = await startWork(contextFor(repo.dir, repo.path, repo.branch, { agentId: "worker" }));
	await writeFile(join(repo.dir, "work.txt"), "work\n");
	return started.item.assignment!.claim_token;
}

const workerSubmitArgs = (repo: Repo, claimToken: string) => ({ agentId: "worker", claimToken, commitMessage: "feat: alpha", summary: "Done.", limitations: [], logDir: repo.dir });

async function reviewerStarted(repo: Repo) {
	const claimToken = await workerStarted(repo);
	await submitWork(contextFor(repo.dir, repo.path, repo.branch, workerSubmitArgs(repo, claimToken)));
	const started = await startReview(contextFor(repo.dir, repo.path, repo.branch, { agentId: "reviewer" }));
	return started.item.assignment!.claim_token;
}

// A directory at the ledger path makes writeFile fail with EISDIR after every earlier step has succeeded.
async function unwritableLedgerPath(repo: Repo): Promise<string> {
	const path = join(repo.dir, "plan", "unwritable-ledger");
	await mkdir(path, { recursive: true });
	return path;
}

test("parseLedger reports a file with no ledger block", () => {
	for (const text of ["foo: 1", "ledger: [a]", "ledger: x"]) {
		assert.deepEqual(parseLedger(text).problems, ["no ledger block"], text);
		assert.equal(parseLedger(text).ledger, null);
	}
});

test("parseLedger reports features that are not a list", () => {
	for (const text of ["ledger:\n  description: x", "ledger:\n  features: 3"]) {
		assert.deepEqual(parseLedger(text).problems, ["ledger.features is not a list"], text);
	}
});

test("checkLedger problem lines for item and list shapes keep their exact wording and order", () => {
	const text = [
		"ledger:",
		"  descryption: x",
		"  max_failed_reviews: -1",
		"  features:",
		"    - status: todo",
		"    - plain-string",
		"    - id: alpha",
		"      status: doing",
		"      route: web",
		"      workspace: ''",
		"      branch: [a]",
		"      surprise: 1",
		"      commits: { start: 5, end: null }",
		"      constraints: [ { k: v } , '' ]",
		"    - id: alpha",
		"      status: todo",
		"      short_goal: ok",
	].join("\n");
	assert.deepEqual(checkLedger(text), [
		"ledger: unknown field descryption",
		"ledger.max_failed_reviews must be a nonnegative integer",
		"features[0]: missing id",
		"features[1] is not an item",
		"features[2] (alpha): unknown field surprise",
		"features[2] (alpha): status must be todo, in-progress, review, done, got doing",
		"features[2] (alpha): missing short_goal",
		"features[2] (alpha): workspace must be a non-empty string, got \"\"",
		"features[2] (alpha): branch must be a non-empty string, got [\"a\"]",
		"features[2] (alpha): route must be ui, got web",
		"features[2] (alpha): commits.start must be a string, got 5",
		"features[2] (alpha): constraints[0] is not a string (a bullet that starts with \"key: value\" reads as a mapping)",
		"features[2] (alpha): constraints[1] must be a non-empty string",
		"features[3] (alpha): duplicate id",
	]);
});

test("checkLedger problem lines for review, assignment, finding and submission fields keep their exact wording and order", () => {
	const text = [
		"ledger:",
		"  features:",
		"    - id: alpha",
		"      status: review",
		"      short_goal: g",
		"      review: yes",
		"      failed_reviews: -1",
		"      max_failed_reviews: 1.5",
		"      assignment: { id: x, role: boss, agent_id: '', claim_token: t }",
		"      findings:",
		"        - id: f1",
		"          status: maybe",
		"          severity: huge",
		"          details: ''",
		"          rationale: r",
		"          first_found_iteration: -2",
		"          required_checks: nope",
		"        - plain",
		"        - id: f1",
		"      commits: { submissions: nope }",
		"    - id: beta",
		"      status: done",
		"      short_goal: g",
		"      review: true",
		"      assignment: { id: beta-0-reviewer, role: reviewer, agent_id: r, claim_token: t }",
		"      findings: [ { id: f, status: open, severity: nit, details: d, rationale: r, first_found_iteration: 3, required_checks: [ '' ] } ]",
		"      commits: { submissions: [ a, '' ] }",
		"    - id: gamma",
		"      status: todo",
		"      short_goal: g",
		"      failed_reviews: 2",
		"      assignment: nope",
		"      findings: [ { id: f } ]",
	].join("\n");
	assert.deepEqual(checkLedger(text), [
		"features[0] (alpha): review must be a boolean",
		"features[0] (alpha): max_failed_reviews must be a nonnegative integer",
		"features[0] (alpha): failed_reviews must be a nonnegative integer",
		"features[0] (alpha): status review requires review enabled",
		"features[0] (alpha): assignment.agent_id must be a non-empty string",
		"features[0] (alpha): assignment.role must be worker, reviewer",
		"features[0] (alpha): findings[0].details must be a non-empty string",
		"features[0] (alpha): findings[0].status must be open, closed",
		"features[0] (alpha): findings[0].severity must be blocker, major, minor, nit",
		"features[0] (alpha): findings[0].first_found_iteration must be a nonnegative integer",
		"features[0] (alpha): findings[0].required_checks must be a list of non-empty strings",
		"features[0] (alpha): findings[1] must be a mapping",
		"features[0] (alpha): findings[2].details must be a non-empty string",
		"features[0] (alpha): findings[2].rationale must be a non-empty string",
		"features[0] (alpha): findings[2].id is a duplicate",
		"features[0] (alpha): findings[2].status must be open, closed",
		"features[0] (alpha): findings[2].severity must be blocker, major, minor, nit",
		"features[0] (alpha): findings[2].first_found_iteration must be a nonnegative integer",
		"features[0] (alpha): findings[2].required_checks must be a list of non-empty strings",
		"features[0] (alpha): commits.submissions must be a list of non-empty strings",
		"features[1] (beta): assignment.role is incompatible with status done",
		"features[1] (beta): findings[0].first_found_iteration exceeds failed_reviews",
		"features[1] (beta): findings[0].required_checks[0] must be a non-empty string",
		"features[1] (beta): findings[0] cannot be open when done",
		"features[1] (beta): commits.submissions[1] must be a non-empty string",
		"features[2] (gamma): failed_reviews must be zero for todo",
		"features[2] (gamma): assignment must be a mapping",
		"features[2] (gamma): findings must be empty for todo",
		"features[2] (gamma): findings[0].details must be a non-empty string",
		"features[2] (gamma): findings[0].rationale must be a non-empty string",
		"features[2] (gamma): findings[0].status must be open, closed",
		"features[2] (gamma): findings[0].severity must be blocker, major, minor, nit",
		"features[2] (gamma): findings[0].first_found_iteration must be a nonnegative integer",
		"features[2] (gamma): findings[0].required_checks must be a list of non-empty strings",
	]);
});

test("parseLedger keeps the item commits and files shapes: mapping values read, null commits dropped", () => {
	const text = REVIEW_LEDGER.replace("{BRANCH}", "main")
		.replace("files: { in: [], out: [] }", "files: { in: [a.ts], out: [b.ts] }")
		.replace("commits: {}", "commits: { start: abc, end: null }");
	const { ledger, problems } = parseLedger(text);
	assert.deepEqual(problems, []);
	assert.deepEqual(ledger!.features[0].files, { in: ["a.ts"], out: ["b.ts"] });
	assert.deepEqual(ledger!.features[0].commits, { start: "abc" });
});

test("claim-fence refusals keep their exact wording for the worker, the reviewer and the release step", async () => {
	const repo = await setupRepo(REVIEW_LEDGER);
	try {
		const blank = await startWork(contextFor(repo.dir, repo.path, repo.branch, { agentId: "   " })).then(resolvedUnexpectedly, rejected);
		assert.equal(blank.message, "agent_id: must be a non-empty string");
		const token = await workerStarted(repo);
		const assigned = await startWork(contextFor(repo.dir, repo.path, repo.branch, { agentId: "other" })).then(resolvedUnexpectedly, rejected);
		assert.equal(assigned.message, "item alpha is already assigned to worker");
		const workerClaim = "item alpha has no matching worker claim (agent_id and claim_token required)";
		for (const [agentId, claimToken] of [["other", token], ["worker", "claim-old"], ["", token], ["worker", " "]]) {
			const refused = await submitWork(contextFor(repo.dir, repo.path, repo.branch, { ...workerSubmitArgs(repo, claimToken), agentId })).then(resolvedUnexpectedly, rejected);
			assert.equal(refused.message, workerClaim, `${agentId}/${claimToken}`);
		}
		// The claim check reads the role: a reviewer claim on an in-progress item is not a worker claim.
		const ledger = parseLedger(await readFile(repo.path, "utf8")).ledger!;
		ledger.features[0].assignment = { ...ledger.features[0].assignment!, role: "reviewer" };
		const wrongRole = await submitWork({ ...contextFor(repo.dir, repo.path, repo.branch, workerSubmitArgs(repo, token)), ledger }).then(resolvedUnexpectedly, rejected);
		assert.equal(wrongRole.message, workerClaim);
		const releaseClaimRefusal = "item alpha has no matching claim (agent_id and claim_token required)";
		const fresh = parseLedger(await readFile(repo.path, "utf8")).ledger!;
		for (const [agentId, claimToken] of [["other", token], ["worker", "claim-old"], ["", token], ["worker", ""]]) {
			const refused = await releaseClaim({ ledger: fresh, ledgerPath: repo.path, id: "alpha", agentId, claimToken }).then(resolvedUnexpectedly, rejected);
			assert.equal(refused.message, releaseClaimRefusal, `${agentId}/${claimToken}`);
		}
		const missing = await releaseClaim({ ledger: fresh, ledgerPath: repo.path, id: "ghost", agentId: "worker", claimToken: token }).then(resolvedUnexpectedly, rejected);
		assert.equal(missing.message, `no item ghost in ${repo.path}`);
		await submitWork(contextFor(repo.dir, repo.path, repo.branch, workerSubmitArgs(repo, token)));
		const notTodo = await startWork(contextFor(repo.dir, repo.path, repo.branch, { agentId: "worker" })).then(resolvedUnexpectedly, rejected);
		assert.equal(notTodo.message, "item alpha is review; worker start requires todo or in-progress");
		const notInProgress = await submitWork(contextFor(repo.dir, repo.path, repo.branch, workerSubmitArgs(repo, token))).then(resolvedUnexpectedly, rejected);
		assert.equal(notInProgress.message, "item alpha is review; worker submit requires in-progress");
		const started = await startReview(contextFor(repo.dir, repo.path, repo.branch, { agentId: "reviewer" }));
		const reviewAssigned = await startReview(contextFor(repo.dir, repo.path, repo.branch, { agentId: "other" })).then(resolvedUnexpectedly, rejected);
		assert.equal(reviewAssigned.message, "item alpha is already assigned to reviewer");
		const reviewSubmit = (agentId: string, claimToken: string) => submitReview(contextFor(repo.dir, repo.path, repo.branch, { agentId, claimToken, commitMessage: "Review alpha", closeFindings: [], newFindings: [] }));
		for (const [agentId, claimToken] of [["other", started.item.assignment!.claim_token], ["reviewer", "claim-old"], ["", started.item.assignment!.claim_token]]) {
			const refused = await reviewSubmit(agentId, claimToken).then(resolvedUnexpectedly, rejected);
			assert.equal(refused.message, "item alpha has no matching reviewer claim (agent_id and claim_token required)", `${agentId}/${claimToken}`);
		}
	} finally { await repo.cleanup(); }
});

test("a failed ledger write wraps the cause text after a fixed prefix and keeps the cause", async () => {
	const prefixed = (error: Error, prefix: string | RegExp) => {
		const text = error.message;
		if (typeof prefix === "string") assert.ok(text.startsWith(`${prefix}: E`), text);
		else assert.match(text, prefix);
		assert.match(text, /: EISDIR: illegal operation on a directory, open '[^']+'$/);
		assert.ok(error.cause instanceof Error && text.endsWith(`: ${error.cause.message}`), "the wrapped error keeps the original as cause");
	};
	let repo = await setupRepo(REVIEW_LEDGER);
	try {
		const unwritable = await unwritableLedgerPath(repo);
		const error = await startWork({ ...contextFor(repo.dir, repo.path, repo.branch, { agentId: "worker" }), ledgerPath: unwritable }).then(resolvedUnexpectedly, rejected);
		prefixed(error, `worker start could not write the claim; ledger write may be partial, inspect ${unwritable} before retrying`);
	} finally { await repo.cleanup(); }
	repo = await setupRepo(REVIEW_LEDGER);
	try {
		const token = await workerStarted(repo);
		const unwritable = await unwritableLedgerPath(repo);
		const ledger = parseLedger(await readFile(repo.path, "utf8")).ledger!;
		const error = await releaseClaim({ ledger, ledgerPath: unwritable, id: "alpha", agentId: "worker", claimToken: token }).then(resolvedUnexpectedly, rejected);
		prefixed(error, `release could not write the ledger; ${unwritable} may be partially written. Inspect before retrying`);
	} finally { await repo.cleanup(); }
	repo = await setupRepo(REVIEW_LEDGER);
	try {
		const token = await workerStarted(repo);
		const unwritable = await unwritableLedgerPath(repo);
		const error = await submitWork({ ...contextFor(repo.dir, repo.path, repo.branch, workerSubmitArgs(repo, token)), ledgerPath: unwritable }).then(resolvedUnexpectedly, rejected);
		prefixed(error, new RegExp(`^worker submission created commit [0-9a-f]{7,40}; ledger update may be incomplete\\. Do not retry blindly; inspect HEAD, index, and ${unwritable.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} and reconcile the claim and history: E`));
	} finally { await repo.cleanup(); }
	repo = await setupRepo(REVIEW_LEDGER);
	try {
		const token = await workerStarted(repo);
		await submitWork(contextFor(repo.dir, repo.path, repo.branch, workerSubmitArgs(repo, token)));
		const unwritable = await unwritableLedgerPath(repo);
		const error = await startReview({ ...contextFor(repo.dir, repo.path, repo.branch, { agentId: "reviewer" }), ledgerPath: unwritable }).then(resolvedUnexpectedly, rejected);
		prefixed(error, `reviewer start could not write the claim; ledger write may be partial, inspect ${unwritable} before retrying`);
	} finally { await repo.cleanup(); }
	repo = await setupRepo(REVIEW_LEDGER);
	try {
		const token = await reviewerStarted(repo);
		const unwritable = await unwritableLedgerPath(repo);
		const submit = { agentId: "reviewer", claimToken: token, commitMessage: "Review alpha", closeFindings: [], newFindings: [] };
		const error = await submitReview({ ...contextFor(repo.dir, repo.path, repo.branch, submit), ledgerPath: unwritable }).then(resolvedUnexpectedly, rejected);
		prefixed(error, `review ledger write failed; ${unwritable} may be partially written, no commit attempted. Inspect and reconcile before retrying`);
	} finally { await repo.cleanup(); }
});

test("a failed git add wraps the cause text after a fixed prefix", async () => {
	const repo = await setupRepo(REVIEW_LEDGER);
	try {
		const token = await workerStarted(repo);
		const failingAdd = async (command: string, args: string[], cwd: string) => {
			if (command === "git" && args[0] === "add") return { code: 1, stdout: "", stderr: "injected add failure" };
			return exec(command, args, cwd);
		};
		const error = await submitWork(contextFor(repo.dir, repo.path, repo.branch, { ...workerSubmitArgs(repo, token), exec: failingAdd })).then(resolvedUnexpectedly, rejected);
		assert.equal(error.message, "git add failed; inspect the index before retrying: injected add failure");
		assert.equal((error.cause as Error).message, "injected add failure");
	} finally { await repo.cleanup(); }
});

test("a failed review commit wraps the cause text after a fixed prefix", async () => {
	const repo = await setupRepo(REVIEW_LEDGER);
	try {
		assert.equal((await exec("git", ["add", "-f", "plan/ledger.yaml"], repo.dir)).code, 0);
		assert.equal((await exec("git", ["-c", "user.email=ledger-test@localhost", "-c", "user.name=Ledger Test", "commit", "-q", "-m", "Track"], repo.dir)).code, 0);
		const token = await reviewerStarted(repo);
		const head = (await exec("git", ["rev-parse", "HEAD"], repo.dir)).stdout.trim();
		const failingCommit = async (command: string, args: string[], cwd: string) => {
			if (command === "git" && args[0] === "commit") return { code: 1, stdout: "", stderr: "injected commit failure" };
			return exec(command, args, cwd);
		};
		const submit = { agentId: "reviewer", claimToken: token, commitMessage: "Review alpha", closeFindings: [], newFindings: [], exec: failingCommit };
		const error = await submitReview(contextFor(repo.dir, repo.path, repo.branch, submit)).then(resolvedUnexpectedly, rejected);
		assert.equal(error.message, `review ledger was written at ${repo.path}; a commit may have been created (result or HEAD uncertain). Prior ledger HEAD ${head}. Do not retry blindly; inspect ledger, HEAD, and index and reconcile: git commit failed: injected commit failure`);
		assert.equal((error.cause as Error).message, "git commit failed: injected commit failure");
	} finally { await repo.cleanup(); }
});

test("the tools report a thrown core error behind the tool name prefix", async () => {
	const repo = await setupRepo(REVIEW_LEDGER);
	try {
		const api = createFakeApi();
		featureLedger(api);
		const ctx = createFakeContext(repo.dir);
		const missing = join(repo.dir, "plan", "absent.yaml");
		const check = await invoke(api.tools.ledger_check, { path: missing }, ctx);
		assert.equal(check.isError, true);
		assert.equal(check.content[0].text, `ledger_check: ENOENT: no such file or directory, open '${missing}'`);
		const release = await invoke(api.tools.ledger_release_claim, { id: "alpha", agent_id: "worker", claim_token: "claim-old", path: repo.path }, ctx);
		assert.equal(release.content[0].text, "ledger_release_claim: item alpha has no matching claim (agent_id and claim_token required)");
		const work = await invoke(api.tools.ledger_work, { action: "submit", id: "alpha", agent_id: "worker", claim_token: "claim-old", commit_message: "x", summary: "y", path: repo.path }, ctx);
		assert.equal(work.content[0].text, "ledger_work: item alpha is todo; worker submit requires in-progress");
		const unknown = await invoke(api.tools.ledger_work, { action: "start", id: "ghost", agent_id: "worker", path: repo.path }, ctx);
		assert.equal(unknown.content[0].text, `ledger_work: no item ghost in ${repo.path}`);
	} finally { await repo.cleanup(); }
});
