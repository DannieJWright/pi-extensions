// Resolution turns one scored candidate into the values a caller dispatches with. Identity is fixed first, then each
// attribute field fills down its own chain, taking the first layer that defines it. Nothing here invents a value: a
// field no layer defines stays null with an unresolved note, and an identity nothing supplies stays null with a
// not-found note. Shape belongs to the gate (validate.ts), which runs before anything is scored, so whatever reaches
// here is used exactly as written. Threshold, cap, ties and per-query reporting belong to results.ts.

import { isObject } from "../../lib/objects.ts";
import { AGENTS_SEGMENT, DEFAULTS_SEGMENT, MODEL_FIELD, MODELS_SEGMENT, PARALLEL_FIELD, THINKING_FIELD, type ThinkingLevelName } from "./constants.ts";
import type { MergedConfig } from "./merge.ts";
import type { ComplexityQuerySignals, ProviderQuerySignals, ScoredComplexityRow, ScoredModelRow } from "./score.ts";
import { comparable, nameMatches, normalizeRole } from "./terms.ts";

/** The two attribute fields, in fill order. These are plain values; only `model` names another part of the config. */
const ATTRIBUTE_FIELDS = [THINKING_FIELD, PARALLEL_FIELD] as const;

/** One layer in a fill order: the path reported for a value taken from it plus the block read. A layer without a block drops out of the walk. The query override is layer 1 and has no config path, so a field taken from it reports as `query`. */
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

/** One resolved result row. `source_layer` names the layer that supplied identity; `field_layers` records only fields supplied by a different layer; `complexity` is set by the complexities resolver alone. */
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

/** The role entry a complexities query selected: the entry itself (undefined when the matching key holds no mapping) and its config path, or an empty path when no role key matched. */
interface RoleMatch {
	entry: Record<string, unknown> | undefined;
	path: string;
}

/** The config path of one model row. The single spelling of that path, so a row and a note about the same candidate cannot disagree. */
export function modelPath(provider: string, model: string): string {
	return `providers.${provider}.${MODELS_SEGMENT}.${model}`;
}

/** Identity read from a scored candidate: the names exactly as the engine returned them plus the path of that row. */
export function candidateIdentity(row: ScoredModelRow): ResolvedIdentity {
	return { provider: row.provider, model: row.model, source_layer: modelPath(row.provider, row.model) };
}

/** A model object read from an attribute block, or null when the block holds none. Half a pair cannot resolve. `source_layer` names the block, not the field inside it. */
function identityFromModelObject(block: Record<string, unknown>, path: string): ResolvedIdentity | null {
	const value = block[MODEL_FIELD];
	if (!isObject(value)) return null;
	return { provider: String(value.provider), model: String(value.id), source_layer: path };
}

/** An entry inside a block, or undefined when the name is absent or is not a mapping. A missing layer passes to the next one down. */
export function entryIn(block: unknown, key: string): Record<string, unknown> | undefined {
	if (!isObject(block)) return undefined;
	const entry = block[key];
	return isObject(entry) ? entry : undefined;
}

/** Read a name inside a named block the way scoring reads it: exact equality first, otherwise the first substring hit in either direction. Returns the key as the config writes it, because a reported path must match the file. An empty name selects nothing. */
export function resolveKey(block: Record<string, unknown> | undefined, wanted: string): string | undefined {
	if (!isObject(block)) return undefined;
	const target = comparable(wanted);
	if (target === "") return undefined;
	for (const key of Object.keys(block)) if (comparable(key) === target) return key;
	for (const key of Object.keys(block)) if (nameMatches(target, comparable(key))) return key;
	return undefined;
}

/** The highest-scoring candidate. Equal scores keep config order; breaking a tie between queries belongs to `selectPassing`. */
function bestCandidate<T extends { score: number }>(candidates: readonly T[]): T | undefined {
	let best: T | undefined;
	for (const candidate of candidates) if (best === undefined || candidate.score > best.score) best = candidate;
	return best;
}

/** Walk one field down its layers and take the first layer that defines it. Values never combine across layers, so -1 at a higher layer beats a positive number below it. A null counts as unset. Returns an undefined value when no layer defines the field. */
function fillField(layers: readonly FillLayer[], field: string): { value: unknown; layer: string } {
	for (const source of layers) {
		if (source.block === undefined) continue;
		const value = source.block[field];
		if (value === undefined || value === null) continue;
		return { value, layer: source.path };
	}
	return { value: undefined, layer: "" };
}

