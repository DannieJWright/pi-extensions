#!/usr/bin/env node
// Pi extension for the feature-ledger workflow. The workflow lives in
// skills/feature-ledger/SKILL.md; these tools cover the steps an agent cannot
// do reliably by hand: reading where a feature stands, the status transition, and
// the validation-gated commit. Read operations never write.
// Core logic is in model.ts (ledger file model), paths.ts, git.ts and lifecycle.ts, so it is testable without a Pi session.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { toolSchema } from "../../lib/schema.ts";
import { prepareJsonArguments } from "../../lib/args.ts";
import { allowedValues, badShapeProblem, blankValue, checkParsed, FINDING_SEVERITIES, findItem, NEW_FINDING_FIELDS, parseLedger, type Ledger, type LedgerItem, type ParsedLedger } from "./model.ts";
import { resolveLedgerPath, resolveWorkspace } from "./paths.ts";
import { checkFilesystem } from "./filesystem-check.ts";
import { resolveRepoRoot, type Exec, type ExecResult } from "./git.ts";
import { orchestrateList, orchestrateNext, readAssignment, releaseClaim, reviewConfigFor, startWork, submitWork, startReview, submitReview, verifyWork, type ItemContext, type NewFinding } from "./lifecycle.ts";
import { toolError, toolReply, type ToolReply } from "../../lib/tool-reply.ts";

// The same path argument on every tool. It is never required: without it the path comes
// from the resolution order.
const PATH_DESCRIPTION = "Ledger file. Without it the path is resolved in order: PI_LEDGER_PATH, then the first line of plan/ledger.path in the session root, then plan/ledger.yaml. Any extension is accepted; a relative path resolves against the session root.";
const PATH_PROPERTY = { type: "string", description: PATH_DESCRIPTION };

// The string every id, agent, token and message argument takes: present and not empty.
const nonEmptyString = () => ({ type: "string", minLength: 1 });

// Action names belong to the tools, not to the model, so they stay here: one list per tool, read by both
// the schema and the guard at call time, so an action is named once per tool. Vocabularies the model owns,
// such as finding severity below, are referenced through the exported arrays in model.ts rather than copied.
const ORCHESTRATE_ACTIONS = ["list", "next"] as const;
const WORK_ACTIONS = ["start", "verify", "submit"] as const;
const REVIEW_ACTIONS = ["start", "submit"] as const;
const [ORCHESTRATE_LIST, ORCHESTRATE_NEXT] = ORCHESTRATE_ACTIONS;
const [WORK_START, WORK_VERIFY, WORK_SUBMIT] = WORK_ACTIONS;
const [REVIEW_START, REVIEW_SUBMIT] = REVIEW_ACTIONS;

// The argument shapes the schemas below accept, one type per tool. A call is validated against the schema before
// it reaches a handler; the handlers still run requireArguments, which is the guard for presence and emptiness.
type PathArgument = { path?: string };
type GetParams = PathArgument & { id: string };
type CheckParams = PathArgument;
type OrchestrateParams = PathArgument & { action: typeof ORCHESTRATE_LIST | typeof ORCHESTRATE_NEXT };
type ReleaseClaimParams = PathArgument & { id: string };
type WorkParams = PathArgument & ({ action: typeof WORK_START; id: string } | { action: typeof WORK_VERIFY; id: string } | { action: typeof WORK_SUBMIT; id: string; commit_message: string; summary: string; limitations?: string[]; empty_commit?: boolean });
type ReviewParams = PathArgument & ({ action: typeof REVIEW_START; id: string } | { action: typeof REVIEW_SUBMIT; id: string; commit_message: string; close_findings?: string[]; new_findings?: NewFinding[] });

const GET_PARAMS = toolSchema<GetParams>({
	type: "object", properties: { id: nonEmptyString(), path: PATH_PROPERTY },
	required: ["id"], additionalProperties: false,
});

const ORCHESTRATE_PARAMS = toolSchema<OrchestrateParams>({
	anyOf: [ORCHESTRATE_LIST, ORCHESTRATE_NEXT].map((action) => ({ type: "object", properties: { action: { const: action }, path: PATH_PROPERTY }, required: ["action"], additionalProperties: false })),
});

const RELEASE_CLAIM_PARAMS = toolSchema<ReleaseClaimParams>({
	type: "object",
	properties: { id: nonEmptyString(), path: PATH_PROPERTY },
	required: ["id"],
	additionalProperties: false,
});

const CHECK_PARAMS = toolSchema<CheckParams>({
	type: "object",
	properties: { path: PATH_PROPERTY },
	required: [],
	additionalProperties: false,
});

