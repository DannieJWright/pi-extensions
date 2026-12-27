// Feature ledger model: the vocabulary, the file shape, and the parse, check and serialize steps.
// This module owns every model definition once. The path, git and lifecycle modules and the tools in
// index.ts read these definitions and never re-declare them.

import { preview } from "../../lib/args.ts";
import { parseYaml, serializeYaml } from "../../lib/yaml.ts";
import { isObject } from "../../lib/objects.ts";

export const ITEM_ROUTES = ["ui"] as const;
export type ItemRoute = (typeof ITEM_ROUTES)[number];
export const STATUSES = ["todo", "in-progress", "review", "done"] as const;
export type ItemStatus = (typeof STATUSES)[number];
export const FINDING_STATUSES = ["open", "closed"] as const;
export const FINDING_SEVERITIES = ["blocker", "major", "minor", "nit"] as const;
// The fields a reviewer supplies for a new finding. The tool schema and the submit guard both read this list.
export const NEW_FINDING_FIELDS = ["details", "rationale", "severity", "required_checks"] as const;
export const ASSIGNMENT_ROLES = ["worker", "reviewer"] as const;
export const DEFAULT_MAX_FAILED_REVIEWS = 5;

// The delegate return contract vocabulary. This module owns these sets once; the skill documents state
// them once and its tests tie each documented value list back here.
export const RETURN_FIELDS = ["item_id", "outcome", "known_state", "tests", "commit", "warnings", "blocker"] as const;
export const OUTCOME_VALUES = ["submitted", "blocked", "failed"] as const;
// Sentinels name cases, so they are never members of a field's set. Their meaning is read per field.
export const SENTINELS = ["none", "unknown"] as const;
// Per-role known-state sets derived from STATUSES above: each role reports only what its own submit
// produces. unknown layers on top of a reported state instead of being a state, so it stays in SENTINELS.
export const WORKER_KNOWN_STATE = STATUSES.filter((status) => status === "review" || status === "done");
export const REVIEWER_KNOWN_STATE = STATUSES.filter((status) => status === "in-progress" || status === "done");

export interface Finding {
	id: string;
	status: (typeof FINDING_STATUSES)[number];
	details: string;
	rationale: string;
	severity: (typeof FINDING_SEVERITIES)[number];
	first_found_iteration: number;
	required_checks: string[];
}

export interface Assignment {
	id: string;
	role: (typeof ASSIGNMENT_ROLES)[number];
	agent_id: string;
	// The verify pass a worker's verify step saved: the HEAD it ran for and a fingerprint of the
	// working tree it covered. Cleared with the assignment.
	verified?: { head: string; fingerprint: string };
}

export interface LedgerItem {
	id: string;
	status: ItemStatus;
	goal: string;
	short_goal: string;
	workspace?: string;
	branch?: string;
	route?: ItemRoute;
	review?: boolean;
	max_failed_reviews?: number;
	failed_reviews?: number;
	assignment?: Assignment;
	findings?: Finding[];
	acceptance_criteria: string[];
	constraints: string[];
	validation_scripts?: string[];
	files: { in: string[]; out: string[] };
	tests: string[];
	limitations: string[];
	summary: string;
	commits: { start?: string; end?: string; expected?: string; submissions?: string[] };
}

export interface Ledger {
	description: string;
	workspace: string;
	branch: string;
	max_failed_reviews?: number;
	validation_scripts: string[];
	features: LedgerItem[];
}

// The allowed values named in a problem line come from the same array that defines the type, so adding a
// value to a vocabulary cannot leave an older message behind. Every path reaches this through parseLedger,
// so the wording matches for the same file.
export function allowedValues(values: readonly string[]): string {
	return values.join(", ");
}

// One emptiness rule serves the model gate: a value required non-empty is refused when it is not a string
// or is blank in whole or part. Presence stays optional for what an author leaves empty on a new item
// (goal, summary, limitations), so an absent value or an empty list is accepted while a blank entry inside
// a list is reported naming its field and index. Pi's argument validator counts characters only, so a
// schema minLength is a coarse guard and this rule decides.
export function blankValue(value: unknown): boolean {
	return !isNonBlank(value);
}

