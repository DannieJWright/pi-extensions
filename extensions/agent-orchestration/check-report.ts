// The diagnostic tool's response: a flat inventory of names, tags and roles, the effective config, sources, ok and
// problems. It scores nothing, so every array is ordered by name and no query term reaches any part of it. It lives
// apart from check.ts so the CLI stays a thin edge.

import { isObject } from "../../lib/objects.ts";
import { AGENTS_SEGMENT, DEFAULTS_SEGMENT, MODEL_FIELD, MODELS_SEGMENT, PARALLEL_FIELD, THINKING_FIELD } from "./constants.ts";
import type { ConfigSource } from "./load.ts";
import { entryIn } from "./resolve.ts";
import type { EffectiveScoring, GateResult } from "./validate.ts";

/** A configured default model as the config writes it. Both names are required together, so the field is either complete or absent. */
export interface CheckDefaultModel {
	provider: string;
	id: string;
}

/** The top-level defaults exactly as they merged. A field no file set reports null, never a value Pi would have chosen itself. A present value is reported as written, because the gate already refused anything outside its vocabulary. */
export interface CheckDefaultsReport {
	model: CheckDefaultModel | null;
	thinking: string | null;
	parallel: number | null;
	complexity: string | null;
}

/** effective_config in the diagnostic tool's shape: the resolved scoring plus the merged top-level defaults. */
export interface CheckEffectiveConfig extends EffectiveScoring {
	defaults: CheckDefaultsReport;
}

/** One provider in the inventory: its name as written plus the model ids defined under it. */
export interface CheckProviderEntry {
	provider: string;
	models: string[];
}

/** What orchestrate_check returns. Names are reported exactly as the config writes them because the caller copies them back into a query. On problems the same shape is returned with whatever parsed, since there is nothing to refuse. */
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

/** Unique names in sorted order. */
function sortedNames(names: readonly string[]): string[] {
	return [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Tag entries as written. A non-string element contributes nothing: element types belong to the tool schema, not to an inventory read. */
function tagEntries(block: Record<string, unknown>): string[] {
	return Array.isArray(block.tags) ? block.tags.filter((entry) => typeof entry === "string") : [];
}

/** The merged top-level defaults as they resolve. Shorthand was normalised before merging, so both spellings of `model` read the same way here. */
function reportCheckDefaults(values: Record<string, unknown>): CheckDefaultsReport {
	const defaults = entryIn(values, DEFAULTS_SEGMENT) ?? {};
	const model = isObject(defaults[MODEL_FIELD]) ? defaults[MODEL_FIELD] : undefined;
	const thinking = defaults[THINKING_FIELD];
	const parallel = defaults[PARALLEL_FIELD];
	return {
		model: model === undefined || typeof model.provider !== "string" || typeof model.id !== "string" ? null : { provider: model.provider, id: model.id },
		thinking: typeof thinking === "string" ? thinking : null,
		parallel: typeof parallel === "number" ? parallel : null,
		complexity: typeof defaults.complexity === "string" ? defaults.complexity : null,
	};
}

/** Role names and tag values gathered from the complexities block and the providers block (with each provider's models). */
function collectRolesAndTags(providersBlock: Record<string, unknown>, complexitiesBlock: Record<string, unknown>): { roleNames: string[]; tagValues: string[] } {
	const roleNames: string[] = [];
	const tagValues: string[] = [];
	for (const entry of Object.values(complexitiesBlock)) {
		if (!isObject(entry)) continue;
		roleNames.push(...Object.keys(entryIn(entry, AGENTS_SEGMENT) ?? {}));
		tagValues.push(...tagEntries(entry));
	}
	for (const entry of Object.values(providersBlock)) {
		if (!isObject(entry)) continue;
		tagValues.push(...tagEntries(entry));
		for (const model of Object.values(entryIn(entry, MODELS_SEGMENT) ?? {})) {
			if (isObject(model)) tagValues.push(...tagEntries(model));
		}
	}
	return { roleNames, tagValues };
}

/** Build the check response from a gate result. Roles come from every `agents` block under a complexity, tags from every tag list at either level plus each complexity's own, and names from the merged keys, all deduplicated by exact string. */
export function buildCheckResponse(gate: GateResult): CheckResponse {
	const values = gate.merged.values;
	const providersBlock = entryIn(values, "providers") ?? {};
	const complexitiesBlock = entryIn(values, "complexities") ?? {};
	const { roleNames, tagValues } = collectRolesAndTags(providersBlock, complexitiesBlock);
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