const WORK_PARAMS = toolSchema<WorkParams>({
	anyOf: [
		{
			type: "object",
			properties: { action: { const: WORK_START }, id: nonEmptyString(), path: PATH_PROPERTY },
			required: ["action", "id"], additionalProperties: false,
		},
		{
			type: "object",
			properties: { action: { const: WORK_VERIFY }, id: nonEmptyString(), path: PATH_PROPERTY },
			required: ["action", "id"], additionalProperties: false,
		},
		{
			type: "object",
			properties: { action: { const: WORK_SUBMIT }, id: nonEmptyString(), commit_message: nonEmptyString(), summary: nonEmptyString(), limitations: { type: "array", items: nonEmptyString() }, empty_commit: { type: "boolean" }, path: PATH_PROPERTY },
			required: ["action", "id", "commit_message", "summary"], additionalProperties: false,
		},
	],
});

const REVIEW_PARAMS = toolSchema<ReviewParams>({
	anyOf: [
		{
			type: "object",
			properties: { action: { const: REVIEW_START }, id: nonEmptyString(), path: PATH_PROPERTY },
			required: ["action", "id"], additionalProperties: false,
		},
		{
			type: "object",
			properties: {
				action: { const: REVIEW_SUBMIT }, id: nonEmptyString(), commit_message: nonEmptyString(), path: PATH_PROPERTY,
				close_findings: { type: "array", items: nonEmptyString() },
				// The allowed severities are the model's list, so a schema cannot accept a value the shared gate
				// would reject, and the two lists cannot drift apart.
				new_findings: { type: "array", items: { type: "object", properties: { details: nonEmptyString(), rationale: nonEmptyString(), severity: { enum: [...FINDING_SEVERITIES] }, required_checks: { type: "array", items: nonEmptyString() } }, required: [...NEW_FINDING_FIELDS], additionalProperties: false } },
			},
			required: ["action", "id", "commit_message"], additionalProperties: false,
		},
	],
});

const POINTER_FILE = join("plan", "ledger.path");
const DEFAULT_LEDGER = "plan/ledger.yaml";

// The pointer file is read at call time: one line, one path. A missing or unreadable file
// contributes nothing to the resolution order.
async function readPointer(cwd: string): Promise<string> {
	try {
		const text = await readFile(join(cwd, POINTER_FILE), "utf8");
		return text.split("\n")[0]?.trim() ?? "";
	} catch {
		return "";
	}
}

async function resolvePath(ctx: ExtensionContext, explicit?: string): Promise<string> {
	return resolveLedgerPath(ctx.cwd, { explicit, env: process.env.PI_LEDGER_PATH, pointer: await readPointer(ctx.cwd), default: DEFAULT_LEDGER });
}

// Every tool reports a failure the same way: the tool name, then the message, as an error result. The body
// returns its own result and may throw; nothing else about the result shape is decided here.
async function runTool(name: string, body: () => Promise<ToolReply>): Promise<ToolReply> {
	try {
		return await body();
	} catch (error) {
		return toolError(name, error);
	}
}

// The reply every tool that returns data builds: the result as indented JSON text.
function jsonReply(result: unknown): ToolReply {
	return toolReply(JSON.stringify(result, null, 2));
}

type GateResult = { path: string; parsed: ParsedLedger; problems: string[] };

// One validation entry point for every action, reads included. Every tool resolves the path, reads
// once and runs the model check here before doing any work, so no tool accepts a file another would
// reject. A tool that acts on an item reports the gate as an error; only ledger_check reports it as
// data. Both use these lines unchanged, so the wording matches for the same file. Filesystem and git
// checks stay in ledger_check because they need the filesystem, and a read path never writes.
async function validateLedger(ctx: ExtensionContext, explicit?: string): Promise<GateResult> {
	const path = await resolvePath(ctx, explicit);
	const parsed = parseLedger(await readFile(path, "utf8"));
	return { path, parsed, problems: checkParsed(parsed) };
}

// A file with no model always contributes at least the "no ledger block" line, so this never hands
// back an absent model.
function requireValid(gate: GateResult): Ledger {
	if (gate.problems.length) throw new Error(`invalid ledger: ${gate.problems.join("; ")}`);
	return gate.parsed.ledger!;
}

// The branch of a tool's schema a call must match: the anyOf branch whose `action` const equals the call's action, or the schema
// itself for a tool without actions. Its `required` and `properties` are the one list of required and allowed arguments.
type SchemaBranch = { required?: string[]; properties: Record<string, { const?: unknown }> };

