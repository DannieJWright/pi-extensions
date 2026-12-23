// Parses the provider-rules config text into a Config and a list of problems.
// A JSONC syntax error throws (see parseProviderRules); shape errors are returned as problems.

import { parseJsonc } from "../../lib/jsonc.ts";
import { isObject } from "../../lib/objects.ts";
import {
	emptyConfig,
	RULES,
	THINKING_LEVELS,
	type Config,
	type Entry,
	type ParseResult,
	type Problem,
	type RecoverySettings,
	type RuleName,
	type RuleText,
	type ThinkingLevelName,
} from "./config.ts";

function emptyEntry(): Entry {
	return { rules: {}, text: {}, recovery: {} };
}

function isRuleName(value: string): value is RuleName {
	return Object.hasOwn(RULES, value);
}

function isThinkingLevel(value: unknown): value is ThinkingLevelName {
	return typeof value === "string" && THINKING_LEVELS.includes(value as ThinkingLevelName);
}

/** Join a string or an array of lines into one string. Undefined when a line is not a non-empty string. */
function readTextValue(value: unknown): string | undefined {
	const lines = Array.isArray(value) ? value : [value];
	if (lines.some((line) => typeof line !== "string" || !line.trim())) return undefined;
	return lines.join("\n");
}

function readTextMap(value: unknown, path: string, target: RuleText, problems: Problem[]): void {
	if (!isObject(value)) {
		problems.push({ path, message: "must be an object of rule strings." });
		return;
	}
	for (const [rule, wording] of Object.entries(value)) {
		if (!isRuleName(rule)) {
			problems.push({ path: `${path}.${rule}`, message: `unknown rule "${rule}".` });
			continue;
		}
		// A string, or an array of lines joined with a newline.
		const text = readTextValue(wording);
		if (text === undefined) {
			problems.push({ path: `${path}.${rule}`, message: "must be a non-empty string, or an array of non-empty lines." });
			continue;
		}
		target[rule] = text;
	}
}

/** How one recovery field is read, and what a rejected value is reported as. `read` returns undefined to reject. */
interface RecoveryFieldRule<K extends keyof RecoverySettings> {
	read: (value: unknown) => RecoverySettings[K] | undefined;
	problem: string;
}

const RECOVERY_FIELD_RULES: { [K in keyof RecoverySettings]: RecoveryFieldRule<K> } = {
	prompt: {
		read: readTextValue,
		problem: "must be a non-empty string, or an array of non-empty lines.",
	},
	maxAttempts: {
		read: (value) => (typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined),
		problem: "must be a positive integer.",
	},
	thinkingLevel: {
		// An explicit null is a value: it leaves the level unchanged.
		read: (value) => (value === null || isThinkingLevel(value) ? value : undefined),
		problem: `must be one of ${THINKING_LEVELS.join(", ")}, or null to leave the level unchanged.`,
	},
	display: {
		read: (value) => (typeof value === "boolean" ? value : undefined),
		problem: "must be true or false.",
	},
};

/** Read one recovery block. Bad fields are dropped and reported; good fields survive. */
function readRecovery(value: unknown, path: string, target: Partial<RecoverySettings>, problems: Problem[]): void {
	if (!isObject(value)) {
		problems.push({ path, message: "must be an object of recovery settings." });
		return;
	}
	for (const [field, item] of Object.entries(value)) {
		const fieldPath = `${path}.${field}`;
		if (!Object.hasOwn(RECOVERY_FIELD_RULES, field)) {
			problems.push({ path: fieldPath, message: `unknown recovery field "${field}".` });
			continue;
		}
		const rule = RECOVERY_FIELD_RULES[field as keyof RecoverySettings];
		const read = rule.read(item);
		if (read === undefined) problems.push({ path: fieldPath, message: rule.problem });
		else (target as Record<string, unknown>)[field] = read;
	}
}

/** Per-entry keys that hold a block rather than a rule boolean. */
const ENTRY_BLOCKS: Record<string, (item: unknown, path: string, target: Entry, problems: Problem[]) => void> = {
	text: (item, path, target, problems) => readTextMap(item, path, target.text, problems),
	recovery: (item, path, target, problems) => readRecovery(item, path, target.recovery, problems),
};

function readEntry(entry: Record<string, unknown>, entryPath: string, problems: Problem[]): Entry {
	const target = emptyEntry();
	for (const [name, item] of Object.entries(entry)) {
		const itemPath = `${entryPath}.${name}`;
		if (Object.hasOwn(ENTRY_BLOCKS, name)) {
			ENTRY_BLOCKS[name](item, itemPath, target, problems);
		} else if (!isRuleName(name)) {
			problems.push({ path: itemPath, message: `unknown rule "${name}".` });
		} else if (typeof item !== "boolean") {
			problems.push({ path: itemPath, message: "must be true or false." });
		} else {
			target.rules[name] = item;
		}
	}
	return target;
}

function isEmptyEntry(entry: Entry): boolean {
	return Object.keys(entry.rules).length === 0 && Object.keys(entry.text).length === 0 && Object.keys(entry.recovery).length === 0;
}

function readEntries(value: unknown, path: string, requireSlash: boolean, problems: Problem[]): Record<string, Entry> {
	const out: Record<string, Entry> = {};
	if (!isObject(value)) {
		problems.push({ path, message: "must be an object of entries." });
		return out;
	}

	for (const [key, entry] of Object.entries(value)) {
		const entryPath = `${path}.${key}`;
		if (requireSlash && !key.includes("/")) {
			problems.push({ path: entryPath, message: "key must be provider/modelId." });
		}
		if (!isObject(entry)) {
			problems.push({ path: entryPath, message: "must be an object of rule booleans, optional text, and optional recovery." });
			continue;
		}
		const read = readEntry(entry, entryPath, problems);
		if (!isEmptyEntry(read)) out[key] = read;
	}

	return out;
}

/** How each top-level key is read into the config. */
const TOP_LEVEL_KEYS: Record<string, (value: unknown, config: Config, problems: Problem[]) => void> = {
	providers: (value, config, problems) => {
		config.providers = readEntries(value, "providers", false, problems);
	},
	modelOverrides: (value, config, problems) => {
		config.modelOverrides = readEntries(value, "modelOverrides", true, problems);
	},
	text: (value, config, problems) => readTextMap(value, "text", config.text, problems),
	localProviders: (value, config, problems) => {
		if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || !entry.trim())) {
			problems.push({ path: "localProviders", message: "must be an array of provider ids." });
			return;
		}
		config.localProviders = value.map((entry) => String(entry).trim());
	},
	recovery: (value, config, problems) => readRecovery(value, "recovery", config.recovery, problems),
};

/**
 * Parse the config. Bad entries are dropped and reported as problems; they never clobber a good value.
 * A JSONC syntax error is not a shape problem: it throws a JsoncError that names `sourceName`.
 */
export function parseProviderRules(text: string, sourceName: string): ParseResult {
	const raw = parseJsonc(text, sourceName);
	const config = emptyConfig();
	const problems: Problem[] = [];

	if (raw === null || raw === undefined) return { config, problems };
	if (!isObject(raw)) {
		problems.push({ path: "(root)", message: "must be an object." });
		return { config, problems };
	}

	for (const [key, value] of Object.entries(raw)) {
		if (Object.hasOwn(TOP_LEVEL_KEYS, key)) TOP_LEVEL_KEYS[key](value, config, problems);
		else problems.push({ path: key, message: `unknown key "${key}".` });
	}

	return { config, problems };
}
