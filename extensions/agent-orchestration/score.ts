// Scoring engines for the providers tool (one model row per provider/model id) and the complexities tool (one entry per
// complexity). Neither the threshold nor the cap is applied here: `selectPassing` in results.ts owns those, so every row
// walked from the config comes back with whatever score it earned, including one below the threshold. Explicit name
// fields add score only; they never filter rows here.

import { isObject } from "../../lib/objects.ts";
import type { EffectiveScoring } from "./validate.ts";
import type { MergedConfig } from "./merge.ts";
import { comparable, largestAward, nameMatches, normalizedTerms } from "./terms.ts";

/** A providers query's signals: the optional explicit name fields and the tag terms. The two override fields are layer 1 of the fill order, so only resolution reads them. */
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

/** A complexities query's signals. Only the name field and the tag terms reach the score; the role is carried for the caller that resolves the entry later, and the override fields only matter to resolution. */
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

/** One model row read from the merged config: the names as written, their case-insensitive forms, and the two tag lists, the row's own first and the parent provider's as fallback. */
interface ModelRowSignals {
	provider: string;
	model: string;
	providerName: string;
	modelName: string;
	ownTags: string[];
	parentTags: string[];
}

/** One complexity entry read from the merged config. An entry that is not a mapping has no tags, so it scores on its name alone. */
interface ComplexityRowSignals {
	complexity: string;
	name: string;
	tags: string[];
}

/** Award totals are sums of float weights, so three 0.2 awards would otherwise read as 0.6000000000000001. Reported scores are rounded to this many decimals after the clamp at 1.0. */
const SCORE_DECIMALS = 9;

function reportedScore(total: number): number {
	return Number(Math.min(total, 1).toFixed(SCORE_DECIMALS));
}

/** Tag entries compared as written apart from case. A non-string entry contributes nothing: nothing here invents a tag. */
function comparableTags(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((entry) => typeof entry === "string").map(comparable) : [];
}

/** The award the explicit name fields give one row. When both fields match the same row the pair awards `provider_model` in total, replacing the two single-name awards rather than adding to them. */
function fieldAward(row: ModelRowSignals, providerField: string, modelField: string, weights: EffectiveScoring["weights"]): number {
	const providerHit = providerField !== "" && nameMatches(providerField, row.providerName);
	const modelHit = modelField !== "" && nameMatches(modelField, row.modelName);
	if (providerHit && modelHit) return weights.provider.provider_model;
	if (providerHit) return weights.provider.provider;
	if (modelHit) return weights.provider.model;
	return 0;
}

/** The highest single award one normalised term takes against one row: the maximum of everything it qualifies for. Membership counts once whichever tag list answers. */
function termAward(term: string, row: ModelRowSignals, weights: EffectiveScoring["weights"]): number {
	const qualified: number[] = [];
	if (term === row.providerName) qualified.push(weights.provider.provider); // exact equality with a provider name
	if (term === row.modelName) qualified.push(weights.provider.model); // exact equality with a model name
	if (row.ownTags.includes(term) || row.parentTags.includes(term)) qualified.push(weights.shared.tags);
	if (nameMatches(term, row.modelName) || nameMatches(term, row.providerName)) qualified.push(weights.shared.name_partial);
	return largestAward(qualified);
}

/** Score every model row under providers against one query's signals. A provider with no models block contributes no row. Rows come back in config order, unsorted and unfiltered. */
export function scoreProviderRows(merged: MergedConfig, signals: ProviderQuerySignals, scoring: EffectiveScoring): ScoredModelRow[] {
	const providerField = comparable(signals.provider ?? "");
	const modelField = comparable(signals.model ?? "");
	// Terms are skipped at the point the engine uses them.
	const terms = normalizedTerms(signals.tags);
	const rows: ScoredModelRow[] = [];
	const providersBlock = isObject(merged.values.providers) ? merged.values.providers : {};
	for (const [providerName, provider] of Object.entries(providersBlock)) {
		if (!isObject(provider)) continue;
		const modelsBlock = isObject(provider.models) ? provider.models : {};
		const parentTags = comparableTags(provider.tags);
		for (const [modelId, modelEntry] of Object.entries(modelsBlock)) {
			const entry = isObject(modelEntry) ? modelEntry : {};
			const row: ModelRowSignals = { provider: providerName, model: modelId, providerName: comparable(providerName), modelName: comparable(modelId), ownTags: comparableTags(entry.tags), parentTags };
			let total = fieldAward(row, providerField, modelField, scoring.weights);
			for (const term of terms) total += termAward(term, row, scoring.weights);
			rows.push({ provider: providerName, model: modelId, score: reportedScore(total) });
		}
	}
	return rows;
}

/** The award the explicit complexity field gives one row. Exact equality earns `exact`; a substring hit in either direction earns `partial`. Like the provider fields it stacks with the tag-term awards instead of competing with them. */
function complexityFieldAward(row: ComplexityRowSignals, field: string, weights: EffectiveScoring["weights"]): number {
	if (field === "") return 0;
	if (field === row.name) return weights.complexity.exact;
	return nameMatches(field, row.name) ? weights.complexity.partial : 0;
}

/** The highest single award one normalised term takes against one complexity entry. A term never earns `complexity.partial`: that award belongs to the explicit field alone. Same max rule as the providers engine. */
function complexityTermAward(term: string, row: ComplexityRowSignals, weights: EffectiveScoring["weights"]): number {
	const qualified: number[] = [];
	if (term === row.name) qualified.push(weights.complexity.exact); // exact equality with the complexity name
	if (row.tags.includes(term)) qualified.push(weights.shared.tags);
	if (nameMatches(term, row.name)) qualified.push(weights.shared.name_partial);
	return largestAward(qualified);
}

/** Score every complexity entry under complexities against one query's signals. Role presence does not score: it selects an entry inside a matched complexity afterwards. Rows come back in config order, unsorted and unfiltered. */
export function scoreComplexityRows(merged: MergedConfig, signals: ComplexityQuerySignals, scoring: EffectiveScoring): ScoredComplexityRow[] {
	const field = comparable(signals.complexity ?? "");
	const terms = normalizedTerms(signals.tags);
	const rows: ScoredComplexityRow[] = [];
	const complexitiesBlock = isObject(merged.values.complexities) ? merged.values.complexities : {};
	for (const [name, entry] of Object.entries(complexitiesBlock)) {
		const row: ComplexityRowSignals = { complexity: name, name: comparable(name), tags: comparableTags(isObject(entry) ? entry.tags : undefined) };
		let total = complexityFieldAward(row, field, scoring.weights);
		for (const term of terms) total += complexityTermAward(term, row, scoring.weights);
		rows.push({ complexity: name, score: reportedScore(total) });
	}
	return rows;
}