function requireArguments(schema: object, params: Record<string, unknown>): void {
	const { anyOf, ...whole } = schema as SchemaBranch & { anyOf?: SchemaBranch[] };
	// An action is checked against the list the schema is built from before this runs, so a branch is always found.
	const branch = anyOf ? anyOf.find((candidate) => candidate.properties.action?.const === params.action)! : whole;
	const required = branch.required ?? [];
	const allowed = Object.keys(branch.properties);
	const missing = required.filter((field) => params[field] === undefined || params[field] === "");
	if (missing.length) throw new Error(missing.map((field) => `${field}: missing`).join(", "));
	for (const key of Object.keys(params)) if (!allowed.includes(key)) throw new Error(`${key}: not allowed for this action`);
	// Every argument takes the shared emptiness rule, except `path`, which keeps its own branch: firstNonEmpty
	// treats an empty string as absent, so an explicit empty path selects the documented resolution order
	// (PI_LEDGER_PATH, then the first line of plan/ledger.path, then plan/ledger.yaml). For path check only
	// that the value is a string; do not refuse an empty one.
	for (const key of [...required, "path"]) {
		if (params[key] === undefined) continue;
		const refused = key === "path" ? typeof params[key] !== "string" : blankValue(params[key]);
		if (refused) throw new Error(`${key}: must be a non-empty string`);
	}
	requireOptionalArguments(params);
}

// The optional arguments that carry their own shape: empty_commit is a boolean, limitations a list of non-empty strings.
function requireOptionalArguments(params: Record<string, unknown>): void {
	if (params.empty_commit !== undefined && typeof params.empty_commit !== "boolean") throw new Error("empty_commit: must be a boolean");
	if (params.limitations === undefined) return;
	if (!Array.isArray(params.limitations)) throw new Error(badShapeProblem("limitations", "a list of strings", params.limitations));
	for (const [i, value] of params.limitations.entries()) if (blankValue(value)) throw new Error(`limitations[${i}]: must be a non-empty string`);
}

// The skeleton every ledger tool that acts on a validated ledger shares: report a failure as an error result, refuse an unknown
// action, check the arguments against the schema, then validate the ledger before the body runs.
function runLedgerTool(name: string, schema: object, actions: readonly string[] | undefined, ctx: ExtensionContext, params: PathArgument & { action?: string }, body: (gate: GateResult, ledger: Ledger) => Promise<ToolReply>): Promise<ToolReply> {
	return runTool(name, async () => {
		if (actions && !actions.includes(params.action as string)) throw new Error(`action must be ${allowedValues(actions)}`);
		requireArguments(schema, params);
		const gate = await validateLedger(ctx, params.path);
		return body(gate, requireValid(gate));
	});
}

// A claim is tied to the session that makes the call. The session ID comes from the tool context, not from
// an argument or an environment variable: a foreground subagent runs inside its parent's process, so the
// environment cannot tell the two apart. A missing or blank ID is refused before anything is written.
function callerSessionId(ctx: ExtensionContext): string {
	const sessionId: unknown = ctx.sessionManager.getSessionId();
	if (typeof sessionId !== "string" || blankValue(sessionId)) throw new Error("the calling session has no session ID; a claim cannot be tied to it");
	return sessionId;
}

async function readBranch(exec: Exec, repoRoot: string): Promise<string> {
	// symbolic-ref gives the real branch name before the first commit; rev-parse gives HEAD there.
	// Keep rev-parse as the fallback for a detached HEAD, where symbolic-ref fails.
	const symbolic = await exec("git", ["symbolic-ref", "--short", "HEAD"], repoRoot);
	const branch = symbolic.stdout.trim() || (await exec("git", ["rev-parse", "--abbrev-ref", "HEAD"], repoRoot)).stdout.trim();
	if (!branch) throw new Error("cannot read the current branch");
	return branch;
}

// The workspace, repository and actual branch an item works in. Only the write steps need a
// repository; the read tools never resolve one.
async function itemContext(exec: Exec, ctx: ExtensionContext, ledgerPath: string, ledger: Ledger, item: LedgerItem): Promise<ItemContext> {
	const workspace = resolveWorkspace(ctx.cwd, item, ledger.workspace);
	const repoRoot = await resolveRepoRoot(workspace, exec);
	if (!repoRoot) throw new Error(`no git repository at ${workspace}`);
	return { cwd: ctx.cwd, ledgerPath, ledger, workspace, repoRoot, branch: await readBranch(exec, repoRoot), id: item.id, exec };
}

