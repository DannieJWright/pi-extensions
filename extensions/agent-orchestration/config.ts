// Config file discovery and parsing, plus the built-in scoring defaults and the thinking vocabulary for agent-orchestration.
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
