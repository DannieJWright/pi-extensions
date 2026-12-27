// Config model for provider-rules: rule vocabulary, recovery settings, and rule resolution per model.
// Parsing is in parse.ts, the config file location in paths.ts, the plain-text report in report.ts.

export type RuleName = "sequentialSubagents";

export interface Rule {
	id: RuleName;
	/** System prompt section tag the wording is rendered into. */
	section: string;
	/** Built-in wording. Used when the config has no `text` override. */
	text: string;
}

/** Rules the config can turn on. Section names must match Pi's `[a-z][a-z0-9_-]*` rule. */
export const RULES: Record<RuleName, Rule> = {
	sequentialSubagents: {
		id: "sequentialSubagents",
		section: "subagent_execution",
		text: [
			"This provider handles one model request at a time.",
			"- Run one subagent at a time. Do not dispatch another while one is running.",
			"- Wait for each subagent to finish before starting the next. Use acp_delegate_wait to block for its result.",
			"- While a subagent is running, do not do other work and do not call tools.",
		].join("\n"),
	},
};

export type RuleText = Partial<Record<RuleName, string>>;

/** Thinking levels the extension API accepts (`pi.setThinkingLevel`). `off` is not one of them. */
export type ThinkingLevelName = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export const THINKING_LEVELS: readonly ThinkingLevelName[] = [
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

/** What the extension does when a response is truncated by thinking. */
export interface RecoverySettings {
	/** Text injected as a user-role message before the retry. */
	prompt: string;
	/** Consecutive recovery attempts per session, then stop and notify. */
	maxAttempts: number;
	/** Level used for the recovery request. Null leaves the level unchanged. */
	thinkingLevel: ThinkingLevelName | null;
	/** Whether the injected message is shown in the transcript UI. */
	display: boolean;
}

export const DEFAULT_RECOVERY: RecoverySettings = {
	prompt: "Work through the task one at a time.",
	maxAttempts: 3,
	thinkingLevel: "low",
	display: true,
};

/** One config entry: rule values, the wording for those rules, and recovery settings. */
export interface Entry {
	rules: Partial<Record<RuleName, boolean>>;
	text: RuleText;
	recovery: Partial<RecoverySettings>;
}

export interface Config {
	/** Entries per provider id, keyed by provider id. */
	providers: Record<string, Entry>;
	/** Entries per model, keyed by `provider/modelId`. Wins over `providers`. */
	modelOverrides: Record<string, Entry>;
	/** Default wording per rule, used when no entry sets one. */
	text: RuleText;
	/** Providers the recovery behavior applies to. */
	localProviders: string[];
	/** Default recovery settings, used when no entry sets a field. */
	recovery: Partial<RecoverySettings>;
}

export interface Problem {
	path: string;
	message: string;
}

export interface ParseResult {
	config: Config;
	problems: Problem[];
}

export interface ModelRef {
	provider: string;
	id: string;
}

export interface ActiveRule {
	rule: RuleName;
	/** Where the value came from, for reporting. */
	source: string;
	/** Wording: entry text, then the default text, then the built-in text. */
	text: string;
	/** Where the wording came from, for reporting. */
	textSource: string;
}

export function emptyConfig(): Config {
	return { providers: {}, modelOverrides: {}, text: {}, localProviders: [], recovery: {} };
}

/** The entries that apply to a model: its own override, then its provider's. Either may be absent. */
function entriesFor(config: Config, model: ModelRef): { key: string; modelEntry?: Entry; providerEntry?: Entry } {
	const key = `${model.provider}/${model.id}`;
	return { key, modelEntry: config.modelOverrides[key], providerEntry: config.providers[model.provider] };
}

/** Where a rule's wording came from: this level's text, then the default, then the built-in. */
function textSourceFor(config: Config, rule: RuleName, key: string, provider: string, modelEntry?: Entry, providerEntry?: Entry): string {
	if (modelEntry?.text[rule] !== undefined) return `modelOverrides["${key}"].text`;
	if (providerEntry?.text[rule] !== undefined) return `providers["${provider}"].text`;
	return config.text[rule] !== undefined ? "text" : "built-in";
}

/** Deepest defined level wins: model override, then provider. */
export function resolveRules(config: Config, model: ModelRef): ActiveRule[] {
	const active: ActiveRule[] = [];
	const { key, modelEntry, providerEntry } = entriesFor(config, model);

	for (const rule of Object.keys(RULES) as RuleName[]) {
		const modelValue = modelEntry?.rules[rule];
		const value = modelValue ?? providerEntry?.rules[rule];
		if (!value) continue;

		const source = modelValue !== undefined ? `modelOverrides["${key}"]` : `providers["${model.provider}"]`;
		const entryText = modelEntry?.text[rule] ?? providerEntry?.text[rule];
		const textSource = textSourceFor(config, rule, key, model.provider, modelEntry, providerEntry);
		active.push({ rule, source, text: entryText ?? defaultText(config, rule), textSource });
	}

	return active;
}

/** Default wording for a rule: the top-level `text` override when present, else the built-in text. */
export function defaultText(config: Config, rule: RuleName): string {
	return config.text[rule] ?? RULES[rule].text;
}

export interface ActiveRecovery {
	settings: RecoverySettings;
	/** Where each field came from, for reporting. */
	sources: Record<keyof RecoverySettings, string>;
	/** Whether this model's provider is in `localProviders`. */
	allowed: boolean;
}

export const RECOVERY_FIELD_NAMES: (keyof RecoverySettings)[] = ["prompt", "maxAttempts", "thinkingLevel", "display"];

/** Per field, deepest defined level wins: model entry > provider entry > top-level default > built-in. */
export function resolveRecovery(config: Config, model: ModelRef): ActiveRecovery {
	const { key, modelEntry, providerEntry } = entriesFor(config, model);

	const settings = { ...DEFAULT_RECOVERY };
	const sources: Record<keyof RecoverySettings, string> = { prompt: "built-in", maxAttempts: "built-in", thinkingLevel: "built-in", display: "built-in" };

	// Generic in the field so each assignment is checked against that field's own type.
	const resolveField = <K extends keyof RecoverySettings>(field: K): void => {
		const modelValue = modelEntry?.recovery[field];
		const providerValue = providerEntry?.recovery[field];
		const defaultValue = config.recovery[field];
		// An explicit null is a value (it means "leave the level unchanged"), so check for
		// undefined rather than using ??.
		const explicit = [modelValue, providerValue, defaultValue].find((value) => value !== undefined);
		settings[field] = explicit !== undefined ? explicit : DEFAULT_RECOVERY[field];
		const sourceByLevel: [unknown, string][] = [
			[modelValue, `modelOverrides["${key}"].recovery.${field}`],
			[providerValue, `providers["${model.provider}"].recovery.${field}`],
			[defaultValue, `recovery.${field}`],
		];
		const hit = sourceByLevel.find(([value]) => value !== undefined);
		if (hit) sources[field] = hit[1];
	};
	for (const field of RECOVERY_FIELD_NAMES) resolveField(field);

	return { settings, sources, allowed: config.localProviders.includes(model.provider) };
}

/** Apply the rules for `model` to the mutable system prompt sections. */
export function applySections(config: Config, model: ModelRef, sections: Record<string, string>): ActiveRule[] {
	const active = resolveRules(config, model);
	for (const rule of Object.keys(RULES) as RuleName[]) {
		const name = RULES[rule].section;
		const hit = active.find((entry) => entry.rule === rule);
		if (hit) sections[name] = hit.text;
		else delete sections[name];
	}
	return active;
}