// The ledger_work body: start, verify or submit the item the call names.
async function workTool(exec: Exec, ctx: ExtensionContext, params: WorkParams, gate: GateResult, ledger: Ledger): Promise<ToolReply> {
	const sessionId = callerSessionId(ctx);
	const item = findItem(ledger, params.id, gate.path);
	const opts = await itemContext(exec, ctx, gate.path, ledger, item);
	if (params.action === WORK_START) return jsonReply(await startWork({ ...opts, agentId: sessionId, artifactDir: process.env.TMPDIR || undefined }));
	if (params.action === WORK_VERIFY) {
		const result = await verifyWork({ ...opts, agentId: sessionId, logDir: process.env.TMPDIR || undefined });
		if (result.rejected) return toolError("ledger_work", `rejected by ${result.script} (exit ${result.exit}); claim retained\nFull output: ${result.logPath}\nLast output:\n${result.lastOutput}`);
		return jsonReply({ scripts: result.scripts, head: result.head, log_path: result.logPath });
	}
	const result = await submitWork({ ...opts, agentId: sessionId, commitMessage: params.commit_message, summary: params.summary, limitations: params.limitations ?? [], emptyCommit: params.empty_commit });
	const warning = result.outOfRepo.length ? `\nwarning: changes outside ${opts.workspace} are not committed:\n${result.outOfRepo.map((file) => `- ${file}`).join("\n")}` : "";
	return { content: [{ type: "text", text: `ledger_work: ${params.id} is ${item.status} (commit ${result.commit})\nfiles.out:\n${result.filesOut.map((file) => `- ${file}`).join("\n")}${warning}` }], details: {} };
}

// The ledger_review body: start a reviewer claim or submit the review.
async function reviewTool(exec: Exec, ctx: ExtensionContext, params: ReviewParams, gate: GateResult, ledger: Ledger): Promise<ToolReply> {
	const sessionId = callerSessionId(ctx);
	const item = findItem(ledger, params.id, gate.path);
	const opts = await itemContext(exec, ctx, gate.path, ledger, item);
	if (params.action === REVIEW_START) return jsonReply(await startReview({ ...opts, agentId: sessionId, artifactDir: process.env.TMPDIR || undefined }));
	return jsonReply(await submitReview({ ...opts, agentId: sessionId, commitMessage: params.commit_message, closeFindings: params.close_findings === undefined ? [] : params.close_findings, newFindings: params.new_findings === undefined ? [] : params.new_findings }));
}

// The ledger_check body. The same core every other tool runs; its lines are reported as data, not thrown. Filesystem and
// git findings are added after it; a warning is reported and does not fail the check, so only problems set ok and isError.
async function checkTool(exec: Exec, ctx: ExtensionContext, path: string | undefined): Promise<ToolReply> {
	const gate = await validateLedger(ctx, path);
	const found = await checkFilesystem(gate.parsed, { cwd: ctx.cwd, exec });
	const problems = [...gate.problems, ...found.problems];
	const result = { path: gate.path, ok: problems.length === 0, problems, warnings: found.warnings };
	return { ...jsonReply(result), isError: problems.length > 0 };
}

/** The part of the Pi API this extension uses, so a test can supply a small fake. */
export type LedgerHost = { exec(command: string, args: string[], options: { cwd: string }): Promise<ExecResult>; registerTool: ExtensionAPI["registerTool"] };

