// Field-by-field merge of the parsed config documents. A plain mapping merges key by key; arrays and scalars do not.

import { isObject } from "../../lib/objects.ts";
import { MODEL_FIELD } from "./constants.ts";
import type { ParsedDocument } from "./load.ts";

/** The merged config plus where each field came from, so a later problem line can name the originating file. */
export interface MergedConfig {
	values: Record<string, unknown>;
	/** Field path -> the config file that supplied it, in the dotted form problem lines use (`complexities.low-local.agents.worker.thinking`). A value taken whole records its own path; a field inside it resolves through that entry. */
	origins: Record<string, string>;
}

/** A model reference is one value, replaced whole and never merged into another. It is found by position, not by name: an entry merely called `model` (a model id or a role name) merges field by field. `parent` is the path segments of the block that holds the field. */
function isModelReferencePosition(parent: readonly string[]): boolean {
	if (parent.length === 1) return parent[0] === "defaults";
	if (parent.length === 3) return (parent[0] === "providers" || parent[0] === "complexities") && parent[2] === "defaults";
	return parent.length === 4 && parent[0] === "complexities" && parent[2] === "agents";
}

/** Shorthand `defaults.model: <id>` under a provider becomes `{ provider, id }`, so both spellings compare equal before merging. Only strings are normalised; anything else passes through for the validator to refuse. */
function normalizeProviderShorthand(values: Record<string, unknown>): Record<string, unknown> {
	if (!isObject(values.providers)) return values;
	const providers: Record<string, unknown> = {};
	for (const [providerName, provider] of Object.entries(values.providers)) {
		if (!isObject(provider)) {
			providers[providerName] = provider;
			continue;
		}
		const defaults = provider.defaults;
		if (!isObject(defaults) || typeof defaults[MODEL_FIELD] !== "string") {
			providers[providerName] = provider;
			continue;
		}
		providers[providerName] = { ...provider, defaults: { ...defaults, [MODEL_FIELD]: { provider: providerName, id: defaults[MODEL_FIELD] } } };
	}
	return { ...values, providers };
}

/** Fill every field the pass has not set yet. A field already present came from a higher-priority file and keeps its value. */
export function fillMissing(target: Record<string, unknown>, incoming: Record<string, unknown>, parent: readonly string[], origin: string, origins: Record<string, string>): void {
	for (const [key, value] of Object.entries(incoming)) {
		const segments = [...parent, key];
		const fieldPath = segments.join(".");
		if (!Object.hasOwn(target, key)) {
			target[key] = structuredClone(value);
			origins[fieldPath] = origin;
			continue;
		}
		if (isObject(target[key]) && isObject(value) && !(key === MODEL_FIELD && isModelReferencePosition(parent))) {
			fillMissing(target[key], value, segments, origin, origins);
		}
	}
}

/** Merge the parsed documents field by field, highest priority first. Unknown keys are refused later on the merged result, by `checkValues` in validate.ts. */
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