/** The query's own overrides as layer 1 of the fill order, holding only the fields the caller supplied. */
function overrideLayer(signals: { thinking?: string | null; parallel?: number | null }): FillLayer {
	const block: Record<string, unknown> = {};
	if (signals.thinking !== undefined && signals.thinking !== null) block[THINKING_FIELD] = signals.thinking;
	if (signals.parallel !== undefined && signals.parallel !== null) block[PARALLEL_FIELD] = signals.parallel;
	return { path: "query", block: Object.keys(block).length === 0 ? undefined : block };
}

/** The layers both fill orders end with: the model row named by the identity, that provider's defaults, then the top-level defaults. With no identity only the last is left. */
function lowerLayers(merged: MergedConfig, identity: ResolvedIdentity | null): FillLayer[] {
	const topDefaults = entryIn(merged.values, DEFAULTS_SEGMENT);
	if (identity === null || identity.provider === null) return [{ path: DEFAULTS_SEGMENT, block: topDefaults }];
	const providersBlock = entryIn(merged.values, "providers");
	const providerKey = resolveKey(providersBlock, identity.provider) ?? identity.provider;
	const providerEntry = entryIn(providersBlock, providerKey);
	const modelsBlock = entryIn(providerEntry, MODELS_SEGMENT);
	const modelKey = identity.model === null ? undefined : resolveKey(modelsBlock, identity.model);
	return [
		{ path: modelPath(providerKey, modelKey ?? String(identity.model)), block: modelKey === undefined ? undefined : entryIn(modelsBlock, modelKey) },
		{ path: `providers.${providerKey}.${DEFAULTS_SEGMENT}`, block: entryIn(providerEntry, DEFAULTS_SEGMENT) },
		{ path: DEFAULTS_SEGMENT, block: topDefaults },
	];
}

/** Assemble a row from its identity plus the layers its attributes walk, highest first. Identity may be null, in which case the names stay null but a field a lower layer defines still fills. Each unresolved field adds its own note to `notes`. */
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

/** The identity a row gets from the names the caller wrote, with a note when nothing is found. This is the fallback for a row nothing was scored on. */
function identityFromNames(merged: MergedConfig, signals: ProviderQuerySignals): { identity: ResolvedIdentity | null; note: string } {
	const providersBlock = entryIn(merged.values, "providers");
	const providerKey = signals.provider ? resolveKey(providersBlock, signals.provider) : undefined;
	if (providerKey !== undefined && signals.model) {
		const modelKey = resolveKey(entryIn(entryIn(providersBlock, providerKey), MODELS_SEGMENT), signals.model);
		if (modelKey === undefined) return { identity: null, note: `identity not found: ${signals.model} is not defined under providers.${providerKey}.${MODELS_SEGMENT}` };
		return { identity: { provider: providerKey, model: modelKey, source_layer: modelPath(providerKey, modelKey) }, note: "" };
	}
	if (providerKey !== undefined) {
		const path = `providers.${providerKey}.${DEFAULTS_SEGMENT}`;
		const identity = identityFromModelObject(entryIn(entryIn(providersBlock, providerKey), DEFAULTS_SEGMENT) ?? {}, path);
		return { identity, note: identity === null ? `identity not found: ${path} has no model rows to score and no ${MODEL_FIELD}` : "" };
	}
	if (signals.model) {
		for (const key of Object.keys(providersBlock ?? {})) {
			const modelKey = resolveKey(entryIn(entryIn(providersBlock, key), MODELS_SEGMENT), signals.model);
			if (modelKey !== undefined) return { identity: { provider: key, model: modelKey, source_layer: modelPath(key, modelKey) }, note: "" };
		}
		return { identity: null, note: `identity not found: model id ${signals.model} does not appear under any provider` };
	}
	// Nothing named: the top-level default chain keeps precedence over any candidate, as in resolveComplexityRow.
	const identity = identityFromModelObject(entryIn(merged.values, DEFAULTS_SEGMENT) ?? {}, DEFAULTS_SEGMENT);
	return { identity, note: identity === null ? "identity not found: no name was given and no default supplies a provider and model" : "" };
}

/** Resolve one providers-tool result. A row reports the candidate it earned its score on, ahead of any name the caller wrote; a half-given identity is completed from the best-scoring model, the provider's `defaults.model`, or the provider where the model id appears, else both stay null with a not-found note. */
export function resolveProviderRow(merged: MergedConfig, signals: ProviderQuerySignals, candidates: readonly ScoredModelRow[]): ResolvedRow {
	let identity: ResolvedIdentity | null = null;
	let note = "";

	// A candidate supplies identity before any name-based lookup below, which stays as the fallback for a row nothing was
	// scored on. The providers response builder has already restricted candidates to the group of the named provider, so the
	// pair a row reports is always the pair of the entry it scored on; nothing here filters again.
	if ((signals.provider || signals.model) && candidates.length > 0) {
		const chosen = bestCandidate(candidates);
		if (chosen !== undefined) identity = candidateIdentity(chosen);
	}
	if (identity === null) ({ identity, note } = identityFromNames(merged, signals));

	return assembleRow(identity, [overrideLayer(signals), ...lowerLayers(merged, identity)], note === "" ? [] : [note]);
}