export default function featureLedger(pi: LedgerHost): void {
	const exec: Exec = async (command, args, cwd): Promise<ExecResult> => {
		const result = await pi.exec(command, args, { cwd });
		return { code: result.code ?? 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
	};

	pi.registerTool({
		name: "ledger_get_feature",
		label: "Ledger feature",
		description: `Read the full feature, assignment, findings, commits and effective review configuration. ${PATH_DESCRIPTION}`,
		parameters: GET_PARAMS,
		prepareArguments: (args) => prepareJsonArguments(GET_PARAMS, args),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			return runLedgerTool("ledger_get_feature", GET_PARAMS, undefined, ctx, params, async (gate, ledger) => {
				const item = findItem(ledger, params.id, gate.path);
				// The read view narrows the assignment so a stored verify fingerprint never reaches a reader.
				return jsonReply({ item: { ...item, assignment: readAssignment(item.assignment) }, config: reviewConfigFor(ledger, item), workspace: resolveWorkspace(ctx.cwd, item, ledger.workspace) });
			});
		},
	});

	pi.registerTool({
		name: "ledger_orchestrate",
		label: "Ledger orchestration",
		description: `Read-only. List in file order, or select the next eligible item (its result includes a copy of the item's acceptance_criteria). It never writes the ledger. Claims do not protect against concurrent writers. ${PATH_DESCRIPTION}`,
		parameters: ORCHESTRATE_PARAMS,
		prepareArguments: (args) => prepareJsonArguments(ORCHESTRATE_PARAMS, args),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			return runLedgerTool("ledger_orchestrate", ORCHESTRATE_PARAMS, ORCHESTRATE_ACTIONS, ctx, params, async (_gate, ledger) => jsonReply(params.action === ORCHESTRATE_LIST ? orchestrateList(ledger) : orchestrateNext(ledger)));
		},
	});

	pi.registerTool({
		name: "ledger_release_claim",
		label: "Ledger release claim",
		description: `Release a stopped run's claim by item id: it clears the item's assignment and changes nothing else (status and all other fields stay). Only the orchestrator (the parent session) calls this, after it has established that the run stopped. It writes the ledger file. ${PATH_DESCRIPTION} The ledger is validated first, as for the other ledger tools.`,
		parameters: RELEASE_CLAIM_PARAMS,
		prepareArguments: (args) => prepareJsonArguments(RELEASE_CLAIM_PARAMS, args),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			return runLedgerTool("ledger_release_claim", RELEASE_CLAIM_PARAMS, undefined, ctx, params, async (gate, ledger) =>
				jsonReply({ item: await releaseClaim({ ledger, ledgerPath: gate.path, id: params.id }) }));
		},
	});

	pi.registerTool({
		name: "ledger_check",
		label: "Ledger check",
		description: "Validate a ledger file. Reports parse problems plus one line per duplicate id. Read-only: it never writes the ledger. Output is JSON { path, ok, problems, warnings }; ok is true when there are no problems, and isError is set only when problems exist. A warning does not make the check fail. The ledger path is resolved in order: an optional path argument, then PI_LEDGER_PATH, then plan/ledger.path in the session root, then plan/ledger.yaml. Any extension is accepted. It reports a workspace that does not exist or is not inside a git repository, and a goal that names a plan file that does not exist, as problems. A files.in entry that does not exist yet is a warning, not a problem: an author may name a file an earlier step will create. Plan references resolve against the session root.",
		parameters: CHECK_PARAMS,
		prepareArguments: (args) => prepareJsonArguments(CHECK_PARAMS, args),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			return runTool("ledger_check", () => checkTool(exec, ctx, params.path));
		},
	});

	pi.registerTool({
		name: "ledger_work",
		label: "Ledger work",
		description: `Start, verify and submit worker work; the worker flow is start, then verify, then submit. Start claims a todo or eligible in-progress item for the calling session and returns full item, effective config, pending findings and implementation/ledger diff views; the failed-review limit blocks start only. Verify runs the validation scripts for a claimed in-progress item and, on a pass, records the pass in the assignment; on a failure it clears any earlier pass, keeps the claim and reports the failing script, exit code and log path. Submit requires the same session ID and a fresh verify pass (HEAD and working-tree fingerprint must match); it does not run validations. empty_commit is only for an explained review fix. Claims fence stale sequential runs, not concurrent writers. The four patch previews share one 4 KiB budget per response; each oversized view writes its full patch to an artifact, and once the allowance is used up the result gives files and stat with a note pointing at the artifacts. ${PATH_DESCRIPTION}`,
		parameters: WORK_PARAMS,
		prepareArguments: (args) => prepareJsonArguments(WORK_PARAMS, args),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			return runLedgerTool("ledger_work", WORK_PARAMS, WORK_ACTIONS, ctx, params, (gate, ledger) => workTool(exec, ctx, params, gate, ledger));
		},
	});

	pi.registerTool({
		name: "ledger_review",
		label: "Ledger review",
		description: `Start or submit a reviewer claim. Start claims a review item for the calling session. Submit requires the same ID, path, and session ID plus a non-empty commit_message, which is used verbatim for the ledger commit. Submit closes finding IDs and adds findings; any open finding fails review. A tracked ledger is committed in its own repository in full, including pre-existing ledger edits, without other staged files. Untracked, ignored, or outside-repository ledgers are written without a commit. Claims fence stale sequential runs, not concurrent writers. ${PATH_DESCRIPTION}`,
		parameters: REVIEW_PARAMS,
		prepareArguments: (args) => prepareJsonArguments(REVIEW_PARAMS, args),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			return runLedgerTool("ledger_review", REVIEW_PARAMS, REVIEW_ACTIONS, ctx, params, (gate, ledger) => reviewTool(exec, ctx, params, gate, ledger));
		},
	});
}
