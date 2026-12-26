// The config gate: key and value checks, cross-reference checks, the effective scoring, and the entry points
// (`checkConfig`, `checkConfigFile`) every tool and the CLI share, so no tool accepts a config another would refuse.
// Element types of query input belong to the tool schema; this module checks what a config file holds.

import { resolve } from "node:path";
import { isObject } from "../../lib/objects.ts";
import {
	COMPLEXITY_FIELD,
	MODEL_FIELD,
	PARALLEL_FIELD,
	QUERY_SCORES,
	SCORE_GROUPS,
	TAGS_FIELD,
	THINKING_FIELD,
	THINKING_VOCABULARY,
} from "./constants.ts";
import { envConfigPath, loadConfigFiles, loadNamedFile, type ConfigSource, type LoadContext, type LoadResult } from "./load.ts";
import { fieldOrigin, fillMissing, mergeDocuments, type MergedConfig } from "./merge.ts";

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
function reportUnlessMapping(value: unknown, fieldPath: string, holds: string, report: ProblemLine): value is Record<string, unknown> {
	if (isObject(value)) return true;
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
	if (!isObject(value)) {
		report(fieldPath, `must be a mapping of ${MODEL_ID_KEYS.join(" and ")}`);
		return;
	}
	for (const key of Object.keys(value)) if (!MODEL_ID_KEYS.includes(key)) unknownKey(`${fieldPath}.${key}`, MODEL_ID_KEYS, report);
	if (!Object.hasOwn(value, "provider") || !Object.hasOwn(value, "id")) report(fieldPath, "must name provider and id together");
}

/** The value check for one known attribute key. */
function checkAttributeValue(key: string, value: unknown, fieldPath: string, report: ProblemLine): void {
	if (key === MODEL_FIELD) checkModelObject(value, fieldPath, report);
	else if (key === COMPLEXITY_FIELD) {
		if (typeof value !== "string") report(fieldPath, "must be a string naming a complexity");
	} else if (key === TAGS_FIELD) checkTags(value, fieldPath, report);
	else if (key === THINKING_FIELD) {
		if (typeof value !== "string" || !(THINKING_VOCABULARY as readonly string[]).includes(value)) report(fieldPath, `must be one of ${allowedList(THINKING_VOCABULARY)}`);
	} else if (key === PARALLEL_FIELD && !parallelValue(value)) report(fieldPath, "must be an integer, -1 or 1 or greater");
}

/** One block whose entries are attributes: a model object, a thinking level, a parallel ceiling. */
function checkAttributeBlock(block: Record<string, unknown>, path: string, allowed: readonly string[], report: ProblemLine): void {
	for (const [key, value] of Object.entries(block)) {
		const fieldPath = `${path}.${key}`;
		if (allowed.includes(key)) checkAttributeValue(key, value, fieldPath, report);
		else unknownKey(fieldPath, allowed, report);
	}
}

