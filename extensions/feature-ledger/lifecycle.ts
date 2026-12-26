// Feature ledger lifecycle: the orchestration reads and the write steps (start, submit, release).
// The tools in index.ts call these; the logic is kept here so it is testable without a Pi session.

import { randomUUID } from "node:crypto";
import { lstat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorMessage } from "../../lib/errors.ts";
import { isObject } from "../../lib/objects.ts";
import {
	type EntryStat, type GitContext, type PatchBudget, type DiffView, PATCH_BUDGET_BYTES,
	addablePaths, gitResult, latestDiff, ledgerRepoPath, parsePorcelain, resolveRepoRoot, trackedLedger, workDiff, workTreeFingerprint,
} from "./git.ts";
import {
	type Assignment, type Finding, type ItemStatus, type Ledger, type LedgerItem,
	FINDING_SEVERITIES, NEW_FINDING_FIELDS, badShapeProblem, blankValue, effectiveReviewConfig, findItem, serializeLedger,
} from "./model.ts";
import { ensureParent, isInside, prefixFromRoot } from "./paths.ts";

// The tool-owned states are the model statuses without review; see STATUSES in model.ts.
export type LedgerState = Exclude<ItemStatus, "review">;

// The read views show whether a verify pass exists and the HEAD it is for, never the fingerprint: the
// fingerprint is what submit compares against and a reader has no use for it. Assignment is the only
// field a read view returns that can carry verified, so the view narrows it to head only.
export type AssignmentView = Omit<Assignment, "verified"> & { verified?: { head: string } };

export function readAssignment(assignment: Assignment | undefined): AssignmentView | undefined {
	if (!assignment) return undefined;
	const { verified, ...rest } = assignment;
	return verified ? { ...rest, verified: { head: verified.head } } : rest;
}

// Orchestration reads are read-only. Order is file order; nothing here writes the ledger.
// branch is only present when the file has it. It is an author-written label, not a git read.
// An item with no short_goal value is an error here: parseLedger reports it as a problem but
// still parses the item, so a read view must not hand a reader an empty overview.
function requireShortGoal(item: LedgerItem): string {
	if (item.short_goal === "") throw new Error(`item ${item.id} has no short_goal`);
	return item.short_goal;
}

// The workspace as the file states it, relative to the session root. The read tools report
// this without running git, so a delegate can see where the item works.
function itemWorkspace(ledger: Ledger, item: LedgerItem): string {
	return item.workspace || ledger.workspace || ".";
}

export function orchestrateList(ledger: Ledger) {
	return {
		...(ledger.branch ? { branch: ledger.branch } : {}),
		items: ledger.features.map((item) => ({
			id: item.id, status: item.status, short_goal: requireShortGoal(item),
			workspace: itemWorkspace(ledger, item), commits: item.commits,
			...(item.route ? { route: item.route } : {}),
			assignment: readAssignment(item.assignment) ?? null,
			failed_reviews: item.failed_reviews ?? 0,
			config: effectiveReviewConfig(ledger, item),
			capped: isReviewCapped(ledger, item),
		})),
	};
}

function isReviewCapped(ledger: Ledger, item: LedgerItem): boolean {
	const { max_failed_reviews } = effectiveReviewConfig(ledger, item);
	return item.status === "in-progress" && max_failed_reviews > 0 && (item.failed_reviews ?? 0) >= max_failed_reviews;
}

// Claims block new todo work but not other eligible retries.
// Selection priority: review first, then an eligible unassigned in-progress item, then a todo
// item only when nothing is in flight. Root status stays todo when nothing is started and done
// when everything is done; otherwise in-progress (at least one item is in-progress or done).
export function orchestrateNext(ledger: Ledger) {
	const { items } = orchestrateList(ledger);
	const assigned = items.filter((item) => item.assignment !== null);
	const capped = items.filter((item) => item.capped);
	const next = selectNextItem(items);
	const selected = next ? { ...next, acceptance_criteria: [...findItem(ledger, next.id, "").acceptance_criteria] } : null;
	return { next: selected, status: rootStatus(items), assigned, capped };
}

type ListedItem = ReturnType<typeof orchestrateList>["items"][number];

