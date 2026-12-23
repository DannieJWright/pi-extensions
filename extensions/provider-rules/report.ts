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

export function formatReport(input: ReportInput): string {
	const lines = [`provider-rules: ${input.configPath}`];
	if (input.legacy) lines.push("note: read from the legacy path; rename it to provider-rules.jsonc.");

	if (input.model) {
		const key = `${input.model.provider}/${input.model.id}`;
		const active = resolveRules(input.result.config, input.model);
		lines.push(`model: ${key}`);
		if (active.length === 0) {
			lines.push("active rules: none");
		} else {
			lines.push("active rules:");
			for (const hit of active) {
				lines.push(`  ${hit.rule} -> <${RULES[hit.rule].section}> (${hit.source}, text from ${hit.textSource})`);
			}
		}

		const recovery = resolveRecovery(input.result.config, input.model);
		const gate = recovery.allowed
			? `provider "${input.model.provider}" is in localProviders`
			: `provider "${input.model.provider}" is not in localProviders`;
		lines.push(`recovery: ${recovery.allowed ? "allowed" : "not allowed"} (${gate})`);
		for (const field of RECOVERY_FIELD_NAMES) {
			const value = field === "prompt" ? JSON.stringify(recovery.settings[field]) : String(recovery.settings[field]);
			lines.push(`  ${field} = ${value} (${recovery.sources[field]})`);
		}
	} else {
		lines.push("model: not known");
	}

	const entries: [string, Entry][] = [
		...Object.entries(input.result.config.providers).map(([key, entry]): [string, Entry] => [`providers.${key}`, entry]),
		...Object.entries(input.result.config.modelOverrides).map(([key, entry]): [string, Entry] => [`modelOverrides.${key}`, entry]),
	];
	if (entries.length > 0) {
		lines.push("configured:");
		for (const [path, entry] of entries) {
			for (const [rule, value] of Object.entries(entry.rules)) {
				lines.push(`  ${path}.${rule} = ${value}`);
			}
			for (const [rule, wording] of Object.entries(entry.text)) {
				lines.push(`  ${path}.text.${rule} = ${wording}`);
			}
			for (const [field, value] of Object.entries(entry.recovery)) {
				lines.push(`  ${path}.recovery.${field} = ${JSON.stringify(value)}`);
			}
		}
	}

	if (input.result.problems.length > 0) {
		lines.push("problems:");
		for (const problem of input.result.problems) {
			lines.push(`  ${problem.path}: ${problem.message}`);
		}
	}

	return lines.join("\n");
}