/** Weight groups and their keys come from the built-in constants, so there is no second list to drift apart. */
function checkWeightGroups(weights: Record<string, unknown>, report: ProblemLine): void {
	for (const [group, awards] of Object.entries(weights)) {
		const groupPath = `scoring.weights.${group}`;
		const baseGroup = SCORE_GROUPS[group];
		if (!isObject(baseGroup)) {
			unknownKey(groupPath, Object.keys(QUERY_SCORES).filter((name) => name !== "threshold" && name !== "result_cap"), report);
			continue;
		}
		if (!reportUnlessMapping(awards, groupPath, "award names to numbers", report)) continue;
		for (const [award, weight] of Object.entries(awards)) {
			const awardPath = `${groupPath}.${award}`;
			if (!Object.hasOwn(baseGroup, award)) unknownKey(awardPath, Object.keys(baseGroup), report);
			else if (!weightValue(weight)) report(awardPath, "must be a number in (0, 1]");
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
		if (reportUnlessMapping(value, fieldPath, "weight groups to award tables", report)) checkWeightGroups(value, report);
	}
}

/** One field of a provider or complexity entry: tags, defaults, or the `models` or `agents` table below it. */
function checkEntryField(isProviders: boolean, field: string, value: unknown, fieldPath: string, allowed: readonly string[], report: ProblemLine): void {
	if (!allowed.includes(field)) return unknownKey(fieldPath, allowed, report);
	if (field === TAGS_FIELD) return checkTags(value, fieldPath, report);
	if (field === "defaults") {
		if (reportUnlessMapping(value, fieldPath, joinNames(DEFAULTS_KEYS), report)) checkAttributeBlock(value, fieldPath, DEFAULTS_KEYS, report);
		return;
	}
	// `models` or `agents`. A model id or a role name is free-form, so only its own keys are checked, never the name itself.
	if (!reportUnlessMapping(value, fieldPath, isProviders ? "model ids to model entries" : "role names to role entries", report)) return;
	const subEntryHolds = isProviders ? "tags, thinking and parallel" : "model, thinking and parallel";
	const subKeys = ENTRY_KEYS[isProviders ? "models" : "agents"];
	for (const [entryName, subEntry] of Object.entries(value)) {
		const entryPath = `${fieldPath}.${entryName}`;
		if (reportUnlessMapping(subEntry, entryPath, subEntryHolds, report)) checkAttributeBlock(subEntry, entryPath, subKeys, report);
	}
}

/** The `providers` or `complexities` top-level block: a mapping of names to entries. */
function checkEntriesBlock(isProviders: boolean, key: string, block: unknown, report: ProblemLine): void {
	if (!reportUnlessMapping(block, key, isProviders ? "provider names to provider entries" : "complexity names to complexity entries", report)) return;
	const allowed = isProviders ? PROVIDER_KEYS : COMPLEXITY_KEYS;
	for (const [name, entry] of Object.entries(block)) {
		const path = `${key}.${name}`;
		if (!reportUnlessMapping(entry, path, joinNames(allowed), report)) continue;
		for (const [field, value] of Object.entries(entry)) checkEntryField(isProviders, field, value, `${path}.${field}`, allowed, report);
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
			if (reportUnlessMapping(block, key, joinNames(SCORING_KEYS), report)) checkScoringBlock(block, report);
			continue;
		}
		if (key === "defaults") {
			const keys = [...DEFAULTS_KEYS, COMPLEXITY_FIELD];
			if (reportUnlessMapping(block, key, joinNames(keys), report)) checkAttributeBlock(block, key, keys, report);
			continue;
		}
		checkEntriesBlock(key === "providers", key, block, report);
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
		if (!isObject(value) || !Object.hasOwn(value, "provider") || !Object.hasOwn(value, "id")) return;
		const providerName = String(value.provider);
		const modelId = String(value.id);
		if (!isObject(providersBlock) || !isObject(providersBlock[providerName])) {
			report(fieldPath, `names provider ${providerName}, which is not defined under providers`);
			return;
		}
		if (!isObject(providersBlock[providerName].models) || !Object.hasOwn(providersBlock[providerName].models, modelId)) {
			report(fieldPath, `names model id ${modelId}, which is not defined under providers.${providerName}.models`);
		}
	}

	/** Only the model field of an attribute block carries a reference; thinking and parallel are values, not names. */
	function resolveAttributeBlock(block: unknown, path: string): void {
		if (isObject(block)) resolveModel(`${path}.${MODEL_FIELD}`, block[MODEL_FIELD]);
	}

	/** The top-level defaults block is the only one that names a complexity. */
	function resolveTopDefaults(block: Record<string, unknown>): void {
		if (typeof block.complexity === "string") {
			const name = block.complexity;
			if (!isObject(complexitiesBlock) || !Object.hasOwn(complexitiesBlock, name)) {
				report("defaults.complexity", `names complexity ${name}, which is not defined under complexities`);
			}
		}
		resolveAttributeBlock(block, "defaults");
	}

	/** One named entry of `providers` or `complexities`. */
	function resolveEntry(key: string, name: string, entry: Record<string, unknown>): void {
		const path = `${key}.${name}`;
		// A shorthand `defaults.model: <id>` was normalised to `{ provider, id }` before merge, so it resolves here like any other model object.
		resolveAttributeBlock(entry.defaults, `${path}.defaults`);
		if (key === "complexities" && isObject(entry.agents)) {
			for (const [role, roleEntry] of Object.entries(entry.agents)) resolveAttributeBlock(roleEntry, `${path}.agents.${role}`);
		}
	}

	for (const [key, block] of Object.entries(merged.values)) {
		if (!isObject(block)) continue;
		if (key === "defaults") {
			resolveTopDefaults(block);
			continue;
		}
		for (const [name, entry] of Object.entries(block)) if (isObject(entry)) resolveEntry(key, name, entry);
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
	for (const [group, awards] of Object.entries(QUERY_SCORES)) if (isObject(awards)) base.weights[group] = structuredClone(awards) as Record<string, number>;
	return base;
}

/** Deep merge of a consumer's `scoring` block over the constants; any key it leaves out takes the constant. Uses the same field-by-field rule as the roots. */
export function effectiveScoring(scoring: Record<string, unknown>): EffectiveScoring {
	const effective: Record<string, unknown> = {};
	// The consumer wins each field it names, so its block is filled first and the constants fill only what is left.
	fillMissing(effective, scoring, [], "", {});
	fillMissing(effective, { ...scoringBase() }, [], "", {});
	// Not narrowed by a guard on purpose: checkValues reports a malformed scoring block as a problem, and the diagnostic must still be able
	// to build its response from it, so a throw here would hide that report.
	return effective as unknown as EffectiveScoring;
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
		path: namedPath ?? envConfigPath(context) ?? contributed?.path ?? "",
		ok: problems.length === 0,
		problems,
		warnings: [...loaded.warnings],
		sources: loaded.sources.map((source) => ({ ...source })),
		merged,
		scoring: isObject(merged.values.scoring) ? effectiveScoring(merged.values.scoring) : scoringBase(),
	};
}

/** One validation entry point for all three tools: resolve the path, read once, merge, check. */
export function checkConfig(context: LoadContext): GateResult {
	return gateFromLoad(context, loadConfigFiles(context));
}

/** Single-file mode for the CLI: one named file through the same gate. The file is treated as named by the user, so a read or parse failure is a problem here too. */
export function checkConfigFile(context: LoadContext, path: string): GateResult {
	const resolved = resolve(context.cwd, path);
	return gateFromLoad(context, loadNamedFile(resolved), resolved);
}