// Review first, then an eligible unassigned in-progress item, then a todo item only when nothing is in flight.
function selectNextItem(items: ListedItem[]): ListedItem | undefined {
	const inFlight = items.some((item) => item.status === "review" || item.status === "in-progress" || item.assignment !== null);
	return items.find((item) => item.status === "review" && !item.assignment)
		?? items.find((item) => item.status === "in-progress" && !item.assignment && !item.capped)
		?? (inFlight ? undefined : items.find((item) => item.status === "todo" && !item.assignment));
}

// The root status: todo when nothing is started, done when everything is done, otherwise in-progress.
function rootStatus(items: ListedItem[]): LedgerState {
	if (items.length === 0 || items.every((item) => item.status === "todo")) return "todo";
	return items.every((item) => item.status === "done") ? "done" : "in-progress";
}


// The caller has already run the shared gate on the file, so an invalid model never reaches here.
// The item is matched on exact agent_id, which holds the claiming session ID. role is checked when given.
// Returns the matched assignment so a caller can narrow the optional field without a second check.
function assertClaim(item: LedgerItem, claim: { agentId: string; role?: Assignment["role"] }): Assignment {
	const { assignment } = item;
	if (blankValue(claim.agentId) || !assignment
		|| (claim.role !== undefined && assignment.role !== claim.role)
		|| assignment.agent_id !== claim.agentId) {
		throw new Error(`item ${item.id} has no matching ${claim.role ? `${claim.role} claim` : "claim"} for this session`);
	}
	return assignment;
}

// The one raw ledger write. A step whose caller wraps the failure itself calls this directly.
async function writeLedgerFile(ledgerPath: string, ledger: Ledger): Promise<void> {
	await ensureParent(ledgerPath);
	await writeFile(ledgerPath, serializeLedger(ledger));
}

// The one ledger write for a step that wraps its own failure. failure is the step-specific message start;
// the cause is appended and kept as error.cause.
async function writeLedger(ledgerPath: string, ledger: Ledger, failure: string): Promise<void> {
	try {
		await writeLedgerFile(ledgerPath, ledger);
	} catch (error) {
		throw new Error(`${failure}: ${errorMessage(error)}`, { cause: error });
	}
}

// Release clears the item's assignment by id alone: no identity match. The orchestrator calls this
// only after it has established that the run stopped. Status and every other field stay.
export async function releaseClaim(opts: Pick<ItemContext, "ledger" | "ledgerPath" | "id">): Promise<LedgerItem> {
	const item = findItem(opts.ledger, opts.id, opts.ledgerPath);
	if (!item.assignment) throw new Error(`item ${item.id} has no assignment to release`);
	delete item.assignment;
	await writeLedger(opts.ledgerPath, opts.ledger, `release could not write the ledger; ${opts.ledgerPath} may be partially written. Inspect before retrying`);
	return item;
}

// Everything a write step needs. The tool resolves the workspace, the repository and the
// actual branch before calling, so the core stays testable with an injected exec.
export interface ItemContext extends GitContext {
	cwd: string;
	// The parsed ledger the caller read, already accepted by the shared gate before any work, so no write
	// step checks invariants again. The write steps use this object and write it back, so the file is
	// parsed once per call and the item reported is the item written.
	ledger: Ledger;
	workspace: string;
	branch: string;
	id: string;
}

export type SubmitResult = { commit: string; filesOut: string[]; outOfRepo: string[] };

// What startWork and startReview return: the claimed item and everything the delegate needs to start.
// item.assignment is the read view (head only, no fingerprint), the same narrowing every read view applies.
export interface StartResult {
	item: Omit<LedgerItem, "assignment"> & { assignment?: AssignmentView };
	config: { enabled: boolean; max_failed_reviews: number; validation_scripts: string[] };
	pending_findings: Finding[];
	workspace: string;
	cumulative_diff: DiffView;
	// Null when the item has no recorded submission yet. When the latest submission is the first commit in
	// the repository it has no parent, so the view is empty and carries a note instead.
	latest_diff: DiffView | null;
}


function requireWorkerBranch(opts: ItemContext, item: LedgerItem): void {
	if (item.branch && item.branch !== opts.branch) throw new Error(`item ${opts.id} says branch ${item.branch}, but ${opts.workspace} is on ${opts.branch}`);
}