/** The complexity entry a row names: the entry it scored on, else the one the caller named, else `defaults.complexity`. Undefined when none yields an entry. */
function selectComplexityName(merged: MergedConfig, signals: ComplexityQuerySignals, candidates: readonly ScoredComplexityRow[]): string | undefined {
	const topDefaults = entryIn(merged.values, DEFAULTS_SEGMENT);
	const complexitiesBlock = entryIn(merged.values, "complexities");
	const named = signals.complexity ? resolveKey(complexitiesBlock, signals.complexity) : undefined;
	const fromDefaults = topDefaults === undefined ? undefined : resolveKey(complexitiesBlock, String(topDefaults["complexity"] ?? ""));
	return bestCandidate(candidates)?.complexity ?? named ?? fromDefaults;
}

/** The role entry under a complexity's `agents` that matches the wanted role, compared through normalizeRole on both sides. An unknown role is not an error: the entry stays undefined and the complexity's defaults act as the role entry. */
function findRoleEntry(agentsBlock: Record<string, unknown> | undefined, entryPath: string, role: string | undefined): RoleMatch {
	const wantedRole = normalizeRole(role ?? "");
	for (const key of Object.keys(agentsBlock ?? {})) {
		if (normalizeRole(key) === wantedRole) return { entry: entryIn(agentsBlock, key), path: `${entryPath}.${AGENTS_SEGMENT}.${key}` };
	}
	return { entry: undefined, path: "" };
}

/** A complexities row with no identity: the note says why, and only the query override and the top-level defaults fill the attribute fields. */
function unresolvedComplexityRow(merged: MergedConfig, signals: ComplexityQuerySignals, note: string, complexity: string | null): ResolvedRow {
	return { ...assembleRow(null, [overrideLayer(signals), ...lowerLayers(merged, null)], [note]), complexity };
}

/** The identity of a complexity row: the role entry first, then the complexity's defaults, then the top-level default chain. */
function complexityIdentity(merged: MergedConfig, role: RoleMatch, defaultsBlock: Record<string, unknown> | undefined, defaultsPath: string): ResolvedIdentity | null {
	return (role.entry ? identityFromModelObject(role.entry, role.path) : null)
		?? identityFromModelObject(defaultsBlock ?? {}, defaultsPath)
		?? identityFromModelObject(entryIn(merged.values, DEFAULTS_SEGMENT) ?? {}, DEFAULTS_SEGMENT);
}

/** Resolve one complexities-tool result. Identity comes from the role entry, else the complexity's defaults, else the top-level default chain. The role never scores: it selects the entry inside the matched complexity. */
export function resolveComplexityRow(merged: MergedConfig, signals: ComplexityQuerySignals, candidates: readonly ScoredComplexityRow[]): ResolvedRow {
	const name = selectComplexityName(merged, signals, candidates);
	if (name === undefined) return unresolvedComplexityRow(merged, signals, "complexity is null: no signal matched an entry and defaults.complexity is unset, so nothing selects one", null);

	const entryPath = `complexities.${name}`;
	const entryBlock = entryIn(entryIn(merged.values, "complexities"), name);
	if (entryBlock === undefined) return unresolvedComplexityRow(merged, signals, `identity not found: ${entryPath} is not in the merged config`, name);

	const defaultsPath = `${entryPath}.${DEFAULTS_SEGMENT}`;
	const defaultsBlock = entryIn(entryBlock, DEFAULTS_SEGMENT);
	const role = findRoleEntry(entryIn(entryBlock, AGENTS_SEGMENT), entryPath, signals.role);
	const identity = complexityIdentity(merged, role, defaultsBlock, defaultsPath);
	const notes = identity === null ? [`identity not found: neither ${role.path || `the role ${signals.role}`} nor ${defaultsPath} nor the top-level default supplies a provider and model`] : [];

	// Role entries and a complexity's own defaults sit above the model row they point at, which is why an unknown role falls through to those defaults.
	const layers: FillLayer[] = [overrideLayer(signals)];
	if (role.entry !== undefined) layers.push({ path: role.path, block: role.entry });
	if (defaultsBlock !== undefined) layers.push({ path: defaultsPath, block: defaultsBlock });
	return { ...assembleRow(identity, [...layers, ...lowerLayers(merged, identity)], notes), complexity: name };
}
