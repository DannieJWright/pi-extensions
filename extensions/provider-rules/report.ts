// Plain-text report of the effective provider-rules config, for `just provider-rules check` and the
// `/provider-rules` command.

import { RECOVERY_FIELD_NAMES, resolveRecovery, resolveRules, RULES, type Entry, type ModelRef, type ParseResult } from "./config.ts";

export interface ReportInput {
	configPath: string;
	result: ParseResult;
	model?: ModelRef;
	/** Set when the legacy config path was the one read. */
	legacy?: boolean;
}

/** The model section: active rules, then the recovery gate and settings. */
function modelLines(result: ParseResult, model: ModelRef): string[] {
	const lines = [`model: ${model.provider}/${model.id}`];
	const active = resolveRules(result.config, model);
	if (active.length === 0) {
		lines.push("active rules: none");
	} else {
		lines.push("active rules:");
		for (const hit of active) {
			lines.push(`  ${hit.rule} -> <${RULES[hit.rule].section}> (${hit.source}, text from ${hit.textSource})`);
		}
	}

	const recovery = resolveRecovery(result.config, model);
	const gate = recovery.allowed
		? `provider "${model.provider}" is in localProviders`
		: `provider "${model.provider}" is not in localProviders`;
	lines.push(`recovery: ${recovery.allowed ? "allowed" : "not allowed"} (${gate})`);
	for (const field of RECOVERY_FIELD_NAMES) {
		const value = field === "prompt" ? JSON.stringify(recovery.settings[field]) : String(recovery.settings[field]);
		lines.push(`  ${field} = ${value} (${recovery.sources[field]})`);
	}
	return lines;
}

/** The configured section: every rule, wording and recovery value set on a provider or model entry. */
function configuredLines(result: ParseResult): string[] {
	const entries: [string, Entry][] = [
		...Object.entries(result.config.providers).map(([key, entry]): [string, Entry] => [`providers.${key}`, entry]),
		...Object.entries(result.config.modelOverrides).map(([key, entry]): [string, Entry] => [`modelOverrides.${key}`, entry]),
	];
	if (entries.length === 0) return [];
	const lines = ["configured:"];
	for (const [path, entry] of entries) {
		for (const [rule, value] of Object.entries(entry.rules)) lines.push(`  ${path}.${rule} = ${value}`);
		for (const [rule, wording] of Object.entries(entry.text)) lines.push(`  ${path}.text.${rule} = ${wording}`);
		for (const [field, value] of Object.entries(entry.recovery)) lines.push(`  ${path}.recovery.${field} = ${JSON.stringify(value)}`);
	}
	return lines;
}

export function formatReport(input: ReportInput): string {
	const lines = [`provider-rules: ${input.configPath}`];
	if (input.legacy) lines.push("note: read from the legacy path; rename it to provider-rules.jsonc.");
	lines.push(...(input.model ? modelLines(input.result, input.model) : ["model: not known"]));
	lines.push(...configuredLines(input.result));

	if (input.result.problems.length > 0) {
		lines.push("problems:");
		for (const problem of input.result.problems) {
			lines.push(`  ${problem.path}: ${problem.message}`);
		}
	}

	return lines.join("\n");
}