/** The limit governs starting an attempt only. A claim already held may still finish, so submit does not call this. */
function requireWorkerStartEligibility(ledger: Ledger, item: LedgerItem): void {
	const config = effectiveReviewConfig(ledger, item);
	if (config.max_failed_reviews > 0 && (item.failed_reviews ?? 0) >= config.max_failed_reviews) {
		throw new Error(`item ${item.id} reached the failed-review limit ${config.max_failed_reviews}; change the limit or resolve the item before starting another attempt`);
	}
}

// What the claim-start steps and the tool entry points take besides the item context.
export interface StartOptions extends ItemContext {
	agentId: string;
	artifactDir?: string;
}

// The review settings a delegate sees, with the validation scripts the item or the ledger names.
export function reviewConfigFor(ledger: Ledger, item: LedgerItem): StartResult["config"] {
	return { ...effectiveReviewConfig(ledger, item), validation_scripts: item.validation_scripts ?? ledger.validation_scripts };
}

// The shared tail of both start steps: read HEAD, build the diffs, record the claim and write it.
// baseFor picks the diff base from HEAD, after HEAD is read. A worker start also moves the item to
// in-progress and records the base and expected HEAD; a reviewer start changes only the assignment.
async function claimStart(opts: StartOptions, item: LedgerItem, role: Assignment["role"], baseFor: (head: string) => string): Promise<StartResult> {
	const head = (await gitResult(opts, ["rev-parse", "HEAD"])).trim();
	if (!head) throw new Error("cannot read HEAD");
	const base = baseFor(head);
	const budget: PatchBudget = { remaining: PATCH_BUDGET_BYTES };
	const cumulative_diff = await workDiff(opts, base, head, budget, opts.artifactDir);
	const latest = item.commits.submissions?.at(-1);
	const latest_diff = latest ? await latestDiff(opts, latest, budget, opts.artifactDir) : null;
	if (role === "worker") {
		item.status = "in-progress";
		item.commits = { ...item.commits, start: base, expected: head };
	}
	item.assignment = { id: `${item.id}-${item.failed_reviews ?? 0}-${role}`, role, agent_id: opts.agentId };
	await writeLedger(opts.ledgerPath, opts.ledger, `${role} start could not write the claim; ledger write may be partial, inspect ${opts.ledgerPath} before retrying`);
	return { item: { ...item, assignment: readAssignment(item.assignment) }, config: reviewConfigFor(opts.ledger, item), pending_findings: (item.findings ?? []).filter((finding) => finding.status === "open"), workspace: opts.workspace, cumulative_diff, latest_diff };
}

// Async so a refusal rejects the returned Promise instead of throwing, as the tool caller expects.
export async function startWork(opts: StartOptions): Promise<StartResult> {
	const item = findItem(opts.ledger, opts.id, opts.ledgerPath);
	if (blankValue(opts.agentId)) throw new Error("session ID must be a non-empty string");
	if (item.status !== "todo" && item.status !== "in-progress") throw new Error(`item ${item.id} is ${item.status}; worker start requires todo or in-progress`);
	if (item.assignment) throw new Error(`item ${item.id} is already assigned to ${item.assignment.agent_id}`);
	requireWorkerStartEligibility(opts.ledger, item);
	requireWorkerBranch(opts, item);
	return claimStart(opts, item, "worker", (head) => {
		if (!item.commits.start && ((item.failed_reviews ?? 0) > 0 || (item.commits.submissions?.length ?? 0) > 0)) throw new Error(`item ${item.id} has no feature base commit`);
		return item.commits.start ?? head;
	});
}

// The worker submit step: validate the claim, run the validation scripts, stage and commit the work,
// then record the submission on the item. Each stage is a named function; submitWork only sequences them.

export interface WorkSubmission extends ItemContext {
	agentId: string;
	commitMessage: string;
	summary: string;
	limitations: string[];
	emptyCommit?: boolean;
	logDir?: string;
	stat?: EntryStat;
}

// The claim, message and recorded commits a submission needs; returns the base and expected HEAD.
function requireWorkSubmission(opts: WorkSubmission, item: LedgerItem): { start: string; expected: string } {
	if (item.status !== "in-progress") throw new Error(`item ${item.id} is ${item.status}; worker submit requires in-progress`);
	assertClaim(item, { agentId: opts.agentId, role: "worker" });
	if (blankValue(opts.commitMessage) || blankValue(opts.summary)) throw new Error("commit_message and summary must be non-empty strings");
	if (opts.emptyCommit && (item.failed_reviews ?? 0) === 0) throw new Error("an empty commit is allowed only for a review-fix iteration");
	requireWorkerBranch(opts, item);
	const { start, expected } = item.commits;
	if (!start || !expected) throw new Error(`item ${item.id} lacks the feature base or expected HEAD`);
	return { start, expected };
}

