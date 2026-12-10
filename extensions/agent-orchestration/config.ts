// Config file discovery and parsing, the built-in scoring defaults, the scoring engines for provider model rows and complexity entries, and the thinking vocabulary for agent-orchestration.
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
};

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

export interface ConfigSource {
	root: SourceEntryRoot;
	path: string;
	/** True only when the file's contents were parsed into documents. */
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
		source.reason = `could not be read: ${describeError(error)}`;
		if (namedByEnv) result.problems.push(`${source.path}: ${source.reason}`);
		return;
	}
	let values: Record<string, unknown>;
	try {
		values = parseYaml(text);
	} catch (error) {
		const detail = describeError(error);
		source.reason = `could not be parsed: ${detail}`;
		result.problems.push(`${source.path}: ${detail}`);
		return;
	}
	source.read = true;
	source.reason = "";
	result.documents.push({ source, values });
}

/** A plain mapping merges field by field. Arrays and scalars do not. */
function isPlainMap(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A model object is one value: it is replaced whole, never merged into another model object. */
const MODEL_FIELD = "model";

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
function fillMissing(target: Record<string, unknown>, incoming: Record<string, unknown>, path: string, origin: string, origins: Record<string, string>): void {
	for (const [key, value] of Object.entries(incoming)) {
		const fieldPath = path === "" ? key : `${path}.${key}`;
		if (!Object.hasOwn(target, key)) {
			target[key] = structuredClone(value);
			origins[fieldPath] = origin;
			continue;
		}
		if (isPlainMap(target[key]) && isPlainMap(value) && key !== MODEL_FIELD) {
			fillMissing(target[key], value, fieldPath, origin, origins);
		}
	}
}

export function loadConfigFiles(context: LoadContext): LoadResult {
	const result: LoadResult = { ok: false, problems: [], warnings: [], sources: [], documents: [] };
	const envPath = context.env[ENV_PATH_NAME];
	if (envPath) {
		const source: ConfigSource = { root: ENV_PATH_NAME, path: resolve(context.cwd, envPath), read: false, reason: "file not present" };
		result.sources.push(source);
		recordRead(result, source, true);
		result.ok = result.problems.length === 0;
		return result;
	}
	for (const { root, dir } of rootsInPriorityOrder(context)) {
		const source: ConfigSource = { root, path: join(dir, `${CONFIG_BASENAME}.yaml`), read: false, reason: "file not present" };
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

/** Merge the parsed documents field by field, highest priority first. Unknown keys are not checked here; they are refused on the merged result in ao-config-validate. */
export function mergeDocuments(documents: ParsedDocument[]): MergedConfig {
	const merged: Record<string, unknown> = {};
	const origins: Record<string, string> = {};
	for (const document of documents) {
		// Shorthand is normalised per file before merging, so an atomic model object from a higher-priority root replaces it whole.
		fillMissing(merged, normalizeProviderShorthand(document.values), "", document.source.path, origins);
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

function safeInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value);
}

// Range checks as stated in the plan: weights in (0, 1], threshold in (0, 1), cap an integer of 1 or more,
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
		else if (key === THINKING_FIELD) {
			if (!(THINKING_VOCABULARY as readonly string[]).includes(String(value))) report(fieldPath, `must be one of ${allowedList(THINKING_VOCABULARY)}`);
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
		if (!isPlainMap(value)) continue;
		for (const [group, awards] of Object.entries(value)) {
			const groupPath = `scoring.weights.${group}`;
			const baseGroup = QUERY_SCORES[group as keyof typeof QUERY_SCORES];
			if (!isPlainMap(baseGroup)) {
				unknownKey(groupPath, Object.keys(QUERY_SCORES).filter((name) => name !== "threshold" && name !== "result_cap"), report);
				continue;
			}
			if (!isPlainMap(awards)) continue;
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
		// A block that is not a mapping has nothing to walk; a name pointing into one resolves as missing in the cross-reference pass.
		if (!isPlainMap(block)) continue;
		if (key === "scoring") {
			checkScoringBlock(block, report);
			continue;
		}
		if (key === "defaults") {
			checkAttributeBlock(block, "defaults", [...DEFAULTS_KEYS, "complexity"], report);
			continue;
		}
		for (const [name, entry] of Object.entries(block)) {
			if (!isPlainMap(entry)) continue;
			const path = `${key}.${name}`;
			const allowed = key === "providers" ? PROVIDER_KEYS : COMPLEXITY_KEYS;
			for (const [field, value] of Object.entries(entry)) {
				if (!allowed.includes(field)) {
					unknownKey(`${path}.${field}`, allowed, report);
					continue;
				}
				if (!isPlainMap(value)) continue;
				if (field === "defaults") {
					checkAttributeBlock(value, `${path}.defaults`, DEFAULTS_KEYS, report);
					continue;
				}
				// A model id or a role name is free-form, so only its own keys are checked, never the name itself.
				for (const [entryName, subEntry] of Object.entries(value)) {
					if (isPlainMap(subEntry)) checkAttributeBlock(subEntry, `${path}.${field}.${entryName}`, ENTRY_KEYS[field], report);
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
			if (Object.hasOwn(block, "complexity")) {
				const name = String(block.complexity);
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
	fillMissing(effective, scoring, "", "", {});
	fillMissing(effective, scoringBase(), "", "", {});
	return effective as EffectiveScoring;
}

// Scoring for the providers tool. The scored unit is one model row: a provider plus one of its model ids. Neither the
// threshold nor the cap is applied here — ao-results owns those — so every model row walked from the config comes back
// with whatever score it earned, including a score below the threshold. Explicit name fields add score only; they never
// filter rows out, so a row under another provider stays a candidate.

/** A providers query's signals: the optional explicit name fields and the tag terms. Presence and type belong to the tool schema; this reads what is present. */
export interface ProviderQuerySignals {
	provider?: string;
	model?: string;
	tags: readonly string[];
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

/** The highest single award one normalised term takes against one row. A term can qualify for several awards at once — exact equality with a name is also a substring hit, and tag membership can sit alongside one — so the rule is the maximum of everything it qualifies for, not the first branch in source order. Nothing enforces the built-in size order between groups: every award accepts any weight in (0, 1], so a config that reverses two values must still get the higher one. Membership counts once whichever list answers, and the parent list speaks only for a term the row does not carry. A term that hits nothing awards 0. */
function termAward(term: string, row: ModelRowSignals, weights: EffectiveScoring["weights"]): number {
	const qualified = [0];
	if (term === row.providerName) qualified.push(weights.provider.provider); // exact equality with a provider name
	if (term === row.modelName) qualified.push(weights.provider.model); // exact equality with a model name
	// The row reads its own tags first; the parent list answers only for a term the row does not carry. Either way the term earns membership once.
	if (row.ownTags.includes(term) || row.parentTags.includes(term)) qualified.push(weights.shared.tags);
	if (nameMatches(term, row.modelName) || nameMatches(term, row.providerName)) qualified.push(weights.shared.name_partial);
	return Math.max(...qualified);
}

/** Score every model row under providers against one query's signals. A provider with no models block has no scored unit and contributes no row. Rows come back in config order, unsorted and unfiltered: sorting, threshold, cap, and ties belong to ao-results. */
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
// threshold nor the cap is applied here — ao-results owns those — so every complexity entry walked from the config comes
// back with whatever score it earned, including a score below the threshold. Role presence does not score: it selects
// which entry inside a matched complexity supplies values afterwards, so nothing here reads it.

/** A complexities query's signals: the optional explicit name field, the tag terms, and the role. Only the first two reach the score; the role is carried through for the caller that resolves the entry later. Presence and type belong to the tool schema; this reads what is present. */
export interface ComplexityQuerySignals {
	complexity?: string;
	role?: string;
	tags: readonly string[];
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
	const qualified = [0];
	if (term === row.name) qualified.push(weights.complexity.exact); // exact equality with the complexity name
	if (row.tags.includes(term)) qualified.push(weights.shared.tags);
	if (nameMatches(term, row.name)) qualified.push(weights.shared.name_partial);
	return Math.max(...qualified);
}

/** Score every complexity entry under complexities against one query's signals. Rows come back in config order, unsorted and unfiltered: sorting, threshold, cap, ties, and the role lookup belong to ao-results. */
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

/** One validation entry point for all three tools: resolve the path, read once, merge, check. No tool accepts a config another would reject. */
export function checkConfig(context: LoadContext): GateResult {
	const loaded = loadConfigFiles(context);
	const merged = mergeDocuments(loaded.documents);
	const problems = [...loaded.problems, ...checkValues(merged), ...checkCrossReferences(merged)];
	const contributed = loaded.sources.find((source) => source.read || source.reason.startsWith("could not"));
	return {
		path: envPathFor(context) ?? contributed?.path ?? "",
		ok: problems.length === 0,
		problems,
		warnings: [...loaded.warnings],
		sources: loaded.sources.map((source) => ({ ...source })),
		merged,
		scoring: isPlainMap(merged.values.scoring) ? effectiveScoring(merged.values.scoring) : scoringBase(),
	};
}

function envPathFor(context: LoadContext): string | undefined {
	const envPath = context.env[ENV_PATH_NAME];
	return envPath ? resolve(context.cwd, envPath) : undefined;
}
