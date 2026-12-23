// Where the provider-rules config file lives, including the legacy file name still read as a fallback.

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { agentDirectory } from "../../lib/agent-dir.ts";

export const CONFIG_NAME = "provider-rules.jsonc";
/**
 * The pre-rename file name, read only when CONFIG_NAME does not exist; the report says which file was used.
 * Removal condition: delete this name, `legacyConfigPath`, the fallback in `pickConfigPath`, and the
 * legacy note in `formatReport` at the next minor release after the rename, and record the removal in
 * CHANGELOG.md.
 */
export const LEGACY_CONFIG_NAME = "provider-prompt-rules.jsonc";

export function defaultConfigPath(): string {
	return join(agentDirectory(), CONFIG_NAME);
}

export function legacyConfigPath(): string {
	return join(agentDirectory(), LEGACY_CONFIG_NAME);
}

/** Prefer the new path; fall back to the legacy name so an existing config keeps working. */
export function pickConfigPath(preferred?: string): { path: string; legacy: boolean } {
	if (preferred) return { path: resolve(preferred), legacy: false };
	const primary = defaultConfigPath();
	if (existsSync(primary)) return { path: primary, legacy: false };
	const legacy = legacyConfigPath();
	if (existsSync(legacy)) return { path: legacy, legacy: true };
	return { path: primary, legacy: false };
}