async function requireHeadAt(opts: ItemContext, expected: string): Promise<void> {
	const head = (await gitResult(opts, ["rev-parse", "HEAD"])).trim();
	const resolved = (await gitResult(opts, ["rev-parse", expected])).trim();
	if (head !== resolved) throw new Error(`HEAD moved since worker start (${expected} is not HEAD); inspect before recovery`);
}

// paths are the files to commit; stagePaths are the subset that still needs `git add`.
async function readWorkPaths(opts: ItemContext & { stat?: EntryStat }): Promise<{ paths: string[]; stagePaths: string[] }> {
	const status = await gitResult(opts, ["status", "--porcelain", "-z", "--untracked-files=all", "--no-renames"]);
	const ledgerPath = ledgerRepoPath(opts);
	const entries = parsePorcelain(status);
	const paths = [...new Set((await addablePaths(status, opts.repoRoot, opts.stat ?? lstat)).filter((path) => path !== ledgerPath))];
	// Git add cannot match a path already deleted from the index. Commit --only can
	// still match its HEAD version; a recreated untracked path must instead be added.
	const stagePaths = paths.filter((path) => !entries.some((entry) => entry.path === path && entry.status === "D ") || entries.some((entry) => entry.path === path && entry.status === "??"));
	return { paths, stagePaths };
}

// Runs each validation script in order and stops at the first failure. On a pass it returns the scripts
// that ran and, when writePassLog is set (verify asks for it), the path of a log holding every script's
// full output; submit leaves that flag off so its behavior stays as it was. On a failure the log holds
// the failing script only, exactly as before.
type ValidationRun =
	| { rejected: true; script: string; exit: number; logPath: string; lastOutput: string }
	| { rejected: false; logPath: string; scripts: string[] };

async function runValidationScripts(opts: ItemContext & { logDir?: string }, item: LedgerItem, writePassLog = false): Promise<ValidationRun> {
	const scripts = item.validation_scripts ?? opts.ledger.validation_scripts;
	const collected: string[] = [];
	for (const script of scripts) {
		const result = await opts.exec("sh", ["-c", script], opts.workspace);
		const output = `${result.stdout}${result.stderr}`;
		if (result.code !== 0) {
			const logPath = join(opts.logDir ?? tmpdir(), `ledger-${opts.id}-${randomUUID()}.log`);
			await writeFile(logPath, `$ ${script}\n${output}`);
			return { rejected: true, script, exit: result.code, logPath, lastOutput: output.split("\n").filter(Boolean).slice(-20).join("\n") };
		}
		collected.push(`$ ${script}\n${output}`);
	}
	if (!writePassLog) return { rejected: false, logPath: "", scripts };
	const logPath = join(opts.logDir ?? tmpdir(), `ledger-${opts.id}-${randomUUID()}.log`);
	await writeFile(logPath, collected.join(""));
	return { rejected: false, logPath, scripts };
}

async function stageWorkPaths(opts: WorkSubmission, stagePaths: string[]): Promise<void> {
	try {
		const staged = await opts.exec("git", ["add", "-A", "--", ...stagePaths.map((path) => `:(literal)${path}`)], opts.repoRoot);
		if (staged.code !== 0) throw new Error(staged.stderr || staged.stdout);
	} catch (error) {
		throw new Error(`git add failed; inspect the index before retrying: ${errorMessage(error)}`, { cause: error });
	}
}