// The narrowing form of blankValue: a value that passes is a string with visible content.
export function isNonBlank(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

// A field that must be a plain value is shown as it was written, so a flow sequence such as
// [sub-repo-1] reads as a list and not as its joined text.
export function badValueProblem(at: string, value: unknown): string {
	return `${at} must be a non-empty string, got ${JSON.stringify(value)}`;
}

// A value that is not the shape its field expects names the field, the expected shape and a short preview of
// what arrived: the model gate reports one here, and Pi's argument validator keeps its own message for hard
// failures.
export function badShapeProblem(field: string, expected: string, value: unknown): string {
	return `${field} must be ${expected}, got ${preview(JSON.stringify(value) ?? String(value))}`;
}

export function problemTarget(n: number, id: string, field: string): string {
	return `features[${n}] (${id}): ${field}`;
}

function nonnegativeInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Resolve the configuration only. Invariant checking lives here in the model module, reached through
// checkParsed, and every tool runs that gate on the parsed file before doing any work, so this does not
// validate again: a second check would report the same field differently depending on which path ran first.
export function effectiveReviewConfig(ledger: Ledger, item: LedgerItem): { enabled: boolean; max_failed_reviews: number } {
	return { enabled: item.review ?? false, max_failed_reviews: item.max_failed_reviews ?? ledger.max_failed_reviews ?? DEFAULT_MAX_FAILED_REVIEWS };
}

function checkNonnegativeInteger(record: Record<string, unknown>, key: string, at: string, problems: string[]): void {
	if (key in record && !nonnegativeInteger(record[key])) problems.push(`${at} must be a nonnegative integer`);
}

type ProblemAt = (field: string) => string;

// The assignment of one raw item: a mapping with a claim id, agent, role matching the status, and for a worker an optional verify pass.
function validateAssignment(raw: Record<string, unknown>, at: ProblemAt, iteration: number, problems: string[]): void {
	if (!isObject(raw.assignment)) { problems.push(`${at("assignment")} must be a mapping`); return; }
	const assignment = raw.assignment;
	for (const key of ["id", "agent_id"]) {
		if (blankValue(assignment[key])) problems.push(`${at(`assignment.${key}`)} must be a non-empty string`);
	}
	if (!ASSIGNMENT_ROLES.includes(assignment.role as Assignment["role"])) { problems.push(`${at("assignment.role")} must be ${allowedValues(ASSIGNMENT_ROLES)}`); return; }
	if (assignment.id !== `${raw.id}-${iteration}-${assignment.role}`) problems.push(`${at("assignment.id")} does not match the feature, iteration, and role`);
	if ((assignment.role === "worker" && raw.status !== "in-progress") || (assignment.role === "reviewer" && raw.status !== "review")) problems.push(`${at("assignment.role")} is incompatible with status ${String(raw.status)}`);
	// The verify pass is worker-only: a reviewer assignment never carries it.
	if (!("verified" in assignment)) return;
	if (assignment.role === "reviewer") problems.push(`${at("assignment.verified")} is only allowed on a worker assignment`);
	else if (!isObject(assignment.verified)) problems.push(`${at("assignment.verified")} must be a mapping`);
	else for (const key of ["head", "fingerprint"]) {
		if (blankValue(assignment.verified[key])) problems.push(`${at(`assignment.verified.${key}`)} must be a non-empty string`);
	}
}

// One finding of a raw item. `ids` collects the finding ids seen so far so a duplicate is reported.
function validateFinding(finding: unknown, location: string, raw: Record<string, unknown>, at: ProblemAt, iteration: number, ids: Set<string>, problems: string[]): void {
	if (!isObject(finding)) { problems.push(`${at(location)} must be a mapping`); return; }
	for (const key of ["id", "details", "rationale"]) {
		if (blankValue(finding[key])) problems.push(`${at(`${location}.${key}`)} must be a non-empty string`);
	}
	if (isNonBlank(finding.id)) {
		if (ids.has(finding.id)) problems.push(`${at(`${location}.id`)} is a duplicate`);
		ids.add(finding.id);
	}
	if (!FINDING_STATUSES.includes(finding.status as Finding["status"])) problems.push(`${at(`${location}.status`)} must be ${allowedValues(FINDING_STATUSES)}`);
	if (!FINDING_SEVERITIES.includes(finding.severity as Finding["severity"])) problems.push(`${at(`${location}.severity`)} must be ${allowedValues(FINDING_SEVERITIES)}`);
	if (!nonnegativeInteger(finding.first_found_iteration)) problems.push(`${at(`${location}.first_found_iteration`)} must be a nonnegative integer`);
	else if (finding.first_found_iteration > iteration) problems.push(`${at(`${location}.first_found_iteration`)} exceeds failed_reviews`);
	if (!Array.isArray(finding.required_checks)) problems.push(`${at(`${location}.required_checks`)} must be a list of non-empty strings`);
	else for (const [i, check] of finding.required_checks.entries()) if (blankValue(check)) problems.push(`${at(`${location}.required_checks[${i}]`)} must be a non-empty string`);
	if (raw.status === "done" && finding.status === "open") problems.push(`${at(location)} cannot be open when done`);
}

// The findings list of one raw item.
function validateFindings(raw: Record<string, unknown>, at: ProblemAt, iteration: number, problems: string[]): void {
	if (!Array.isArray(raw.findings)) { problems.push(`${at("findings")} must be a list`); return; }
	const ids = new Set<string>();
	if (raw.status === "todo" && raw.findings.length > 0) problems.push(`${at("findings")} must be empty for todo`);
	for (const [i, finding] of raw.findings.entries()) validateFinding(finding, `findings[${i}]`, raw, at, iteration, ids, problems);
}

// The review fields of one raw item, in the order the problems are reported.
function validateReviewItem(raw: Record<string, unknown>, index: number, problems: string[]): void {
	const at: ProblemAt = (field) => problemTarget(index, String(raw.id ?? ""), field);
	if ("review" in raw && typeof raw.review !== "boolean") problems.push(`${at("review")} must be a boolean`);
	checkNonnegativeInteger(raw, "max_failed_reviews", at("max_failed_reviews"), problems);
	checkNonnegativeInteger(raw, "failed_reviews", at("failed_reviews"), problems);
	const iteration = nonnegativeInteger(raw.failed_reviews) ? raw.failed_reviews : 0;
	if (raw.status === "review" && raw.review !== true) problems.push(`${at("status")} review requires review enabled`);
	if (raw.status === "todo" && iteration > 0) problems.push(`${at("failed_reviews")} must be zero for todo`);
	if ("assignment" in raw) validateAssignment(raw, at, iteration, problems);
	if ("findings" in raw) validateFindings(raw, at, iteration, problems);
	if (isObject(raw.commits) && "submissions" in raw.commits) {
		if (!Array.isArray(raw.commits.submissions)) problems.push(`${at("commits.submissions")} must be a list of non-empty strings`);
		else for (const [i, commit] of raw.commits.submissions.entries()) if (blankValue(commit)) problems.push(`${at(`commits.submissions[${i}]`)} must be a non-empty string`);
	}
}

// Validate the raw document before projecting it into typed model values. Invalid review data is
// retained for diagnostics, never normalized into an apparently valid default.
function validateReviewFields(ledger: Record<string, unknown>, problems: string[]): void {
	checkNonnegativeInteger(ledger, "max_failed_reviews", "ledger.max_failed_reviews", problems);
	if (!Array.isArray(ledger.features)) return;
	for (const [index, raw] of ledger.features.entries()) if (isObject(raw)) validateReviewItem(raw, index, problems);
}

export type ParsedLedger = { ledger: Ledger | null; problems: string[]; indexes: number[] };

export function parseLedger(text: string): ParsedLedger {
	const problems: string[] = [];
	const indexes: number[] = [];
	const { ledger } = parseYaml(text);
	if (!isObject(ledger)) return { ledger: null, problems: ["no ledger block"], indexes };
	// The allow-list check for keys nothing can keep. Both levels share one phrase, `unknown field X`, so a
	// consumer matching its own parsing sees the same shape for the same kind of mistake. Only these two levels
	// are checked; keys inside sub-shapes such as files, commits, findings and assignment are left to their own
	// field rules, and the documentation states item and ledger level only.
	for (const key of Object.keys(ledger)) {
		if (!LEDGER_KEYS.includes(key)) problems.push(`ledger: unknown field ${key}`);
	}
	validateReviewFields(ledger, problems);
	if (!Array.isArray(ledger.features)) problems.push("ledger.features is not a list");
	const features: unknown[] = Array.isArray(ledger.features) ? ledger.features : [];
	const items: LedgerItem[] = [];
	for (const [n, feature] of features.entries()) {
		if (!isObject(feature)) { problems.push(`features[${n}] is not an item`); continue; }
		const id = feature.id;
		if (!isNonBlank(id)) { problems.push(`features[${n}]: missing id`); continue; }
		// One index per parsed item, so indexes[i] is the file position of features[i].
		// An item skipped here is not in the parsed list, so it must not be in indexes.
		indexes.push(n);
		items.push(parseItem(feature, n, id, problems));
	}
	return {
		ledger: {
			description: typeof ledger.description === "string" ? ledger.description : "",
			workspace: typeof ledger.workspace === "string" ? ledger.workspace : "",
			branch: typeof ledger.branch === "string" ? ledger.branch : "",
			...("max_failed_reviews" in ledger ? { max_failed_reviews: ledger.max_failed_reviews as number } : {}),
			validation_scripts: list(ledger.validation_scripts, "ledger.validation_scripts", problems),
			features: items,
		},
		problems,
		indexes,
	};
}

// The one lookup for an item's route, so the report and the projection cannot disagree about what is allowed.
function itemRoute(item: Record<string, unknown>): ItemRoute | undefined {
	return item.route === undefined ? undefined : ITEM_ROUTES.find((value) => value === item.route);
}

// The problems of one raw item's own fields: unknown keys, status, goal, workspace, branch, route and commit types.
// An item is reported against the same list serializeLedger writes, so a misspelled field cannot pass
// the gate and then lose its content on the next write.
function reportItemProblems(item: Record<string, unknown>, n: number, id: string, problems: string[]): void {
	const at = (field: string) => problemTarget(n, id, field);
	for (const key of Object.keys(item)) {
		if (!ITEM_KEYS.includes(key)) problems.push(at(`unknown field ${key}`));
	}
	if (!STATUSES.includes(item.status as ItemStatus)) problems.push(`features[${n}] (${id}): status must be ${allowedValues(STATUSES)}, got ${String(item.status)}`);
	if (blankValue(item.short_goal)) problems.push(`features[${n}] (${id}): missing short_goal`);
	// A workspace or branch that is not a plain value is reported, not dropped: a typo would otherwise
	// make the item fall back to the session root with no problem line.
	if (item.workspace !== undefined && blankValue(item.workspace)) problems.push(badValueProblem(at("workspace"), item.workspace));
	if (item.branch !== undefined && blankValue(item.branch)) problems.push(badValueProblem(at("branch"), item.branch));
	if (item.route !== undefined && itemRoute(item) === undefined) problems.push(`${at("route")} must be ${allowedValues(ITEM_ROUTES)}, got ${String(item.route)}`);
	// Commit values are checked by type here rather than coerced later: String() turned a YAML integer,
	// boolean, or flow sequence into text that passed the gate and only failed inside a git call. Absent
	// and null stay allowed because writing-flow requires leaving commits empty on a new item, and a present
	// non-string is reported as written, not dropped, the same rule as workspace and branch. No format
	// pattern is applied, so nothing here depends on git; tools own these fields. Submissions has its own
	// list rule above.
	const commits = isObject(item.commits) ? item.commits : {};
	for (const [key, value] of Object.entries(commits)) {
		if (value === null || value === undefined || key === "submissions") continue;
		if (typeof value !== "string") problems.push(badShapeProblem(at(`commits.${key}`), "a string", value));
	}
}

// One feature as a typed item. Every field problem is reported against the item's position and id, and
// the item is still projected so the other fields can be checked in the same pass.
function parseItem(item: Record<string, unknown>, n: number, id: string, problems: string[]): LedgerItem {
	reportItemProblems(item, n, id, problems);
	const at = (field: string) => problemTarget(n, id, field);
	const route = itemRoute(item);
	const commits = isObject(item.commits) ? item.commits : {};
	const files = isObject(item.files) ? item.files : {};
	return {
		id,
		status: (STATUSES.includes(item.status as ItemStatus) ? item.status : "todo") as ItemStatus,
		goal: typeof item.goal === "string" ? item.goal : "",
		short_goal: typeof item.short_goal === "string" ? item.short_goal : "",
		...(!blankValue(item.workspace) ? { workspace: item.workspace as string } : {}),
		...(!blankValue(item.branch) ? { branch: item.branch as string } : {}),
		...(route !== undefined ? { route } : {}),
		...Object.fromEntries(["review", "max_failed_reviews", "failed_reviews", "assignment", "findings"].filter((key) => key in item).map((key) => [key, item[key]])),
		acceptance_criteria: list(item.acceptance_criteria, at("acceptance_criteria"), problems),
		constraints: list(item.constraints, at("constraints"), problems),
		...(Array.isArray(item.validation_scripts) ? { validation_scripts: list(item.validation_scripts, at("validation_scripts"), problems) } : {}),
		files: { in: list(files.in, at("files.in"), problems), out: list(files.out, at("files.out"), problems) },
		tests: list(item.tests, at("tests"), problems),
		limitations: list(item.limitations, at("limitations"), problems),
		summary: typeof item.summary === "string" ? item.summary : "",
		// A null or undefined commit is dropped, not kept: serializeLedger writes nothing for it, so a
		// value parse kept would never come back through the round-trip. Every other value is kept exactly as
		// written, which is what the check above reports against, so nothing here turns a shape into text.
		commits: Object.fromEntries(
			Object.entries(commits).filter(([, value]) => value !== null && value !== undefined),
		) as LedgerItem["commits"],
	};
}

// An absent value or an empty list is accepted here: a new item may leave these lists empty. A blank entry
// inside one is reported naming its field and index through the same rule as everywhere else.
function list(value: unknown, field: string, problems: string[]): string[] {
	if (!Array.isArray(value)) return [];
	return value.map((entry, index) => {
		if (typeof entry === "string") {
			if (blankValue(entry)) problems.push(`${field}[${index}] must be a non-empty string`);
			return entry;
		}
		// A bullet such as "- Read-only: the tool never writes the ledger." parses as a mapping,
		// so it reaches a reader as [object Object]. Writers must quote such a line.
		problems.push(`${field}[${index}] is not a string (a bullet that starts with "key: value" reads as a mapping)`);
		return String(entry);
	});
}

// The check: parseLedger problems plus duplicate id detection. One flat problem list,
// no severity levels. Every tool call runs through this check before any work, reads
// included, so every reader reports the same lines for the same file, duplicates included.
// The location line is added by the caller (the CLI or the tool), not here, so both
// share this core. Problem lines name the position in the file, taken from the indexes
// parseLedger returns, so a skipped item does not shift the numbering.

export function checkLedger(text: string): string[] {
	return checkParsed(parseLedger(text));
}

// Split so the tool wrapper parses once and can read the items for the checks it runs itself.
export function checkParsed(parsed: ParsedLedger): string[] {
	const { ledger, indexes } = parsed;
	const problems = [...parsed.problems];
	if (!ledger) return problems;
	const seen = new Set<string>();
	for (const [i, item] of ledger.features.entries()) {
		if (item.id === "") continue;
		if (seen.has(item.id)) problems.push(`features[${indexes[i]}] (${item.id}): duplicate id`);
		else seen.add(item.id);
	}
	return problems;
}

// One key list per level, read by both the serializer and the allow-list check in parseLedger, so the two
// cannot drift apart. A key outside these lists is not stored anywhere, so writing the file back drops it:
// that is why an unknown key is reported as a problem instead of being accepted silently.
const ITEM_KEYS = ["id", "status", "goal", "short_goal", "workspace", "branch", "route", "review", "max_failed_reviews", "failed_reviews", "assignment", "findings", "acceptance_criteria", "constraints", "validation_scripts", "files", "tests", "limitations", "summary", "commits"];
const LEDGER_KEYS = ["description", "workspace", "branch", "max_failed_reviews", "validation_scripts", "features"];

// No invariant check here. Every write path reaches this from a model the shared gate already accepted,
// so re-checking at the last step would be the same rule stated twice with different wording.
export function serializeLedger(ledger: Ledger): string {
	const itemRecords = ledger.features.map((item) => {
		const fields: Record<string, unknown> = { ...item };
		const record: Record<string, unknown> = {};
		for (const key of ITEM_KEYS) {
			const value = fields[key];
			if (value === undefined) continue;
			record[key] = value;
		}
		return record;
	});
	const values: Record<string, unknown> = { ...ledger };
	const ordered: Record<string, unknown> = {};
	for (const key of LEDGER_KEYS) {
		if (values[key] === undefined) continue;
		ordered[key] = key === "features" ? itemRecords : values[key];
	}
	return serializeYaml({ ledger: ordered });
}

// The item a write step acts on. Both the tool wrapper and the write steps use this, so the
// message is the same from either side.
export function findItem(ledger: Ledger, id: string, path: string): LedgerItem {
	const item = ledger.features.find((feature) => feature.id === id);
	if (!item) throw new Error(`no item ${id} in ${path}`);
	return item;
}
