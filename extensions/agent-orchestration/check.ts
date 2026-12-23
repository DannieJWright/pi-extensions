#!/usr/bin/env node
// CLI for the agent-orchestration check action (`just agent-orchestration check`). It validates one config file through the same gate the three
// tools use, so the CLI cannot decide differently about a file than a tool would. The named file is read as the whole config and no root is
// consulted, which is why nothing here looks up a home directory: single-file mode needs no roots, so the context stays injectable. Default target
// is the worked example bundled with the skill. On success it prints the response the tool returns as JSON to stdout and exits 0. When the gate
// reports problems it prints the checked path and each problem line to stderr, prints no JSON, and exits 1.

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type LoadContext } from "./load.ts";
import { checkConfigFile } from "./validate.ts";
import { buildCheckResponse } from "./check-report.ts";
import { isMainModule } from "../../lib/main-module.ts";

const USAGE = `usage: node check.ts [path]

  path  config file to validate (default the worked example skills/agent-orchestration/resources/example.yaml)
  -h, --help  show this text
`;

/* A single-file check has no roots to consult, so there is no home to resolve. The default keeps that visible and lets a case put decoy files under
   a temporary home to prove none of them is read. */
function cliContext(): LoadContext {
	return { cwd: process.cwd(), home: "", env: {} };
}

export async function run(argv: string[], context: LoadContext = cliContext()): Promise<number> {
	if (argv.includes("-h") || argv.includes("--help")) {
		console.log(USAGE);
		return 0;
	}
	const path = resolve(context.cwd, argv[0] ?? fileURLToPath(new URL("../../skills/agent-orchestration/resources/example.yaml", import.meta.url)));
	const gate = checkConfigFile(context, path);
	const response = buildCheckResponse(gate);
	if (!gate.ok) {
		console.error(`agent-orchestration check: ${gate.path}`);
		for (const problem of response.problems) console.error(`  ${problem}`);
		return 1;
	}
	console.log(JSON.stringify(response, null, 2));
	return 0;
}

if (isMainModule(import.meta.url)) {
	process.exitCode = await run(process.argv.slice(2));
}
