// Config file discovery and parsing, the built-in scoring defaults, the scoring engines for provider model rows and complexity entries, the fill-order resolution that turns a scored candidate into dispatch values, and the thinking vocabulary for agent-orchestration.
// This module is the single fallback source for the weights: a consumer config's `scoring` block deep-merges
// over it, and any key it leaves out takes the value here. The skill's resources files state the same numbers,
// and a test asserts they are equal. Nothing here reads os.homedir() or process.env directly; index.ts and
// check.ts supply { cwd, home, env } once, at the edge.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseYaml } from "../../lib/yaml.ts";

/** Built-in scoring defaults. Total per candidate is clamped at 1.0; threshold comparison is inclusive (>=). */
export const QUERY_SCORES = {
	threshold: 0.3,
	result_cap: 3,
	provider: {
		provider: 0.3, // query names a provider, exactly or partially, no model given
		model: 0.3, // query names a model, exactly or partially, no provider given
		provider_model: 0.4, // query names both provider and model together
	},
	complexity: {
		partial: 0.3, // query term partially matches a complexity name
		exact: 0.4, // query term equals a complexity name
	},
	shared: {
		tags: 0.2, // per query term matching a config item's tags
		name_partial: 0.1, // per query term where item_name.contains(term) || term.contains(item_name)
	},
} as const;

/** The same constants indexed by a name read from a config file, so a name outside the set reads as undefined without a cast. */
const SCORE_GROUPS: Readonly<Record<string, unknown>> = QUERY_SCORES;

/** Thinking levels accepted by the config, following Pi's documented set. Validation rejects anything outside it. */
export const THINKING_VOCABULARY = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type ThinkingLevelName = (typeof THINKING_VOCABULARY)[number];

/** A term below this length after normalisation is skipped, so a single letter cannot satisfy a substring test against every name. */
export const MIN_TERM_LENGTH = 3;

/** Punctuation around a term: quotes, brackets, commas, sentence stops. Internal punctuation stays, because a model id such as qwen3.8-flash-next is matched as written. */
function stripSurroundingPunctuation(value: string): string {
	return value.replace(/^[^\p{L}\p{N}]+/gu, "").replace(/[^\p{L}\p{N}]+$/gu, "");
}

/** Normalise one query term for case-insensitive matching against names and tag lists. A term is already one whitespace-delimited token: the skill turns prose into terms before calling the tools, so no splitting happens here and no spelling is guessed. Returns null when the term is shorter than MIN_TERM_LENGTH after normalisation, which the caller skips. */
export function normalizeTerm(raw: string): string | null {
	const term = stripSurroundingPunctuation(raw.trim()).toLowerCase();
	return term.length < MIN_TERM_LENGTH ? null : term;
}

/** Normalise a role name for lookup under `complexities.<name>.agents`: trim, lowercase, then remove exactly one trailing s, so a plural in prose matches the singular config key. Callers apply this same function to the config role key, so both sides compare equal even where the result reads oddly (`process` becomes `proces`). No stemming beyond that one s. */
export function normalizeRole(raw: string): string {
	const normalized = raw.trim().toLowerCase();
	return normalized.endsWith("s") ? normalized.slice(0, -1) : normalized;
}

/** Config file base name at every root. `.yml` is accepted too; when both exist at one root `.yaml` wins. */
export const CONFIG_BASENAME = "agent-orchestration";

/** When this variable names a file, that file is the whole config and no root is read. A relative path resolves from the injected cwd. */
export const ENV_PATH_NAME = "PI_AGENT_ORCHESTRATION_PATH";

/** Root values reported in sources, highest priority first. */
export type SourceRoot = "workspace" | "pi" | "agent";

/** A source entry names either a root or the env var that replaced every root. */
export type SourceEntryRoot = SourceRoot | typeof ENV_PATH_NAME;

/** Everything the loader needs from the process, supplied once by the caller at the edge. */
export interface LoadContext {
	cwd: string;
	home: string;
	env: Record<string, string | undefined>;
}

export type SourceStatus = "read" | "absent" | "unreadable" | "unparseable";

export interface ConfigSource {
	root: SourceEntryRoot;
	path: string;
	/** What happened to the file: `read` (parsed), `absent` (no file at this root), `unreadable` (exists, could not be read), `unparseable` (read, but not valid YAML). Callers decide on this, not on the reason text. */
	status: SourceStatus;
	/** True only when the file's contents were parsed into documents; the same as status `read`. */
	read: boolean;
	/** Why the file did not contribute: absent, unreadable, or unparseable. Empty when it was read. */
	reason: string;
}

export interface ParsedDocument {
	source: ConfigSource;
	values: Record<string, unknown>;
}

export interface LoadResult {
	ok: boolean;
	problems: string[];
	warnings: string[];
	/** One entry per root in priority order, or the single entry naming the env var when it is set. */
	sources: ConfigSource[];
	/** The files actually parsed, in the same priority order. Merging reads them highest priority first. */
	documents: ParsedDocument[];
}

/** Roots in priority order, highest first. Each holds `<base>.yaml`, or `<base>.yml` when that is the only spelling present. */
function rootsInPriorityOrder(context: LoadContext): { root: SourceRoot; dir: string }[] {
	return [
		{ root: "workspace", dir: join(context.cwd, ".agents") },
		{ root: "pi", dir: join(context.home, ".pi", "agent") },
		{ root: "agent", dir: join(context.home, ".agents", "configs") },
	];
}

