#!/usr/bin/env node
// CLI: validate a feature ledger file. Used by `just feature-ledger check`.
// Thin wrapper over parseLedger and checkParsed in model.ts, the model check every ledger tool also runs,
// so the CLI and the tool print the same model lines for the same file. They can still disagree on a ledger:
// the ledger_check tool then adds the filesystem and git checks (workspace, files.in, plan references, in
// filesystem-check.ts), which need a session root and git context this CLI does not have. A ledger the CLI
// accepts can still fail ledger_check. The default target is the reference example under the skill.
// Exits 1 on problems.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkParsed, parseLedger, type ParsedLedger } from "./model.ts";
import { errorMessage } from "../../lib/errors.ts";
import { isMainModule } from "../../lib/main-module.ts";

const USAGE = `usage: node check.ts [path]

  path  ledger file (default the reference example skills/feature-ledger/references/ledger.yaml)
  -h, --help  show this text
`;

export async function run(argv: string[]): Promise<number> {
	if (argv.includes("-h") || argv.includes("--help")) {
		console.log(USAGE);
		return 0;
	}
	const path = argv[0] ?? resolve(fileURLToPath(new URL("../../skills/feature-ledger/references/ledger.yaml", import.meta.url)));
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		console.error(`feature-ledger check: cannot read ${path}: ${errorMessage(error)}`);
		return 1;
	}
	// Same core as the ledger_check tool: one parse serves the problems and the feature count.
	// parseLedger throws on malformed YAML, so report that as one clean check line, not a stack trace.
	let parsed: ParsedLedger;
	try {
		parsed = parseLedger(text);
	} catch (error) {
		console.error(`feature-ledger check: ${path}: ${errorMessage(error)}`);
		return 1;
	}
	const problems = checkParsed(parsed);
	if (problems.length > 0) {
		console.error(`feature-ledger check: ${path}`);
		for (const problem of problems) console.error(`  ${problem}`);
		return 1;
	}
	console.log(`feature-ledger check: ${path} parses (${parsed.ledger!.features.length} features)`);
	return 0;
}

if (isMainModule(import.meta.url)) {
	process.exitCode = await run(process.argv.slice(2));
}