// The files the submission changed inside the workspace, and the session changes that fall outside the repository.
async function readSubmittedFiles(opts: WorkSubmission, start: string, end: string): Promise<{ filesOut: string[]; outOfRepo: string[] }> {
	const ledgerPath = ledgerRepoPath(opts);
	const nameArgs = ["diff", "--name-only", "-z", start, end, "--", ".", ...(ledgerPath ? [`:(exclude,literal)${ledgerPath}`] : [])];
	const names = (await gitResult(opts, nameArgs)).split("\0").filter(Boolean);
	const filesOut = prefixFromRoot(opts.cwd, opts.workspace, opts.repoRoot, names);
	const outOfRepo: string[] = [];
	const sessionRoot = await resolveRepoRoot(opts.cwd, opts.exec);
	if (sessionRoot) {
		const session = await opts.exec("git", ["status", "--porcelain", "-z"], opts.cwd);
		if (session.code === 0) {
			const outside = parsePorcelain(session.stdout).filter((entry) => !isInside(join(sessionRoot, entry.path), opts.repoRoot));
			outOfRepo.push(...prefixFromRoot(opts.cwd, opts.cwd, sessionRoot, outside.map((entry) => entry.path)));
		}
	}
	return { filesOut, outOfRepo };
}

function recordSubmission(opts: WorkSubmission, item: LedgerItem, filesOut: string[], end: string): void {
	item.files = { ...item.files, out: filesOut };
	item.summary = opts.summary;
	item.limitations = [...item.limitations, ...opts.limitations];
	item.commits = { ...item.commits, end, submissions: [...(item.commits.submissions ?? []), end] };
	delete item.commits.expected;
	delete item.assignment;
	item.status = effectiveReviewConfig(opts.ledger, item).enabled ? "review" : "done";
}

// Commits the work, records the submission and writes the ledger. Once the commit is attempted any
// failure is reported with the commit state, because a retry could repeat the commit.
async function commitWork(opts: WorkSubmission, item: LedgerItem, start: string, paths: string[]): Promise<SubmitResult> {
	const args = opts.emptyCommit ? ["commit", "--only", "--allow-empty", "-m", opts.commitMessage] : ["commit", "--only", "-m", opts.commitMessage, "--", ...paths.map((path) => `:(literal)${path}`)];
	let end = "";
	try {
		const commit = await opts.exec("git", args, opts.repoRoot);
		if (commit.code !== 0) throw new Error(`git commit failed: ${commit.stderr || commit.stdout}`);
		end = (await gitResult(opts, ["rev-parse", "HEAD"])).trim();
		if (!end) throw new Error("cannot read new HEAD");
		const { filesOut, outOfRepo } = await readSubmittedFiles(opts, start, end);
		recordSubmission(opts, item, filesOut, end);
		await writeLedgerFile(opts.ledgerPath, opts.ledger);
		return { commit: end, filesOut, outOfRepo };
	} catch (error) {
		throw new Error(`worker submission ${end ? `created commit ${end}` : "may have created a commit (commit result or HEAD is uncertain)"}; ledger update may be incomplete. Do not retry blindly; inspect HEAD, index, and ${opts.ledgerPath} and reconcile the claim and history: ${errorMessage(error)}`, { cause: error });
	}
}

export async function submitWork(opts: WorkSubmission): Promise<SubmitResult> {
	const item = findItem(opts.ledger, opts.id, opts.ledgerPath);
	const { start, expected } = requireWorkSubmission(opts, item);
	await requireHeadAt(opts, expected);
	const assignment = item.assignment!;
	if (!assignment.verified) throw new Error(`item ${item.id} has no verify pass; run ledger_work verify first`);
	const head = (await gitResult(opts, ["rev-parse", "HEAD"])).trim();
	const fingerprint = await workTreeFingerprint(opts.workspace, opts.ledgerPath, opts.exec);
	if (head !== assignment.verified.head || fingerprint !== assignment.verified.fingerprint) throw new Error(`item ${item.id} has a stale verify pass; run ledger_work verify again`);
	const { paths, stagePaths } = await readWorkPaths(opts);
	if (!opts.emptyCommit && paths.length === 0) throw new Error("the working tree has no implementation changes (ledger metadata alone is not work)");
	if (!opts.emptyCommit && stagePaths.length) await stageWorkPaths(opts, stagePaths);
	return commitWork(opts, item, start, paths);
}

// The worker verify step: check the claim, branch and expected HEAD, apply the real-changes rule, run
// the validation scripts, and on a pass record a fingerprint in the assignment. On a failure it clears
// any earlier pass and keeps the claim. It does not commit.
export interface VerifyOptions extends ItemContext {
	agentId: string;
	logDir?: string;
}

export type VerifyResult =
	| { rejected: true; script: string; exit: number; logPath: string; lastOutput: string }
	| { rejected: false; head: string; scripts: string[]; logPath: string };