/** `.yaml` wins when both spellings are present; the ignored file is returned so the caller can warn about it. */
function pickFile(dir: string): { path: string; ignored?: string } | null {
	const yaml = join(dir, `${CONFIG_BASENAME}.yaml`);
	const yml = join(dir, `${CONFIG_BASENAME}.yml`);
	if (existsSync(yaml)) return existsSync(yml) ? { path: yaml, ignored: yml } : { path: yaml };
	if (existsSync(yml)) return { path: yml };
	return null;
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Read one file through the shared YAML subset. A parse failure names the file and its line number. */
function recordRead(result: LoadResult, source: ConfigSource, namedByEnv: boolean): void {
	let text: string;
	try {
		text = readFileSync(source.path, "utf8");
	} catch (error) {
		// Only a file the user named by name is a problem; an unreadable root stays a report entry.
		source.status = "unreadable";
		source.reason = `could not be read: ${describeError(error)}`;
		if (namedByEnv) result.problems.push(`${source.path}: ${source.reason}`);
		else result.warnings.push(`${source.root} root file ${source.path} could not be read, so its settings are not part of this result`);
		return;
	}
	let values: Record<string, unknown>;
	try {
		values = parseYaml(text);
	} catch (error) {
		const detail = describeError(error);
		source.status = "unparseable";
		source.reason = `could not be parsed: ${detail}`;
		result.problems.push(`${source.path}: ${detail}`);
		return;
	}
	source.status = "read";
	source.read = true;
	source.reason = "";
	result.documents.push({ source, values });
}

/** A plain mapping merges field by field. Arrays and scalars do not. */
function isPlainMap(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The field that holds a model reference. */
const MODEL_FIELD = "model";

/** A model reference is one value: it is replaced whole, never merged into another reference. It is found by position, not by name: the parent block is a `defaults` block or a role entry. An entry that is merely called `model` (a model id or a role name) is an ordinary entry and merges field by field. `parent` is the path segments of the block that holds the field. */
function isModelReferencePosition(parent: readonly string[]): boolean {
	if (parent.length === 1) return parent[0] === "defaults";
	if (parent.length === 3) return (parent[0] === "providers" || parent[0] === "complexities") && parent[2] === "defaults";
	return parent.length === 4 && parent[0] === "complexities" && parent[2] === "agents";
}

/** Shorthand `defaults.model: <id>` under a provider becomes `{ provider, id }`, so both spellings compare equal before merging. Only strings are normalised; anything else passes through for the validator to refuse. */
function normalizeProviderShorthand(values: Record<string, unknown>): Record<string, unknown> {
	if (!isPlainMap(values.providers)) return values;
	const providers: Record<string, unknown> = {};
	for (const [providerName, provider] of Object.entries(values.providers)) {
		if (!isPlainMap(provider)) {
			providers[providerName] = provider;
			continue;
		}
		const defaults = provider.defaults;
		if (!isPlainMap(defaults) || typeof defaults[MODEL_FIELD] !== "string") {
			providers[providerName] = provider;
			continue;
		}
		providers[providerName] = { ...provider, defaults: { ...defaults, [MODEL_FIELD]: { provider: providerName, id: defaults[MODEL_FIELD] } } };
	}
	return { ...values, providers };
}

/** Fill every field the pass has not set yet. A field already present came from a higher-priority file and keeps its value. */
function fillMissing(target: Record<string, unknown>, incoming: Record<string, unknown>, parent: readonly string[], origin: string, origins: Record<string, string>): void {
	for (const [key, value] of Object.entries(incoming)) {
		const segments = [...parent, key];
		const fieldPath = segments.join(".");
		if (!Object.hasOwn(target, key)) {
			target[key] = structuredClone(value);
			origins[fieldPath] = origin;
			continue;
		}
		if (isPlainMap(target[key]) && isPlainMap(value) && !(key === MODEL_FIELD && isModelReferencePosition(parent))) {
			fillMissing(target[key], value, segments, origin, origins);
		}
	}
}

function emptyLoadResult(): LoadResult {
	return { ok: false, problems: [], warnings: [], sources: [], documents: [] };
}

/** Read one file the caller named by name: it is the whole config, no root is consulted, and a failure to read or parse it is a problem rather than a reason, because that exact file was asked for. A relative path resolves from the injected cwd. */
function loadNamedFile(path: string): LoadResult {
	const result = emptyLoadResult();
	const source: ConfigSource = { root: ENV_PATH_NAME, path, read: false, status: "absent", reason: "file not present" };
	result.sources.push(source);
	recordRead(result, source, true);
	result.ok = result.problems.length === 0;
	return result;
}

export function loadConfigFiles(context: LoadContext): LoadResult {
	const result = emptyLoadResult();
	const envPath = context.env[ENV_PATH_NAME];
	if (envPath) return loadNamedFile(resolve(context.cwd, envPath));
	for (const { root, dir } of rootsInPriorityOrder(context)) {
		const source: ConfigSource = { root, path: join(dir, `${CONFIG_BASENAME}.yaml`), read: false, status: "absent", reason: "file not present" };
		result.sources.push(source);
		const chosen = pickFile(dir);
		if (!chosen) continue;
		source.path = chosen.path;
		if (chosen.ignored) result.warnings.push(`${root} root used ${source.path}, ignored ${chosen.ignored}`);
		recordRead(result, source, false);
	}
	result.ok = result.problems.length === 0;
	return result;
}

/** The merged config plus where each field came from, so a later problem line can name the originating file. */
export interface MergedConfig {
	values: Record<string, unknown>;
	/** Field path -> the config file that supplied it, in the dotted form problem lines use (`complexities.low-local.agents.worker.thinking`). A value taken whole records its own path; a field inside it resolves through that entry. */
	origins: Record<string, string>;
}

/** Merge the parsed documents field by field, highest priority first. Unknown keys are not checked here; they are refused on the merged result by `checkValues`. */
export function mergeDocuments(documents: ParsedDocument[]): MergedConfig {
	const merged: Record<string, unknown> = {};
	const origins: Record<string, string> = {};
	for (const document of documents) {
		// Shorthand is normalised per file before merging, so an atomic model object from a higher-priority root replaces it whole.
		fillMissing(merged, normalizeProviderShorthand(document.values), [], document.source.path, origins);
	}
	return { values: merged, origins };
}

/** The file a field came from, or an empty string when no file supplied it. Walks up the field path so a field inside a value taken whole still names its file. */
export function fieldOrigin(merged: MergedConfig, fieldPath: string): string {
	const segments = fieldPath.split(".");
	while (segments.length > 0) {
		const recorded = merged.origins[segments.join(".")];
		if (recorded !== undefined) return recorded;
		segments.pop();
	}
	return "";
}

// Keys accepted at each level of the config. Role names and model ids are free-form, so their entries are
// checked by the shape of their value, never by name. A value that names another part of the config is resolved
// by the cross-reference pass below.
const TOP_LEVEL_KEYS = ["scoring", "defaults", "providers", "complexities"] as const;
type TopLevelKey = (typeof TOP_LEVEL_KEYS)[number];
const SCORING_KEYS = ["threshold", "result_cap", "weights"];
const DEFAULTS_KEYS = ["model", "thinking", "parallel"]; // every defaults block; only the top-level one also accepts complexity
const PROVIDER_KEYS = ["tags", "defaults", "models"];
const MODEL_ENTRY_KEYS = ["tags", "thinking", "parallel"];
const COMPLEXITY_KEYS = ["tags", "defaults", "agents"];
const ROLE_KEYS = ["model", "thinking", "parallel"];
const MODEL_ID_KEYS = ["provider", "id"];
// Keys accepted inside one entry of a named block. The entry name decides which set applies.
const ENTRY_KEYS: Record<string, readonly string[]> = { defaults: DEFAULTS_KEYS, models: MODEL_ENTRY_KEYS, agents: ROLE_KEYS };
const THINKING_FIELD = "thinking";
const PARALLEL_FIELD = "parallel";
const COMPLEXITY_FIELD = "complexity";
const TAGS_FIELD = "tags";

/** A problem line for one field. Every line comes through here so it always names the file that supplied the field. */
type ProblemLine = (fieldPath: string, expectation: string) => void;

/** One reporter per pass, so every line names the originating file the same way. */
function problemReporter(merged: MergedConfig, problems: string[]): ProblemLine {
	return (fieldPath, expectation) => {
		const file = fieldOrigin(merged, fieldPath);
		problems.push(file ? `${file}: ${fieldPath} ${expectation}` : `${fieldPath} ${expectation}`);
	};
}

function allowedList(values: readonly string[]): string {
	return values.join(", ");
}

function unknownKey(fieldPath: string, allowed: readonly string[], report: ProblemLine): void {
	report(fieldPath, `is an unknown key (expected one of ${allowedList(allowed)})`);
}

/** Plain-language list: `a`, `a and b`, `a, b and c`. */
function joinNames(names: readonly string[]): string {
	return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** A block of attributes or entries must be a mapping; anything else (number, string, list, empty value) is refused. The wording names what the mapping holds, so each position states its own shape. */
function requireMapping(value: unknown, fieldPath: string, holds: string, report: ProblemLine): value is Record<string, unknown> {
	if (isPlainMap(value)) return true;
	report(fieldPath, `must be a mapping of ${holds}`);
	return false;
}

/** `tags` is a list of strings: a single value is refused, and so is any element that is not a string. */
function checkTags(value: unknown, fieldPath: string, report: ProblemLine): void {
	if (!Array.isArray(value)) {
		report(fieldPath, "must be a list of strings");
		return;
	}
	value.forEach((entry, index) => {
		if (typeof entry !== "string") report(`${fieldPath}[${index}]`, "must be a string");
	});
}

function safeInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value);
}

// Range checks as the README's scoring section states them: weights in (0, 1], threshold in (0, 1), cap an integer of 1 or more,
// parallel an integer where -1 means unlimited.
function weightValue(value: unknown): boolean {
	return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1;
}

function thresholdValue(value: unknown): boolean {
	return typeof value === "number" && Number.isFinite(value) && value > 0 && value < 1;
}

function parallelValue(value: unknown): value is number {
	return safeInteger(value) && (value === -1 || value >= 1);
}

// An atomic model object is one value, so provider and id are read together: half of a pair cannot resolve.
// Only a string shorthand is normalised before merge, so anything else arrives here still as it was written.
function checkModelObject(value: unknown, fieldPath: string, report: ProblemLine): void {
	if (!isPlainMap(value)) {
		report(fieldPath, `must be a mapping of ${MODEL_ID_KEYS.join(" and ")}`);
		return;
	}
	for (const key of Object.keys(value)) if (!MODEL_ID_KEYS.includes(key)) unknownKey(`${fieldPath}.${key}`, MODEL_ID_KEYS, report);
	if (!Object.hasOwn(value, "provider") || !Object.hasOwn(value, "id")) report(fieldPath, "must name provider and id together");
}

/** One block whose entries are attributes: a model object, a thinking level, a parallel ceiling. */
function checkAttributeBlock(block: Record<string, unknown>, path: string, allowed: readonly string[], report: ProblemLine): void {
	for (const [key, value] of Object.entries(block)) {
		const fieldPath = `${path}.${key}`;
		if (!allowed.includes(key)) {
			unknownKey(fieldPath, allowed, report);
			continue;
		}
		if (key === MODEL_FIELD) checkModelObject(value, fieldPath, report);
		else if (key === COMPLEXITY_FIELD) {
			if (typeof value !== "string") report(fieldPath, "must be a string naming a complexity");
		} else if (key === TAGS_FIELD) {
			checkTags(value, fieldPath, report);
		} else if (key === THINKING_FIELD) {
			if (typeof value !== "string" || !(THINKING_VOCABULARY as readonly string[]).includes(value)) report(fieldPath, `must be one of ${allowedList(THINKING_VOCABULARY)}`);
		} else if (key === PARALLEL_FIELD && !parallelValue(value)) {
			report(fieldPath, "must be an integer, -1 or 1 or greater");
		}
	}
}

function checkScoringBlock(scoring: Record<string, unknown>, report: ProblemLine): void {
	for (const [key, value] of Object.entries(scoring)) {
		const fieldPath = `scoring.${key}`;
		if (!SCORING_KEYS.includes(key)) {
			unknownKey(fieldPath, SCORING_KEYS, report);
			continue;
		}
		if (key === "threshold") {
			if (!thresholdValue(value)) report(fieldPath, "must be a number in (0, 1)");
			continue;
		}
		if (key === "result_cap") {
			if (!safeInteger(value) || value < 1) report(fieldPath, "must be an integer of 1 or more");
			continue;
		}
		// Weight groups and their keys come from the built-in constants, so there is no second list to drift apart.
		if (!requireMapping(value, fieldPath, "weight groups to award tables", report)) continue;
		for (const [group, awards] of Object.entries(value)) {
			const groupPath = `scoring.weights.${group}`;
			const baseGroup = SCORE_GROUPS[group];
			if (!isPlainMap(baseGroup)) {
				unknownKey(groupPath, Object.keys(QUERY_SCORES).filter((name) => name !== "threshold" && name !== "result_cap"), report);
				continue;
			}
			if (!requireMapping(awards, groupPath, "award names to numbers", report)) continue;
			for (const [award, weight] of Object.entries(awards)) {
				const awardPath = `${groupPath}.${award}`;
				if (!Object.hasOwn(baseGroup, award)) unknownKey(awardPath, Object.keys(baseGroup), report);
				else if (!weightValue(weight)) report(awardPath, "must be a number in (0, 1]");
			}
		}
	}
}

/** The key and value checks run on the merged result, not on one file, because a later root can complete a block started by another. */
export function checkValues(merged: MergedConfig): string[] {
	const problems: string[] = [];
	const report = problemReporter(merged, problems);
	for (const [key, block] of Object.entries(merged.values)) {
		if (!TOP_LEVEL_KEYS.includes(key as TopLevelKey)) {
			unknownKey(key, TOP_LEVEL_KEYS, report);
			continue;
		}
		if (key === "scoring") {
			if (requireMapping(block, key, joinNames(SCORING_KEYS), report)) checkScoringBlock(block, report);
			continue;
		}
		if (key === "defaults") {
			const keys = [...DEFAULTS_KEYS, COMPLEXITY_FIELD];
			if (requireMapping(block, key, joinNames(keys), report)) checkAttributeBlock(block, key, keys, report);
			continue;
		}
		const isProviders = key === "providers";
		if (!requireMapping(block, key, isProviders ? "provider names to provider entries" : "complexity names to complexity entries", report)) continue;
		const allowed = isProviders ? PROVIDER_KEYS : COMPLEXITY_KEYS;
		const subBlock = isProviders ? "models" : "agents";
		const subEntryHolds = isProviders ? "tags, thinking and parallel" : "model, thinking and parallel";
		for (const [name, entry] of Object.entries(block)) {
			const path = `${key}.${name}`;
			if (!requireMapping(entry, path, joinNames(allowed), report)) continue;
			for (const [field, value] of Object.entries(entry)) {
				const fieldPath = `${path}.${field}`;
				if (!allowed.includes(field)) {
					unknownKey(fieldPath, allowed, report);
					continue;
				}
				if (field === TAGS_FIELD) {
					checkTags(value, fieldPath, report);
					continue;
				}
				if (field === "defaults") {
					if (requireMapping(value, fieldPath, joinNames(DEFAULTS_KEYS), report)) checkAttributeBlock(value, fieldPath, DEFAULTS_KEYS, report);
					continue;
				}
				// `models` or `agents`. A model id or a role name is free-form, so only its own keys are checked, never the name itself.
				if (!requireMapping(value, fieldPath, isProviders ? "model ids to model entries" : "role names to role entries", report)) continue;
				for (const [entryName, subEntry] of Object.entries(value)) {
					const entryPath = `${fieldPath}.${entryName}`;
					if (requireMapping(subEntry, entryPath, subEntryHolds, report)) checkAttributeBlock(subEntry, entryPath, ENTRY_KEYS[subBlock], report);
				}
			}
		}
	}
	return problems;
}

/** Cross-reference checks, also on the merged result: a name used as a reference must be present in the block it points at. Presence is decided here, never shape, which the pass above owns. Each line names the field path and the file that supplied it. */
export function checkCrossReferences(merged: MergedConfig): string[] {
	const problems: string[] = [];
	const report = problemReporter(merged, problems);
	const providersBlock = merged.values.providers;
	const complexitiesBlock = merged.values.complexities;

	/** Both halves of a model object have to resolve against `providers`; half a pair was already refused by the value pass. */
	function resolveModel(fieldPath: string, value: unknown): void {
		if (!isPlainMap(value) || !Object.hasOwn(value, "provider") || !Object.hasOwn(value, "id")) return;
		const providerName = String(value.provider);
		const modelId = String(value.id);
		if (!isPlainMap(providersBlock) || !isPlainMap(providersBlock[providerName])) {
			report(fieldPath, `names provider ${providerName}, which is not defined under providers`);
			return;
		}
		if (!isPlainMap(providersBlock[providerName].models) || !Object.hasOwn(providersBlock[providerName].models, modelId)) {
			report(fieldPath, `names model id ${modelId}, which is not defined under providers.${providerName}.models`);
		}
	}

	/** Only the model field of an attribute block carries a reference; thinking and parallel are values, not names. */
	function resolveAttributeBlock(block: unknown, path: string): void {
		if (isPlainMap(block)) resolveModel(`${path}.${MODEL_FIELD}`, block[MODEL_FIELD]);
	}

	for (const [key, block] of Object.entries(merged.values)) {
		if (!isPlainMap(block)) continue;
		if (key === "defaults") {
			// The top-level defaults block is the only one that names a complexity.
			if (typeof block.complexity === "string") {
				const name = block.complexity;
				if (!isPlainMap(complexitiesBlock) || !Object.hasOwn(complexitiesBlock, name)) {
					report("defaults.complexity", `names complexity ${name}, which is not defined under complexities`);
				}
			}
			resolveAttributeBlock(block, "defaults");
			continue;
		}
		for (const [name, entry] of Object.entries(block)) {
			if (!isPlainMap(entry)) continue;
			const path = `${key}.${name}`;
			// A shorthand `defaults.model: <id>` was normalised to `{ provider, id }` before merge, so it resolves here like any other model object.
			resolveAttributeBlock(entry.defaults, `${path}.defaults`);
			if (key === "complexities" && isPlainMap(entry.agents)) {
				for (const [role, roleEntry] of Object.entries(entry.agents)) resolveAttributeBlock(roleEntry, `${path}.agents.${role}`);
			}
		}
	}
	return problems;
}

/** The scoring values as they resolve: user input over the built-in constants, in the grouped shape the tools report. */
export interface EffectiveScoring {
	threshold: number;
	result_cap: number;
	weights: Record<string, Record<string, number>>;
}

function scoringBase(): EffectiveScoring {
	const base: EffectiveScoring = { threshold: QUERY_SCORES.threshold, result_cap: QUERY_SCORES.result_cap, weights: {} };
	for (const [group, awards] of Object.entries(QUERY_SCORES)) if (isPlainMap(awards)) base.weights[group] = structuredClone(awards) as Record<string, number>;
	return base;
}

/** Deep merge of a consumer's `scoring` block over the constants; any key it leaves out takes the constant. Uses the same field-by-field rule as the roots. */
export function effectiveScoring(scoring: Record<string, unknown>): EffectiveScoring {
	const effective: Record<string, unknown> = {};
	// The consumer wins each field it names, so its block is filled first and the constants fill only what is left.
	fillMissing(effective, scoring, [], "", {});
	fillMissing(effective, scoringBase(), [], "", {});
	return effective as EffectiveScoring;
}

// Scoring for the providers tool. The scored unit is one model row: a provider plus one of its model ids. Neither the
// threshold nor the cap is applied here — `selectPassing` owns those — so every model row walked from the config comes back
// with whatever score it earned, including a score below the threshold. Explicit name fields add score only; they never
// filter rows out, so a row under another provider stays a candidate.

/** A providers query's signals: the optional explicit name fields and the tag terms. Presence and type belong to the tool schema; this reads what is present. The two override fields are layer 1 of the fill order, not scored signals, so only resolution reads them. */
export interface ProviderQuerySignals {
	provider?: string;
	model?: string;
	tags: readonly string[];
	thinking?: string | null;
	parallel?: number | null;
}

/** One scored model row. Names are reported exactly as the config writes them. */
export interface ScoredModelRow {
	provider: string;
	model: string;
	score: number;
}

/** One model row read from the merged config: the names as written, their case-insensitive forms, and the two tag lists — the row's own first, the parent provider's as fallback. */
interface ModelRowSignals {
	provider: string;
	model: string;
	providerName: string;
	modelName: string;
	ownTags: string[];
	parentTags: string[];
}

/** Award totals are sums of float weights, so three 0.2 awards would otherwise read as 0.6000000000000001. Reported scores are rounded to this many decimals after the clamp at 1.0. */
const SCORE_DECIMALS = 9;

function reportedScore(total: number): number {
	return Number(Math.min(total, 1).toFixed(SCORE_DECIMALS));
}

/** Case-insensitive form of a config name or tag entry. Internal punctuation stays, so a model id such as qwen3.8-flash-next compares as written. */
function comparable(raw: string): string {
	return raw.trim().toLowerCase();
}

/** Tag entries compared as written apart from case. An entry that is not a string contributes nothing: tags are author-defined strings, and nothing here invents one. */
function comparableTags(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((entry) => typeof entry === "string").map(comparable) : [];
}

/** Exact equality or a substring hit in either direction between a query value (an explicit name field or a term) and a config name. The minimum term length belongs to term normalisation, not to an explicit field, which is a name as the caller wrote it. */
function nameMatches(queryValue: string, name: string): boolean {
	return queryValue === name || name.includes(queryValue) || queryValue.includes(name);
}

/** Query tag terms ready for matching by either engine. An entry that is not a string is skipped before normalisation, and a term below MIN_TERM_LENGTH after normalisation is dropped, so both sides of a tags list behave the same way as comparableTags above: element types belong to the tool schema, and normalising expects a string, so it never sees anything else. */
function normalizedTerms(tags: readonly string[]): string[] {
	return tags.filter((entry) => typeof entry === "string").map(normalizeTerm).filter((term): term is string => term !== null);
}

/** The award the explicit name fields give one row. Fields are separate signals from the tag terms, so the one-award-per-term rule does not reach across them. When both fields match the same row the pair awards `provider_model` in total, replacing the two single-name awards rather than adding to them. */
function fieldAward(row: ModelRowSignals, providerField: string, modelField: string, weights: EffectiveScoring["weights"]): number {
	const providerHit = providerField !== "" && nameMatches(providerField, row.providerName);
	const modelHit = modelField !== "" && nameMatches(modelField, row.modelName);
	if (providerHit && modelHit) return weights.provider.provider_model;
	if (providerHit) return weights.provider.provider;
	if (modelHit) return weights.provider.model;
	return 0;
}

/** The largest of the awards one term qualifies for, or 0 when it qualifies for none. */
function largestAward(qualified: readonly number[]): number {
	return Math.max(0, ...qualified);
}

/** The highest single award one normalised term takes against one row. A term can qualify for several awards at once — exact equality with a name is also a substring hit, and tag membership can sit alongside one — so the rule is the maximum of everything it qualifies for, not the first branch in source order. Nothing enforces the built-in size order between groups: every award accepts any weight in (0, 1], so a config that reverses two values must still get the higher one. Membership counts once whichever list answers, and the parent list speaks only for a term the row does not carry. A term that hits nothing awards 0. */
function termAward(term: string, row: ModelRowSignals, weights: EffectiveScoring["weights"]): number {
	const qualified: number[] = [];
	if (term === row.providerName) qualified.push(weights.provider.provider); // exact equality with a provider name
	if (term === row.modelName) qualified.push(weights.provider.model); // exact equality with a model name
	// The row reads its own tags first; the parent list answers only for a term the row does not carry. Either way the term earns membership once.
	if (row.ownTags.includes(term) || row.parentTags.includes(term)) qualified.push(weights.shared.tags);
	if (nameMatches(term, row.modelName) || nameMatches(term, row.providerName)) qualified.push(weights.shared.name_partial);
	return largestAward(qualified);
}

/** Score every model row under providers against one query's signals. A provider with no models block has no scored unit and contributes no row. Rows come back in config order, unsorted and unfiltered: sorting, threshold, cap, and ties belong to `selectPassing`. */
export function scoreProviderRows(merged: MergedConfig, signals: ProviderQuerySignals, scoring: EffectiveScoring): ScoredModelRow[] {
	const providerField = comparable(signals.provider ?? "");
	const modelField = comparable(signals.model ?? "");
	// Terms are skipped at the point the engine uses them.
	const terms = normalizedTerms(signals.tags);
	const rows: ScoredModelRow[] = [];
	const providersBlock = isPlainMap(merged.values.providers) ? merged.values.providers : {};
	for (const [providerName, provider] of Object.entries(providersBlock)) {
		if (!isPlainMap(provider)) continue;
		const modelsBlock = isPlainMap(provider.models) ? provider.models : {};
		const parentTags = comparableTags(provider.tags);
		for (const [modelId, modelEntry] of Object.entries(modelsBlock)) {
			const entry = isPlainMap(modelEntry) ? modelEntry : {};
			const row: ModelRowSignals = { provider: providerName, model: modelId, providerName: comparable(providerName), modelName: comparable(modelId), ownTags: comparableTags(entry.tags), parentTags };
			let total = fieldAward(row, providerField, modelField, scoring.weights);
			for (const term of terms) total += termAward(term, row, scoring.weights);
			rows.push({ provider: providerName, model: modelId, score: reportedScore(total) });
		}
	}
	return rows;
}

// Scoring for the complexities tool. The scored unit is one complexity entry. As with the providers engine, neither the
// threshold nor the cap is applied here — `selectPassing` owns those — so every complexity entry walked from the config comes
// back with whatever score it earned, including a score below the threshold. Role presence does not score: it selects
// which entry inside a matched complexity supplies values afterwards, so nothing here reads it.

/** A complexities query's signals: the optional explicit name field, the tag terms, and the role. Only the first two reach the score; the role is carried through for the caller that resolves the entry later. Presence and type belong to the tool schema; this reads what is present. The two override fields are layer 1 of the fill order, not scored signals, so only resolution reads them. */
export interface ComplexityQuerySignals {
	complexity?: string;
	role?: string;
	tags: readonly string[];
	thinking?: string | null;
	parallel?: number | null;
}

/** One scored complexity entry. Names are reported exactly as the config writes them. */
export interface ScoredComplexityRow {
	complexity: string;
	score: number;
}

/** One complexity entry read from the merged config: the name as written, its case-insensitive form, and its tags. An entry that is not a mapping has no tags, so it scores on its name alone. */
interface ComplexityRowSignals {
	complexity: string;
	name: string;
	tags: string[];
}

/** The award the explicit complexity field gives one row. Exact equality earns `exact`; a substring hit in either direction earns `partial`; a field that matches nothing on this row awards 0. This is the only place partial and exact differ, because provider and model names award the same value either way. Like the provider fields it is a separate signal from the tag terms, so it stacks with their awards instead of competing with them. */
function complexityFieldAward(row: ComplexityRowSignals, field: string, weights: EffectiveScoring["weights"]): number {
	if (field === "") return 0;
	if (field === row.name) return weights.complexity.exact;
	return nameMatches(field, row.name) ? weights.complexity.partial : 0;
}

/** The highest single award one normalised term takes against one complexity entry. A term never earns `complexity.partial`: that award belongs to the explicit field alone, so the candidates here are exact equality with the name, membership in the entry's tags, and a substring hit. Same max rule as the providers engine — nothing assumes the built-in size order between groups. A term that hits nothing awards 0. */
function complexityTermAward(term: string, row: ComplexityRowSignals, weights: EffectiveScoring["weights"]): number {
	const qualified: number[] = [];
	if (term === row.name) qualified.push(weights.complexity.exact); // exact equality with the complexity name
	if (row.tags.includes(term)) qualified.push(weights.shared.tags);
	if (nameMatches(term, row.name)) qualified.push(weights.shared.name_partial);
	return largestAward(qualified);
}

/** Score every complexity entry under complexities against one query's signals. Rows come back in config order, unsorted and unfiltered: sorting, threshold, cap, ties, and the role lookup belong to `selectPassing` and `resolveComplexityRow`. */
export function scoreComplexityRows(merged: MergedConfig, signals: ComplexityQuerySignals, scoring: EffectiveScoring): ScoredComplexityRow[] {
	const field = comparable(signals.complexity ?? "");
	const terms = normalizedTerms(signals.tags);
	const rows: ScoredComplexityRow[] = [];
	const complexitiesBlock = isPlainMap(merged.values.complexities) ? merged.values.complexities : {};
	for (const [name, entry] of Object.entries(complexitiesBlock)) {
		const row: ComplexityRowSignals = { complexity: name, name: comparable(name), tags: comparableTags(isPlainMap(entry) ? entry.tags : undefined) };
		let total = complexityFieldAward(row, field, scoring.weights);
		for (const term of terms) total += complexityTermAward(term, row, scoring.weights);
		rows.push({ complexity: name, score: reportedScore(total) });
	}
	return rows;
}

// Resolution turns one scored candidate into the values a caller dispatches with. Identity is fixed first, then each
// attribute field fills down its own chain taking the first layer that defines it. Nothing here invents a value: a
// field no layer defines stays null with an unresolved note, and an identity nothing supplies stays null with a
// not-found note. Shape belongs to the gate, which runs before anything is scored, so whatever reaches here is used
// exactly as written. Threshold, cap, ties, and per-query reporting belong to `selectPassing` and `buildResponse`.

/** The two attribute fields, in fill order. Only `model` names another part of the config; these are plain values. */
const ATTRIBUTE_FIELDS = [THINKING_FIELD, PARALLEL_FIELD] as const;

/** Path segments named inside a reported layer path. They match the config keys exactly so a reported path reads like the file. */
const DEFAULTS_SEGMENT = "defaults";
const MODELS_SEGMENT = "models";
const AGENTS_SEGMENT = "agents";

/** One layer in a fill order: the path reported for a value taken from it plus the block read. A layer that does not exist contributes no block and drops out of the walk, so the field passes to the next layer down. The query override is layer 1 and has no config path, so a field taken from it reports as `query`. */
interface FillLayer {
	path: string;
	block: Record<string, unknown> | undefined;
}

/** Identity as it is reported: both names plus the config path that supplied them. A null name means nothing supplied it. */
interface ResolvedIdentity {
	provider: string | null;
	model: string | null;
	source_layer: string;
}

/** Identity read from a scored candidate: the names exactly as the engine returned them plus the config path naming that row. This is the one spelling of a candidate's path, so a row and a note about the same candidate cannot disagree. */
function candidateIdentity(row: ScoredModelRow): ResolvedIdentity {
	return { provider: row.provider, model: row.model, source_layer: `providers.${row.provider}.${MODELS_SEGMENT}.${row.model}` };
}

/** One resolved result row. `source_layer` names the layer that supplied identity — the role entry, a complexity's defaults, or a model row — and `field_layers` records only the fields supplied by a different layer than identity, which is what makes per-field reporting visible. `complexity` is set by the complexities resolver alone because it may have to select an entry through `defaults.complexity`; it is absent on a providers row. */
export interface ResolvedRow {
	provider: string | null;
	model: string | null;
	thinking: ThinkingLevelName | null;
	parallel: number | null;
	source_layer: string;
	field_layers: Record<string, string>;
	notes: string[];
	complexity?: string | null;
}

/** Read a name inside a named block the way scoring reads it: exact equality first, otherwise the first substring hit in either direction. Returns the key exactly as the config writes it, because a reported path must match the file. An empty name selects nothing, so an unset field cannot match its way onto a layer. */
function resolveKey(block: Record<string, unknown> | undefined, wanted: string): string | undefined {
	if (!isPlainMap(block)) return undefined;
	const target = comparable(wanted);
	if (target === "") return undefined;
	for (const key of Object.keys(block)) if (comparable(key) === target) return key;
	for (const key of Object.keys(block)) if (nameMatches(target, comparable(key))) return key;
	return undefined;
}

/** An entry inside a block, or undefined when the name is absent or is not a mapping. A missing layer simply passes to the next one down. */
function entryIn(block: Record<string, unknown> | undefined, key: string): Record<string, unknown> | undefined {
	if (!isPlainMap(block)) return undefined;
	const entry = block[key];
	return isPlainMap(entry) ? entry : undefined;
}

/** One layer of a fill order read from a block that may not exist. A layer with no block contributes nothing, which is what lets a field pass through to the next layer down. */
function layer(path: string, block: Record<string, unknown> | undefined): FillLayer {
	return { path, block };
}

/** The highest-scoring candidate among those passed for one query. Equal scores keep config order, which is how the engines return rows; breaking a tie between queries belongs to `selectPassing`. */
function bestCandidate<T extends { score: number }>(candidates: readonly T[]): T | undefined {
	let best: T | undefined;
	for (const candidate of candidates) if (best === undefined || candidate.score > best.score) best = candidate;
	return best;
}

/** A model object read from an attribute block. Shorthand was normalised before merge, so both spellings look like `{ provider, id }` here, and half a pair cannot resolve — same rule as the value pass. `source_layer` names the block that supplied the identity, not the field inside it. */
function identityFromModelObject(block: Record<string, unknown>, path: string): ResolvedIdentity | null {
	const value = block[MODEL_FIELD];
	if (!isPlainMap(value)) return null;
	return { provider: String(value.provider), model: String(value.id), source_layer: path };
}

/** Walk one field down its layers and take the first layer that defines it. No layer combines values across layers, so -1 at a higher layer beats a positive number below it. A layer holding null does not define the field, because null means unset there. Undefined when no layer defines it, which the caller reports as null with an unresolved note. */
function fillField(layers: readonly FillLayer[], field: string): { value: unknown; layer: string } {
	for (const source of layers) {
		if (source.block === undefined) continue;
		const value = source.block[field];
		if (value === undefined || value === null) continue;
		return { value, layer: source.path };
	}
	return { value: undefined, layer: "" };
}

/** The query's own overrides as layer 1 of the fill order, holding only the fields the caller actually supplied. */
function overrideLayer(signals: { thinking?: string | null; parallel?: number | null }): FillLayer {
	const block: Record<string, unknown> = {};
	if (signals.thinking !== undefined && signals.thinking !== null) block[THINKING_FIELD] = signals.thinking;
	if (signals.parallel !== undefined && signals.parallel !== null) block[PARALLEL_FIELD] = signals.parallel;
	return { path: "query", block: Object.keys(block).length === 0 ? undefined : block };
}

/** The layers below any tool-specific ones, shared because both fill orders end the same way: the model row named by the resolved identity, that provider's defaults, then the top-level default chain. Both depend on an identity already being fixed, so with no identity only the last layer is left. Names are matched as names are matched everywhere else here, so a reported path always shows the key as the config writes it. */
function lowerLayers(merged: MergedConfig, identity: ResolvedIdentity | null): FillLayer[] {
	const topDefaults = entryIn(merged.values, DEFAULTS_SEGMENT);
	if (identity === null || identity.provider === null) return [layer(DEFAULTS_SEGMENT, topDefaults)];
	const providersBlock = entryIn(merged.values, "providers");
	const providerKey = resolveKey(providersBlock, identity.provider) ?? identity.provider;
	const providerEntry = entryIn(providersBlock, providerKey);
	const modelsBlock = entryIn(providerEntry, MODELS_SEGMENT);
	const modelKey = identity.model === null ? undefined : resolveKey(modelsBlock, identity.model);
	return [
		layer(`providers.${providerKey}.${MODELS_SEGMENT}.${modelKey ?? identity.model}`, modelKey === undefined ? undefined : entryIn(modelsBlock, modelKey)),
		layer(`providers.${providerKey}.${DEFAULTS_SEGMENT}`, entryIn(providerEntry, DEFAULTS_SEGMENT)),
		layer(DEFAULTS_SEGMENT, topDefaults),
	];
}

/** Assemble a row from its identity plus the layers its attributes walk, highest first. Identity may be null, in which case the names stay null but a field a lower layer still defines fills normally. Each unresolved field gets its own note; nothing is invented for it. */
function assembleRow(identity: ResolvedIdentity | null, layers: readonly FillLayer[], notes: string[]): ResolvedRow {
	const row: ResolvedRow = {
		provider: identity?.provider ?? null,
		model: identity?.model ?? null,
		thinking: null,
		parallel: null,
		source_layer: identity?.source_layer ?? "",
		field_layers: {},
		notes,
	};
	for (const field of ATTRIBUTE_FIELDS) {
		const filled = fillField(layers, field);
		if (filled.value === undefined) {
			notes.push(`${field} is null: no layer in the fill order defines it, so Pi's own default applies`);
			continue;
		}
		if (field === THINKING_FIELD) row.thinking = String(filled.value) as ThinkingLevelName;
		else row.parallel = Number(filled.value);
		if (filled.layer !== row.source_layer) row.field_layers[field] = filled.layer;
	}
	return row;
}

/** Resolve one providers-tool result from the rows passed for it. A row reports the candidate it earned its score on; see the comment in the body for why a candidate comes before a name. When only half of an identity is given the README's resolution rules decide it — a provider alone takes the best-scoring model under it, else that provider's `defaults.model`, and a model id alone takes the provider where that id appears. With neither name and no default supplying a model both stay null with a not-found note. The providers tool walks only its own layers because no complexity was matched for it. */
export function resolveProviderRow(merged: MergedConfig, signals: ProviderQuerySignals, candidates: readonly ScoredModelRow[]): ResolvedRow {
	const providersBlock = entryIn(merged.values, "providers");
	const providerKey = signals.provider ? resolveKey(providersBlock, signals.provider) : undefined;
	let identity: ResolvedIdentity | null = null;
	let note = "";

	// A candidate supplies identity before any name-based lookup below, which stays as the fallback for a row nothing was
	// scored on. The providers response builder has already restricted candidates to the group of the named provider, so the
	// pair a row reports is always the pair of the entry it scored on; nothing here filters again.
	if ((signals.provider || signals.model) && candidates.length > 0) {
		const chosen = bestCandidate(candidates);
		if (chosen !== undefined) identity = candidateIdentity(chosen);
	}

	if (identity === null) {
		if (providerKey !== undefined && signals.model) {
			const modelKey = resolveKey(entryIn(entryIn(providersBlock, providerKey), MODELS_SEGMENT), signals.model);
			if (modelKey === undefined) note = `identity not found: ${signals.model} is not defined under providers.${providerKey}.${MODELS_SEGMENT}`;
			else identity = { provider: providerKey, model: modelKey, source_layer: `providers.${providerKey}.${MODELS_SEGMENT}.${modelKey}` };
		} else if (providerKey !== undefined) {
			const path = `providers.${providerKey}.${DEFAULTS_SEGMENT}`;
			identity = identityFromModelObject(entryIn(entryIn(providersBlock, providerKey), DEFAULTS_SEGMENT) ?? {}, path);
			if (identity === null) note = `identity not found: ${path} has no model rows to score and no ${MODEL_FIELD}`;
		} else if (signals.model) {
			for (const key of Object.keys(providersBlock ?? {})) {
				const modelKey = resolveKey(entryIn(entryIn(providersBlock, key), MODELS_SEGMENT), signals.model);
				if (modelKey === undefined) continue;
				identity = { provider: key, model: modelKey, source_layer: `providers.${key}.${MODELS_SEGMENT}.${modelKey}` };
				break;
			}
			if (identity === null) note = `identity not found: model id ${signals.model} does not appear under any provider`;
		} else {
			// Nothing named: the top-level default chain keeps precedence over any candidate, which is what `resolveProviderRow` and `resolveComplexityRow` record.
			identity = identityFromModelObject(entryIn(merged.values, DEFAULTS_SEGMENT) ?? {}, DEFAULTS_SEGMENT);
			if (identity === null) note = "identity not found: no name was given and no default supplies a provider and model";
		}
	}

	// The query override is the only layer here that can come from outside the config.
	return assembleRow(identity, [overrideLayer(signals), ...lowerLayers(merged, identity)], note === "" ? [] : [note]);
}

/** Resolve one complexities-tool result from the rows passed for it. The entry this row scored on decides what the row names, ahead of the name the caller wrote, because explicit names add score and do not filter; see the comment in the body. A row nothing was scored on falls back to the named entry, then to `defaults.complexity`, which is reported as null with an unresolved note when that is unset too — nothing here picks an entry on its own. The role never scores: it selects the entry inside the matched complexity, and an unknown role is not an error because that complexity's defaults act as its role entry. Identity comes from the role entry, else the complexity's defaults, else the top-level default chain. This tool reads only its own layers plus the resolved model row; the providers tool reads no complexity layers for the same reason. */
export function resolveComplexityRow(merged: MergedConfig, signals: ComplexityQuerySignals, candidates: readonly ScoredComplexityRow[]): ResolvedRow {
	const topDefaults = entryIn(merged.values, DEFAULTS_SEGMENT);
	const complexitiesBlock = entryIn(merged.values, "complexities");
	const selected = signals.complexity ? resolveKey(complexitiesBlock, signals.complexity) : undefined;
	// Same rule as the providers resolver: names add score and do not filter, so the entry this row scored on may not be the
	// entry the caller named, and the row must name its own match. The named lookup stays as the fallback for a row nothing
	// was scored on, then defaults.complexity as it does today.
	const chosen = bestCandidate(candidates);
	const name = (chosen ? chosen.complexity : undefined) ?? selected ?? (topDefaults === undefined ? undefined : resolveKey(complexitiesBlock, String(topDefaults["complexity"] ?? "")));
	if (name === undefined) return withComplexity(assembleRow(null, [overrideLayer(signals), ...lowerLayers(merged, null)], ["complexity is null: no signal matched an entry and defaults.complexity is unset, so nothing selects one"]), null);

	const entryPath = `complexities.${name}`;
	const entryBlock = entryIn(complexitiesBlock, name);
	if (entryBlock === undefined) return withComplexity(assembleRow(null, [overrideLayer(signals), ...lowerLayers(merged, null)], [`identity not found: complexities.${name} is not in the merged config`]), name);
	const defaultsBlock = entryIn(entryBlock, DEFAULTS_SEGMENT);
	const agentsBlock = entryIn(entryBlock, AGENTS_SEGMENT);
	const wantedRole = normalizeRole(signals.role ?? "");
	let roleEntry: Record<string, unknown> | undefined;
	let rolePath = "";
	for (const key of Object.keys(agentsBlock ?? {})) {
		if (normalizeRole(key) !== wantedRole) continue;
		roleEntry = entryIn(agentsBlock, key);
		rolePath = `${entryPath}.${AGENTS_SEGMENT}.${key}`;
		break;
	}

	// A role entry that does not exist is not an error: the complexity's defaults act as its role entry.
	const identity = (roleEntry ? identityFromModelObject(roleEntry, rolePath) : null)
		?? identityFromModelObject(defaultsBlock ?? {}, `${entryPath}.${DEFAULTS_SEGMENT}`)
		?? identityFromModelObject(topDefaults ?? {}, DEFAULTS_SEGMENT);
	const notes = identity === null ? [`identity not found: neither ${rolePath || `the role ${signals.role}`} nor ${entryPath}.${DEFAULTS_SEGMENT} nor the top-level default supplies a provider and model`] : [];

	// Role entries and a complexity's own defaults sit above the model row they point at, which is why an unknown role falls through to those defaults.
	const layers: FillLayer[] = [overrideLayer(signals)];
	if (roleEntry !== undefined) layers.push(layer(rolePath, roleEntry));
	if (defaultsBlock !== undefined) layers.push(layer(`${entryPath}.${DEFAULTS_SEGMENT}`, defaultsBlock));
	return withComplexity(assembleRow(identity, [...layers, ...lowerLayers(merged, identity)], notes), name);
}

/** Add the selected complexity to a row. Only the complexities resolver can select one, so only it adds this key. */
function withComplexity(row: ResolvedRow, complexity: string | null): ResolvedRow {
	row.complexity = complexity;
	return row;
}

// The response shape both query tools return. Per-query status belongs on the query echo entry rather than at the top
// level or on a row, because one call can carry several queries: each entry carries best_score, tie, and notes, and only a
// row sharing the top score carries tie itself. Presence and type belong to the tool schema; this section
// owns content — label text, which candidates pass the threshold, the cap, ties, and the no-signal exception. Identity and
// attribute fill stay exactly where `resolveProviderRow` and `resolveComplexityRow` put them, and the gate runs before anything is scored, so what reaches here
// was already accepted by checkConfig.

/** A providers query as the tool receives it: the required label plus the signals the scoring engine reads. */
export interface ProviderQueryInput extends ProviderQuerySignals {
	label: string;
}

/** A complexities query as the tool receives it: the required label plus the signals the engine reads and the role that selects an entry afterwards. */
export interface ComplexityQueryInput extends ComplexityQuerySignals {
	label: string;
}

/** What every query tool reports under effective_config: the threshold and the cap as they resolve, not as written in a file. */
export interface EffectiveConfigReport {
	threshold: number;
	result_cap: number;
}

/** One query echoed back in request order with its positional id (`q1`, `q2`, ...) and the per-query status the README puts here instead of on rows. The label is echoed unchanged; the name fields are echoed as the caller wrote them, null where absent. provider and model appear on a providers echo, and role takes their place on a complexities echo. Which entry a complexities query matched belongs to the rows, because a row can name an entry the caller did not. */
export interface QueryEchoEntry {
	id: string;
	label: string;
	tags: readonly string[];
	best_score: number;
	tie: boolean;
	notes: string[];
	provider?: string | null;
	model?: string | null;
	role?: string;
}

/** One result row keyed by its query id. Rows carry their own values, never per-query status: the resolver records unresolved-value and not-found notes on what it returns, and the caller moves them onto the echo entry, leaving none on the row. `tie` appears only on a row that shares the top score, which is how the contract words it. `role` and `complexity` are set by the complexities builder alone. */
export interface ResultRow {
	queryId: string;
	label: string;
	provider: string | null;
	model: string | null;
	thinking: ThinkingLevelName | null;
	parallel: number | null;
	score: number;
	truncated: boolean;
	source_layer: string;
	field_layers: Record<string, string>;
	tie?: true;
	role?: string;
	complexity?: string | null;
}

/** One call's response: echoes in request order, effective_config as it resolves, and every row in reported order. Rows for several queries follow each other in the order the caller listed the queries, so results stay grouped per query. */
export interface ToolResponse {
	queries: QueryEchoEntry[];
	effective_config: EffectiveConfigReport;
	results: ResultRow[];
}

/** Label content belongs to this item because presence and type belong to the tool schema: anything that is not a non-empty string after trimming is refused here, including an absent value the schema would have rejected. Two queries sharing one label cannot be told apart by the caller, so the whole call is refused and the line names both positions. Labels are compared exactly as written because they are echoed unchanged. */
export function checkQueryLabels(labels: readonly unknown[]): string[] {
	const problems: string[] = [];
	const firstSeen = new Map<string, number>();
	labels.forEach((label, index) => {
		if (typeof label !== "string" || label.trim() === "") {
			problems.push(`queries[${index}].label must be a non-empty string after trimming`);
			return;
		}
		const first = firstSeen.get(label);
		if (first === undefined) {
			firstSeen.set(label, index);
			return;
		}
		problems.push(`queries[${index}].label duplicates queries[${first}] ("${label}")`);
	});
	return problems;
}

/** What effective_config reports is what the engine uses, which is why this reads the resolved scoring rather than a document. */
function reportEffectiveConfig(scoring: EffectiveScoring): EffectiveConfigReport {
	return { threshold: scoring.threshold, result_cap: scoring.result_cap };
}

/** A query has no signal when its tags array is empty and no name field was given — the case exempt from the threshold, so it is decided before any candidate is scored. Terms dropped by normalisation do not make an empty array empty, so such a query still goes through scoring and reports best_score 0 with a nothing-passed note. */
function hasNoSignals(tags: readonly string[], namedFields: readonly (string | null | undefined)[]): boolean {
	return tags.length === 0 && namedFields.every((field) => field === undefined || field === "");
}

/** Candidates at or above the inclusive threshold in reported order: highest score first, equal scores keeping config order because that is how the engines return them. The whole passing set comes back even when the cap cuts part of it off, because tie reporting covers candidates the cap removes. */
function passingInReportedOrder<T extends { score: number }>(candidates: readonly T[], threshold: number): T[] {
	return candidates.filter((candidate) => candidate.score >= threshold).sort((a, b) => b.score - a.score);
}

/** What one query can report about itself: everything observed plus the rows within the cap. closest is the highest-scoring candidate seen whether or not it passed, because a nothing-passed note names it. top_score and tied_count describe the passing set before the cap, so a tie is still reported when the cap can show only part of it. */
interface PassingSelection<T> {
	best_score: number;
	closest: T | undefined;
	emitted: T[];
	truncated: boolean;
	tie: boolean;
	top_score: number;
	tied_count: number;
}

function selectPassing<T extends { score: number }>(candidates: readonly T[], scoring: EffectiveScoring): PassingSelection<T> {
	const passing = passingInReportedOrder(candidates, scoring.threshold);
	let topScore = 0;
	for (const candidate of passing) if (candidate.score > topScore) topScore = candidate.score;
	let bestScore = 0;
	let closest: T | undefined;
	for (const candidate of candidates) {
		if (closest === undefined || candidate.score > bestScore) {
			bestScore = candidate.score;
			closest = candidate;
		}
	}
	// Scores are already rounded by the engines, so equality compares what would be reported.
	const tiedCount = passing.filter((candidate) => candidate.score === topScore).length;
	return {
		best_score: bestScore,
		closest,
		emitted: passing.slice(0, scoring.result_cap),
		truncated: passing.length > scoring.result_cap,
		tie: tiedCount > 1,
		top_score: topScore,
		tied_count: tiedCount,
	};
}

/** Notes come from one place each so wording stays consistent across the two tools. A status note belongs on the echo entry, which is where per-query state lives. */
function nothingPassedNote(id: string, threshold: number, bestScore: number, closestPath: string): string {
	if (closestPath === "") return `${id}: nothing passed and no candidate was scored for this query`;
	return `${id}: nothing passed, ${closestPath} scored ${bestScore}, which is below the inclusive threshold ${threshold}`;
}

function tieNote(id: string, count: number, score: number): string {
	return `${id}: ${count} rows share the top score ${score}, so the choice stays open for the user to resolve`;
}

function defaultChainNote(id: string, sourceLayer: string): string {
	const through = sourceLayer === "" ? "" : ` through ${sourceLayer}`;
	return `${id}: the query has no signal, so the default chain supplies this result at score 0 regardless of the threshold${through}`;
}

/** The config path naming a candidate, spelled the way every other reported path here is spelled, so a note can name the closest candidate rather than only its score. */
function complexityCandidatePath(row: ScoredComplexityRow): string {
	return `complexities.${row.complexity}`;
}

/** A row in reported shape from what the resolver returned plus the score that put it here. The resolver records notes on its own object because it does not know which query it belongs to; per-query status belongs to the echo entry, so the caller moves them there and leaves none on the row. */
function reportedRow(queryId: string, label: string, resolved: ResolvedRow, score: number, truncated: boolean, tied: boolean): ResultRow {
	const row: ResultRow = {
		queryId,
		label,
		provider: resolved.provider,
		model: resolved.model,
		thinking: resolved.thinking,
		parallel: resolved.parallel,
		score,
		truncated,
		source_layer: resolved.source_layer,
		field_layers: { ...resolved.field_layers },
	};
	if (tied) row.tie = true;
	return row;
}

/** The note written when rows outside the matched provider group were left out of a providers query. */
function outsideGroupNote(id: string): string {
	return `${id}: rows outside the matched provider group were left out`;
}

/** The provider keys a `provider` field names: every key that matches through nameMatches and has at least one model. A provider without models has no scored unit, so it is never a member and never answers. This is the only place the group is built; the complexities tool has no counterpart because its selection stays on scoring. */
function providerGroup(merged: MergedConfig, providerField: string): string[] {
	const wanted = comparable(providerField);
	const providersBlock = entryIn(merged.values, "providers") ?? {};
	return Object.keys(providersBlock).filter((key) => {
		const models = entryIn(entryIn(providersBlock, key), MODELS_SEGMENT);
		return models !== undefined && Object.keys(models).length > 0 && nameMatches(wanted, comparable(key));
	});
}

/** Rule 7 and 8: when no row in the group passes, the group member whose best row scored highest answers through its default chain. Members sharing that top score are all answered and reported as a tie. A default whose model names a provider outside the group, or a member without a usable `defaults.model`, gives a not-found note and no row; nothing throws. */
function answerThroughGroupDefaults(merged: MergedConfig, query: ProviderQueryInput, id: string, group: readonly string[], rows: readonly ScoredModelRow[], response: ToolResponse, echo: QueryEchoEntry): void {
	const memberScore = new Map<string, number>();
	for (const row of rows) memberScore.set(row.provider, Math.max(memberScore.get(row.provider) ?? 0, row.score));
	let top = -1;
	for (const score of memberScore.values()) if (score > top) top = score;
	const members = group.filter((key) => memberScore.get(key) === top);
	if (members.length === 0) return;
	const tied = members.length > 1;
	if (tied) {
		echo.tie = true;
		echo.notes.push(tieNote(id, members.length, top));
	}
	for (const member of members) {
		const resolved = resolveProviderRow(merged, { ...query, provider: member, model: undefined }, []);
		const defaultsPath = `providers.${member}.${DEFAULTS_SEGMENT}`;
		echo.notes.push(...resolved.notes);
		if (resolved.provider === null) continue;
		if (!group.some((key) => comparable(key) === comparable(resolved.provider ?? ""))) {
			echo.notes.push(`${id}: identity not found: ${defaultsPath}.${MODEL_FIELD} names provider ${resolved.provider}, which is outside the matched provider group`);
			continue;
		}
		echo.notes.push(`${id}: nothing in the matched provider group passed, so ${defaultsPath} answers at score ${top}`);
		response.results.push(reportedRow(id, query.label, resolved, top, false, tied));
	}
}

/** What one tool contributes to buildResponse: how its query is echoed, what counts as a signal, which candidates are scored, and how a candidate is resolved and reported. Provider-group filtering is not here; the providers tool supplies it through `prepare`. */
interface ResponseRules<Q extends { label: string; tags: readonly string[] }, C extends { score: number }> {
	echo(query: Q, id: string): QueryEchoEntry;
	hasNoSignals(query: Q): boolean;
	/** The candidates this query is scored over, plus an optional step that answers when none of them passed. Notes about candidates left out are pushed on the echo here. */
	prepare(query: Q, id: string, echo: QueryEchoEntry): { candidates: readonly C[]; onNothingPassed?: (response: ToolResponse) => void };
	resolve(query: Q, candidates: readonly C[]): ResolvedRow;
	report(query: Q, id: string, resolved: ResolvedRow, score: number, truncated: boolean, tied: boolean): ResultRow;
	closestPath(candidate: C): string;
}

/** The query loop both tools share: threshold, cap, ties, best_score, and note order. Labels are assumed already checked by checkQueryLabels, which refuses the whole call before anything is scored. Each query is echoed with its positional id in request order, then answered by its rows in reported order. Status notes come first on the entry, then each row's notes in emitted order. */
function buildResponse<Q extends { label: string; tags: readonly string[] }, C extends { score: number }>(queries: readonly Q[], scoring: EffectiveScoring, rules: ResponseRules<Q, C>): ToolResponse {
	const response: ToolResponse = { queries: [], effective_config: reportEffectiveConfig(scoring), results: [] };
	queries.forEach((query, index) => {
		const id = `q${index + 1}`;
		const echo = rules.echo(query, id);
		response.queries.push(echo);
		if (rules.hasNoSignals(query)) {
			// No signal means nothing to score, so the default chain answers instead of the threshold. An empty candidates list is exactly what resolveProviderRow and resolveComplexityRow read as "nothing matched".
			const resolved = rules.resolve(query, []);
			echo.notes.push(defaultChainNote(id, resolved.source_layer));
			echo.notes.push(...resolved.notes);
			response.results.push(rules.report(query, id, resolved, 0, false, false));
			return;
		}
		const { candidates, onNothingPassed } = rules.prepare(query, id, echo);
		const selection = selectPassing(candidates, scoring);
		echo.best_score = selection.best_score;
		echo.tie = selection.tie;
		if (selection.emitted.length === 0) {
			const closestPath = selection.closest === undefined ? "" : rules.closestPath(selection.closest);
			echo.notes.push(nothingPassedNote(id, scoring.threshold, selection.best_score, closestPath));
			onNothingPassed?.(response);
			return;
		}
		if (selection.tie) echo.notes.push(tieNote(id, selection.tied_count, selection.top_score));
		for (const candidate of selection.emitted) {
			const resolved = rules.resolve(query, [candidate]);
			echo.notes.push(...resolved.notes);
			const tied = selection.tie && candidate.score === selection.top_score;
			response.results.push(rules.report(query, id, resolved, candidate.score, selection.truncated, tied));
		}
	});
	return response;
}

/** Builds one providers call's response. A query naming a provider is scored over that provider group only; rows outside it are left out with a note, and a group where nothing passed is answered through the group's default chain. */
export function buildProviderResponse(merged: MergedConfig, queries: readonly ProviderQueryInput[], scoring: EffectiveScoring): ToolResponse {
	return buildResponse(queries, scoring, {
		echo: (query, id) => ({ id, label: query.label, tags: [...query.tags], best_score: 0, tie: false, notes: [], provider: query.provider ?? null, model: query.model ?? null }),
		hasNoSignals: (query) => hasNoSignals(query.tags, [query.provider, query.model]),
		prepare: (query, id, echo) => {
			const allRows = scoreProviderRows(merged, query, scoring);
			const group = query.provider ? providerGroup(merged, query.provider) : undefined;
			const rows = group === undefined ? allRows : allRows.filter((row) => group.includes(row.provider));
			if (rows.length < allRows.length) echo.notes.push(outsideGroupNote(id));
			return { candidates: rows, onNothingPassed: group === undefined ? undefined : (response) => answerThroughGroupDefaults(merged, query, id, group, rows, response, echo) };
		},
		resolve: (query, candidates) => resolveProviderRow(merged, query, candidates),
		report: (query, id, resolved, score, truncated, tied) => reportedRow(id, query.label, resolved, score, truncated, tied),
		closestPath: (candidate) => candidateIdentity(candidate).source_layer,
	});
}

/** A complexities row: the shared shape plus the two keys only this tool sets. role is written as the caller gave it because the tool schema requires it, so nothing here invents a value for an absent one; complexity is the entry resolution selected, which may differ from what the caller named. */
function reportedComplexityRow(queryId: string, label: string, role: string | undefined, resolved: ResolvedRow, score: number, truncated: boolean, tied: boolean): ResultRow {
	const row = reportedRow(queryId, label, resolved, score, truncated, tied);
	if (role !== undefined) row.role = role;
	row.complexity = resolved.complexity ?? null;
	return row;
}

/** Builds one complexities call's response through the same rules as the providers builder: threshold, cap, ties, best_score, and note order are shared, and only what counts as a signal differs. Its echo carries role where a providers echo carries provider and model. */
export function buildComplexityResponse(merged: MergedConfig, queries: readonly ComplexityQueryInput[], scoring: EffectiveScoring): ToolResponse {
	return buildResponse(queries, scoring, {
		echo: (query, id) => {
			const echo: QueryEchoEntry = { id, label: query.label, tags: [...query.tags], best_score: 0, tie: false, notes: [] };
			if (query.role !== undefined) echo.role = query.role;
			return echo;
		},
		hasNoSignals: (query) => hasNoSignals(query.tags, [query.complexity]),
		prepare: (query) => ({ candidates: scoreComplexityRows(merged, query, scoring) }),
		resolve: (query, candidates) => resolveComplexityRow(merged, query, candidates),
		report: (query, id, resolved, score, truncated, tied) => reportedComplexityRow(id, query.label, query.role, resolved, score, truncated, tied),
		closestPath: complexityCandidatePath,
	});
}

/** What one gate call gives every tool: the resolved path, the merged config with its origins, the effective scoring, and the refusal lines. */
export interface GateResult {
	/** The file named by ENV_PATH_NAME when it is set, otherwise the highest-priority root file that contributed, or an empty string when nothing was read. */
	path: string;
	ok: boolean;
	problems: string[];
	/** Reported, never fatal: only problems decide ok. */
	warnings: string[];
	/** Every root in priority order, which only the diagnostic tool reports to the caller. */
	sources: ConfigSource[];
	merged: MergedConfig;
	scoring: EffectiveScoring;
}

/** The gate body every entry point shares: merge what was read, then check values and cross-references. `namedPath` is the path an explicit single-file call used; otherwise the reported path is the env variable or the highest-priority root that contributed. */
function gateFromLoad(context: LoadContext, loaded: LoadResult, namedPath?: string): GateResult {
	const merged = mergeDocuments(loaded.documents);
	const problems = [...loaded.problems, ...checkValues(merged), ...checkCrossReferences(merged)];
	const contributed = loaded.sources.find((source) => source.status !== "absent");
	return {
		path: namedPath ?? envPathFor(context) ?? contributed?.path ?? "",
		ok: problems.length === 0,
		problems,
		warnings: [...loaded.warnings],
		sources: loaded.sources.map((source) => ({ ...source })),
		merged,
		scoring: isPlainMap(merged.values.scoring) ? effectiveScoring(merged.values.scoring) : scoringBase(),
	};
}

/** One validation entry point for all three tools: resolve the path, read once, merge, check. No tool accepts a config another would reject. */
export function checkConfig(context: LoadContext): GateResult {
	return gateFromLoad(context, loadConfigFiles(context));
}

/* Single-file mode for the CLI: one named file through the same gate, so the check action cannot decide differently about a file than any tool
   would. The caller names the file explicitly, which is why this mode reads only it and consults no root — the roots belong to the resolution
   order, and a file named by name is treated as named-by-user, so a read or parse failure is a problem here too. */
export function checkConfigFile(context: LoadContext, path: string): GateResult {
	const resolved = resolve(context.cwd, path);
	return gateFromLoad(context, loadNamedFile(resolved), resolved);
}

function envPathFor(context: LoadContext): string | undefined {
	const envPath = context.env[ENV_PATH_NAME];
	return envPath ? resolve(context.cwd, envPath) : undefined;
}

/** A configured default model as the config writes it. Both names are required together, so the field is either complete or absent. */
export interface CheckDefaultModel {
	provider: string;
	id: string;
}

/* The top-level defaults exactly as they merged. Nothing is invented for a field no file set, which is why an unset model default reports null
   rather than a value Pi would have chosen itself. A present value is reported as written; the gate has already refused anything outside its
   vocabulary, so what reaches here is what the file actually held. */
export interface CheckDefaultsReport {
	model: CheckDefaultModel | null;
	thinking: string | null;
	parallel: number | null;
	complexity: string | null;
}

/** effective_config in the diagnostic tool's shape: the resolved scoring plus the merged top-level defaults. The query tools report only what a scored call used; this is the whole config as it resolves. */
export interface CheckEffectiveConfig extends EffectiveScoring {
	defaults: CheckDefaultsReport;
}

/** One provider in the inventory: its name as written plus the model ids defined under it. */
export interface CheckProviderEntry {
	provider: string;
	models: string[];
}

/** What orchestrate_check returns: the flat inventory of names, tags and roles, the effective config, sources, ok and problems. It scores nothing, so every array is ordered by name instead of score and no query term reaches any part of it. Names are reported exactly as the config writes them because the caller copies them back into a query. On problems the same shape is returned with whatever parsed, since there is nothing to refuse. */
export interface CheckResponse {
	ok: boolean;
	sources: ConfigSource[];
	effective_config: CheckEffectiveConfig;
	providers: CheckProviderEntry[];
	complexities: string[];
	roles: string[];
	tags: string[];
	problems: string[];
}

/** Unique names in sorted order. Only strings are names, so an entry the validator already refused contributes nothing here. */
function sortedNames(names: readonly string[]): string[] {
	return [...new Set(names)].sort();
}

/** Tag entries as written. An element that is not a string contributes nothing, for the same reason comparableTags skips one: element types belong to the tool schema, not to an inventory read. */
function tagEntries(block: Record<string, unknown>): string[] {
	return Array.isArray(block.tags) ? block.tags.filter((entry) => typeof entry === "string") : [];
}

/** The merged top-level defaults as they resolve. Shorthand was normalised before merging, so both spellings of `model` read the same way here. */
function reportCheckDefaults(values: Record<string, unknown>): CheckDefaultsReport {
	const defaults = entryIn(values, DEFAULTS_SEGMENT) ?? {};
	const model = isPlainMap(defaults[MODEL_FIELD]) ? defaults[MODEL_FIELD] : undefined;
	const thinking = defaults[THINKING_FIELD];
	const parallel = defaults[PARALLEL_FIELD];
	return {
		model: model === undefined || typeof model.provider !== "string" || typeof model.id !== "string" ? null : { provider: model.provider, id: model.id },
		thinking: typeof thinking === "string" ? thinking : null,
		parallel: typeof parallel === "number" ? parallel : null,
		complexity: typeof defaults.complexity === "string" ? defaults.complexity : null,
	};
}

/** Build the check response from a gate result. Roles come from every `agents` block under a complexity, tags from every tag list at either level plus each complexity's own, and names from the merged keys — all deduplicated by exact string. */
export function buildCheckResponse(gate: GateResult): CheckResponse {
	const values = gate.merged.values;
	const providersBlock = entryIn(values, "providers") ?? {};
	const complexitiesBlock = entryIn(values, "complexities") ?? {};
	const roleNames: string[] = [];
	const tagValues: string[] = [];
	for (const entry of Object.values(complexitiesBlock)) {
		if (!isPlainMap(entry)) continue;
		roleNames.push(...Object.keys(entryIn(entry, AGENTS_SEGMENT) ?? {}));
		tagValues.push(...tagEntries(entry));
	}
	for (const entry of Object.values(providersBlock)) {
		if (!isPlainMap(entry)) continue;
		tagValues.push(...tagEntries(entry));
		for (const model of Object.values(entryIn(entry, MODELS_SEGMENT) ?? {})) {
			if (isPlainMap(model)) tagValues.push(...tagEntries(model));
		}
	}
	return {
		ok: gate.ok,
		sources: gate.sources.map((source) => ({ ...source })),
		effective_config: { threshold: gate.scoring.threshold, result_cap: gate.scoring.result_cap, weights: structuredClone(gate.scoring.weights), defaults: reportCheckDefaults(values) },
		providers: sortedNames(Object.keys(providersBlock)).map((provider) => ({
			provider,
			models: sortedNames(Object.keys(entryIn(providersBlock[provider], MODELS_SEGMENT) ?? {})),
		})),
		complexities: sortedNames(Object.keys(complexitiesBlock)),
		roles: sortedNames(roleNames),
		tags: sortedNames(tagValues),
		problems: [...gate.problems],
	};
}
