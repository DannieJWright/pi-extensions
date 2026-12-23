#!/usr/bin/env node
// CLI: validate the provider rules config and print the effective rules and recovery settings.
// Used by `just provider-rules check`. Exits 0 when the config is valid or does not exist (nothing configured), 1 when it has problems,
// 2 on a usage error.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { ModelRef } from "./config.ts";
import { parseProviderRules } from "./parse.ts";
import { pickConfigPath } from "./paths.ts";
import { formatReport } from "./report.ts";
import { errorCode, errorMessage } from "../../lib/errors.ts";
import { isMainModule } from "../../lib/main-module.ts";

const USAGE = `usage: node check.ts [options]

  --config <path>          config file (default ~/.pi/agent/provider-rules.jsonc, or the legacy
                           provider-prompt-rules.jsonc when only that one exists)
  --model <provider/id>    report the rules for this model
  -h, --help               show this text
`;

function parseModel(value: string): ModelRef | undefined {
	const slash = value.indexOf("/");
	if (slash <= 0 || slash === value.length - 1) return undefined;
	return { provider: value.slice(0, slash), id: value.slice(slash + 1) };
}

export async function run(argv: string[]): Promise<number> {
	let configPath: string | undefined;
	let model: ModelRef | undefined;

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "-h" || arg === "--help") {
			process.stdout.write(USAGE);
			return 0;
		}
		if (arg === "--config" || arg === "--model") {
			const value = argv[i + 1];
			if (!value) {
				process.stderr.write(`provider-rules: ${arg} needs a value\n`);
				return 2;
			}
			if (arg === "--config") {
				configPath = resolve(value);
			} else {
				model = parseModel(value);
				if (!model) {
					process.stderr.write(`provider-rules: --model needs provider/modelId\n`);
					return 2;
				}
			}
			i += 1;
			continue;
		}
		process.stderr.write(`provider-rules: unknown argument: ${arg}\n${USAGE}`);
		return 2;
	}

	const picked = configPath ? { path: configPath, legacy: false } : pickConfigPath();
	configPath = picked.path;
	let text: string;
	try {
		text = await readFile(configPath, "utf8");
	} catch (error) {
		if (errorCode(error) === "ENOENT") {
			process.stdout.write(`provider-rules: ${configPath} does not exist (nothing configured).\n`);
			return 0;
		}
		const message = errorMessage(error);
		process.stderr.write(`provider-rules: ${message}\n`);
		return 1;
	}

	const result = parseProviderRules(text, configPath);
	process.stdout.write(`${formatReport({ configPath, result, model, legacy: picked.legacy })}\n`);
	return result.problems.length > 0 ? 1 : 0;
}

if (isMainModule(import.meta.url)) {
	process.exitCode = await run(process.argv.slice(2));
}