export async function verifyWork(opts: VerifyOptions): Promise<VerifyResult> {
	const item = findItem(opts.ledger, opts.id, opts.ledgerPath);
	if (item.status !== "in-progress") throw new Error(`item ${item.id} is ${item.status}; worker verify requires in-progress`);
	const assignment = assertClaim(item, { agentId: opts.agentId, role: "worker" });
	requireWorkerBranch(opts, item);
	const { expected } = item.commits;
	if (!expected) throw new Error(`item ${item.id} lacks the expected HEAD`);
	await requireHeadAt(opts, expected);
	const { paths } = await readWorkPaths(opts);
	if (paths.length === 0 && (item.failed_reviews ?? 0) === 0) throw new Error("the working tree has no implementation changes (ledger metadata alone is not work)");
	const run = await runValidationScripts(opts, item, true);
	if (run.rejected) {
		delete assignment.verified;
		await writeLedger(opts.ledgerPath, opts.ledger, `verify could not write the ledger; ${opts.ledgerPath} may be partially written, inspect before retrying`);
		return run;
	}
	await requireHeadAt(opts, expected);
	const branch = (await gitResult(opts, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
	if (branch !== opts.branch) throw new Error(`branch changed during validation (${opts.branch} to ${branch}); inspect before recovery`);
	const fingerprint = await workTreeFingerprint(opts.workspace, opts.ledgerPath, opts.exec);
	assignment.verified = { head: expected, fingerprint };
	await writeLedger(opts.ledgerPath, opts.ledger, `verify could not write the ledger; ${opts.ledgerPath} may be partially written, inspect before retrying`);
	return { rejected: false, head: expected, scripts: run.scripts, logPath: run.logPath };
}

export type NewFinding = Pick<Finding, (typeof NEW_FINDING_FIELDS)[number]>;

// A review claim uses the same workspace and diff context as a worker claim.
// Async so a refusal rejects the returned Promise instead of throwing, as the tool caller expects.
export async function startReview(opts: StartOptions): Promise<StartResult> {
	const item = findItem(opts.ledger, opts.id, opts.ledgerPath);
	if (blankValue(opts.agentId)) throw new Error("session ID must be a non-empty string");
	if (item.status !== "review") throw new Error(`item ${item.id} is ${item.status}; reviewer start requires review`);
	if (item.assignment) throw new Error(`item ${item.id} is already assigned to ${item.assignment.agent_id}`);
	requireWorkerBranch(opts, item);
	const { start } = item.commits;
	if (!start) throw new Error(`item ${item.id} has no feature base commit`);
	return claimStart(opts, item, "reviewer", () => start);
}


// A generated finding id is `finding-<uuid>` and must not repeat an id already on the item. An id written
// by hand is accepted unchanged, so the generator can be supplied for deterministic tests.
export function nextFindingId(taken: Set<string>, generate: () => string = randomUUID): string {
	let id: string;
	do { id = `finding-${generate()}`; } while (taken.has(id));
	return id;
}

// Checks the closed IDs and the new finding objects before any Git call or write; returns nothing.
function requireReviewFindings(findings: Finding[], closeFindings: string[], newFindings: NewFinding[]): void {
	if (!Array.isArray(closeFindings) || closeFindings.some((id) => blankValue(id))) throw new Error(badShapeProblem("close_findings", "a list of non-empty IDs", closeFindings));
	if (new Set(closeFindings).size !== closeFindings.length) throw new Error("close_findings contains duplicate IDs");
	for (const id of closeFindings) if (!findings.some((finding) => finding.id === id)) throw new Error(`unknown finding ID ${id}`);
	if (!Array.isArray(newFindings)) throw new Error(badShapeProblem("new_findings", "a list of finding objects", newFindings));
	for (const [index, finding] of newFindings.entries()) {
		if (!isObject(finding) || Object.keys(finding).some((key) => !(NEW_FINDING_FIELDS as readonly string[]).includes(key)) || blankValue(finding.details) || blankValue(finding.rationale) || !FINDING_SEVERITIES.includes(finding.severity as Finding["severity"])) throw new Error(badShapeProblem(`new_findings[${index}]`, `an object with non-empty details and rationale, severity ${FINDING_SEVERITIES.join(", ")} and a required_checks list`, finding));
		if (!Array.isArray(finding.required_checks) || finding.required_checks.some((check: unknown) => blankValue(check))) throw new Error(badShapeProblem(`new_findings[${index}].required_checks`, "a list of non-empty strings", finding.required_checks));
	}
}

export async function submitReview(opts: ItemContext & {
	agentId: string;
	commitMessage: string;
	closeFindings: string[];
	newFindings: NewFinding[];
}): Promise<{ status: ItemStatus; failed_reviews: number; open_findings: Finding[]; ledger_commit: string | null; ledger_commit_note: string }> {
	const item = findItem(opts.ledger, opts.id, opts.ledgerPath);
	if (item.status !== "review") throw new Error(`item ${item.id} is ${item.status}; reviewer submit requires review`);
	assertClaim(item, { agentId: opts.agentId, role: "reviewer" });
	// The supplied message is used unchanged so the project's commit conventions apply. Checked here,
	// before the first Git call, so a rejected submission does not inspect or write the repository.
	if (blankValue(opts.commitMessage)) throw new Error("commit_message must be a non-empty string");
	requireWorkerBranch(opts, item);
	const findings = item.findings ?? [];
	requireReviewFindings(findings, opts.closeFindings, opts.newFindings);
	const iteration = item.failed_reviews ?? 0;
	const ids = new Set(findings.map((finding) => finding.id));
	const additions: Finding[] = opts.newFindings.map((finding) => {
		const id = nextFindingId(ids);
		ids.add(id);
		return { id, status: "open", ...finding, first_found_iteration: iteration };
	});
	const updated = [...findings.map((finding) => opts.closeFindings.includes(finding.id) ? { ...finding, status: "closed" as const } : finding), ...additions];
	const open = updated.filter((finding) => finding.status === "open");
	if (open.length && !Number.isSafeInteger(iteration + 1)) throw new Error("failed_reviews cannot be incremented safely");
	const tracked = await trackedLedger(opts);
	item.findings = updated;
	item.failed_reviews = open.length ? iteration + 1 : iteration;
	item.status = open.length ? "in-progress" : "done";
	delete item.assignment;
	await writeLedger(opts.ledgerPath, opts.ledger, `review ledger write failed; ${opts.ledgerPath} may be partially written, no commit attempted. Inspect and reconcile before retrying`);
	if (!tracked) return { status: item.status, failed_reviews: item.failed_reviews, open_findings: open, ledger_commit: null, ledger_commit_note: "Ledger is untracked, ignored, or outside a repository; written without a commit." };
	let commitAttempted = false;
	let commit = "";
	try {
		if (tracked.head !== "(unborn)") {
			const diff = await opts.exec("git", ["diff", "--quiet", "HEAD", "--", `:(literal)${tracked.path}`], tracked.root);
			if (diff.code !== 0 && diff.code !== 1) throw new Error(`cannot inspect ledger diff: ${diff.stderr || diff.stdout}`);
			if (diff.code === 0) return { status: item.status, failed_reviews: item.failed_reviews, open_findings: open, ledger_commit: null, ledger_commit_note: "Tracked ledger was written but already matches HEAD; no commit needed." };
		}
		commitAttempted = true;
		const result = await opts.exec("git", ["commit", "--only", "-m", opts.commitMessage, "--", `:(literal)${tracked.path}`], tracked.root);
		if (result.code !== 0) throw new Error(`git commit failed: ${result.stderr || result.stdout}`);
		const head = await opts.exec("git", ["rev-parse", "HEAD"], tracked.root);
		if (head.code !== 0 || !head.stdout.trim()) throw new Error(`cannot read new ledger HEAD: ${head.stderr || head.stdout}`);
		commit = head.stdout.trim();
		return { status: item.status, failed_reviews: item.failed_reviews, open_findings: open, ledger_commit: commit, ledger_commit_note: "Committed the entire tracked ledger file, including pre-existing edits; unrelated staged files were excluded." };
	} catch (error) {
		throw new Error(`review ledger was written at ${opts.ledgerPath}; ${commit ? `created commit ${commit}` : commitAttempted ? "a commit may have been created (result or HEAD uncertain)" : "no commit was attempted"}. Prior ledger HEAD ${tracked.head}. Do not retry blindly; inspect ledger, HEAD, and index and reconcile: ${errorMessage(error)}`, { cause: error });
	}
}
