// Contract tests for orchestrate_check and the CLI behind its check action. Every fixture lives in a temporary directory, HOME points at that
// temporary home, and both Pi path variables are cleared before each case; no fixture reads a real ~/.pi or ~/.agents. The tool handler runs
// through the same hooks Pi uses, so nothing here needs a Pi session, and the CLI is called through run() with an injected context rather than as a
// child process. Both entry points share one gate in validate.ts, which is what lets these cases compare their output against each other.

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { validateToolArguments } from "@earendil-works/pi-ai";
import extension from "./index.ts";
import { ENV_PATH_NAME, type LoadContext } from "./load.ts";
import { checkConfig, checkConfigFile, effectiveScoring } from "./validate.ts";
import { buildCheckResponse } from "./check-report.ts";
import { run } from "./check.ts";

const BASENAME = "agent-orchestration.yaml";
const CHECK_TOOL = "orchestrate_check";

const tools: Record<string, any> = {};
extension({ registerTool: (tool: any) => { tools[tool.name] = tool; } } as unknown as Parameters<typeof extension>[0]);

const textOf = (result: any): string => result.content.map((part: any) => part.text).join("");

/* Effective scoring read from the constants rather than copied here, so this file stays a reader of the single source for those numbers. */
const BUILT_IN_EFFECTIVE = structuredClone(effectiveScoring({}));

/* One config whose names are written out of order on purpose: strata is listed first, remote-low is listed first, and role entries appear under
   both complexities. Nothing here is scored, so every array must come back ordered by name rather than by anything about the request. */
const INVENTORY_CONFIG = [
	"providers:",
	"  strata:",
	"    tags: [local, sequential]",
	"    models:",
	"      qwen3.8-flash-next:",
	"        tags: [cheap, local]",
	"        thinking: medium",
	"        parallel: 1",
	"  github-copilot:",
	"    tags: [github]",
	"    models:",
	"      claude-sonnet-5.5:",
	"        tags: [copilot]",
	"complexities:",
	"  remote-low:",
	"    tags: [remote]",
	"    agents:",
	"      reviewer:",
	"        model: { provider: github-copilot, id: claude-sonnet-5.5 }",
	"  low-local:",
	"    tags: [low-complexity]",
	"    agents:",
	"      worker:",
	"        model: { provider: strata, id: qwen3.8-flash-next }",
	"defaults:",
	"  thinking: medium",
	"  parallel: 1",
	"  complexity: low-local",
].join("\n");

/** The inventory that fixture describes, in reported shape. Names are compared exactly as the config writes them. */
function expectedInventory(sources: Record<string, any>[]): Record<string, any> {
	return {
		ok: true,
		sources,
		effective_config: { ...BUILT_IN_EFFECTIVE, defaults: { model: null, thinking: "medium", parallel: 1, complexity: "low-local" } },
		providers: [{ provider: "github-copilot", models: ["claude-sonnet-5.5"] }, { provider: "strata", models: ["qwen3.8-flash-next"] }],
		complexities: ["low-local", "remote-low"],
		roles: ["reviewer", "worker"],
		tags: ["cheap", "copilot", "github", "local", "low-complexity", "remote", "sequential"],
		problems: [],
	};
}

/** One bad value, so the same gate reports problems through both entry points. The line names the file that supplied it. */
const BAD_VALUE_CONFIG = `providers:\n  strata:\n    models:\n      beta:\n        thinking: turbo\n`;

type Paths = { context: LoadContext; roots: string[] };

async function fixture(name: string, configText: string): Promise<Paths> {
	const dir = await mkdtemp(join(tmpdir(), `agent-orchestration-check-${name}-`));
	const cwd = join(dir, "workspace");
	const home = join(dir, "home");
	const roots = [join(cwd, ".agents"), join(home, ".pi", "agent"), join(home, ".agents", "configs")];
	for (const root of roots) await mkdir(root, { recursive: true });
	if (configText !== "") await writeFile(join(roots[0], BASENAME), configText);
	return { context: { cwd, home, env: isolatedEnv(home) }, roots };
}

/** The environment as Pi hands it to a handler: HOME at the temporary home and neither Pi path variable inherited. */
function isolatedEnv(home: string): Record<string, string | undefined> {
	const env = { ...process.env };
	delete env[ENV_PATH_NAME];
	delete env.PI_LEDGER_PATH;
	env.HOME = home;
	return env;
}

/* One call with no arguments through the hooks Pi uses. index.ts reads homedir() and process.env, which follow HOME and the variables set here,
   so every case stays on fixture data. An extra argument is refused by the schema before the handler is reached. */
async function callCheck(paths: Paths, extraEnv: Record<string, string> = {}): Promise<any> {
	const tool = tools[CHECK_TOOL];
	const previousHome = process.env.HOME;
	delete process.env[ENV_PATH_NAME];
	delete process.env.PI_LEDGER_PATH;
	process.env.HOME = paths.context.home;
	for (const [key, value] of Object.entries(extraEnv)) process.env[key] = value;
	try {
		const validated = validateToolArguments(tool, { type: "toolCall", id: "test", name: CHECK_TOOL, arguments: {} } as any);
		return JSON.parse(textOf(await tool.execute("test", validated, undefined, undefined, { cwd: paths.context.cwd })));
	} finally {
		if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
	}
}

/** Only the schema step, for what it decides before a handler is reached at all. */
function validate(args: Record<string, unknown>): any {
	return validateToolArguments(tools[CHECK_TOOL], { type: "toolCall", id: "test", name: CHECK_TOOL, arguments: args } as any);
}

const sourceEntry = (root: string, path: string, read: boolean, reason: string): Record<string, any> => ({ root, path, read, status: read ? "read" : reason === "file not present" ? "absent" : "unreadable", reason });

/** Captures what run() prints while it returns its exit code. */
async function capture(stream: "log" | "error", argv: string[], context: LoadContext): Promise<{ lines: string[]; code: number }> {
	const original = console[stream];
	const lines: string[] = [];
	console[stream] = (...args: unknown[]) => {
		lines.push(args.join(" "));
	};
	try {
		return { lines, code: await run(argv, context) };
	} finally {
		console[stream] = original;
	}
}

async function cleanup(paths: Paths): Promise<void> {
	await rm(join(paths.context.cwd), { recursive: true, force: true });
	await rm(join(paths.context.home), { recursive: true, force: true });
}

test("the check tool takes no arguments at all, so nothing can make it read a config the other tools would not", () => {
	assert.equal(tools[CHECK_TOOL].parameters.type, "object");
	assert.deepEqual(tools[CHECK_TOOL].parameters.properties, {});
	assert.equal(tools[CHECK_TOOL].parameters.additionalProperties, false);
	// No optional path override or detail level either: an argument could only make this tool disagree with the others about which config to read.
	assert.doesNotThrow(() => validate({}));
	assert.throws(() => validate({ path: "somewhere/agent-orchestration.yaml" }));
});

test("reports the flat inventory with every array ordered by name and each root listed in priority order", async () => {
	const f = await fixture("inventory", INVENTORY_CONFIG);
	try {
		// The two roots holding nothing are reported as unread without being findings, because a root file that is absent is not a problem.
		const sources = [sourceEntry("workspace", join(f.roots[0], BASENAME), true, ""), sourceEntry("pi", join(f.roots[1], BASENAME), false, "file not present"), sourceEntry("agent", join(f.roots[2], BASENAME), false, "file not present")];
		const throughTool = await callCheck(f);
		assert.deepEqual(throughTool, expectedInventory(sources));
		// Same gate, same response: the CLI entry point builds the identical shape from the same load.
		assert.deepEqual(buildCheckResponse(checkConfig(f.context)), throughTool);
	} finally {
		await cleanup(f);
	}
});

test("a user scoring block reaches effective_config as merged values, not as the constants", async () => {
	const f = await fixture("scoring-merge", `scoring:\n  threshold: 0.5\n${INVENTORY_CONFIG}`);
	try {
		const reported = buildCheckResponse(checkConfig(f.context));
		assert.equal(reported.effective_config.threshold, 0.5);
		// Only the named key changed: the rest of the group still resolves through the constants.
		assert.deepEqual(reported.effective_config.weights, BUILT_IN_EFFECTIVE.weights);
	} finally {
		await cleanup(f);
	}
});

test("with PI_AGENT_ORCHESTRATION_PATH set only that entry appears, even when every root holds a file", async () => {
	const f = await fixture("env-path", "");
	try {
		for (const root of f.roots) await writeFile(join(root, BASENAME), "marker: root\n");
		const named = join(f.context.cwd, "named.yaml");
		await writeFile(named, INVENTORY_CONFIG);
		const reported = buildCheckResponse(checkConfig({ ...f.context, env: { ...f.context.env, [ENV_PATH_NAME]: named } }));
		assert.deepEqual(reported.sources, [sourceEntry(ENV_PATH_NAME, named, true, "")]);
		// The inventory comes from the named file, so the three root files contributed nothing.
		assert.deepEqual(reported.providers, [{ provider: "github-copilot", models: ["claude-sonnet-5.5"] }, { provider: "strata", models: ["qwen3.8-flash-next"] }]);
		// Through the handler the same rule holds, because index.ts passes process.env through unchanged.
		assert.deepEqual((await callCheck(f, { [ENV_PATH_NAME]: named })).sources, [sourceEntry(ENV_PATH_NAME, named, true, "")]);
	} finally {
		delete process.env[ENV_PATH_NAME];
		await cleanup(f);
	}
});

test("a file named by name is a problem when it cannot be read, while an absent root stays a reason only", async () => {
	const f = await fixture("named-missing", "");
	try {
		const missing = join(f.context.cwd, "missing.yaml");
		const reported = buildCheckResponse(checkConfig({ ...f.context, env: { ...f.context.env, [ENV_PATH_NAME]: missing } }));
		assert.equal(reported.ok, false);
		assert.match(reported.problems.join("\n"), /could not be read/);
		// The named file is still listed as the only source, unread, so the caller can see which path failed. Only the prefix of the reason is
		// compared, because the rest of it is the filesystem error text.
		assert.equal(reported.sources.length, 1);
		const entry = reported.sources[0];
		assert.equal(entry.root, ENV_PATH_NAME);
		assert.equal(entry.path, missing);
		assert.equal(entry.read, false);
		assert.match(entry.reason, /^could not be read/);
		// The shape stays complete on problems: every documented field is still present, the inventories are empty because nothing parsed, and
		// no default value is invented for a config that never reached the gate.
		assert.deepEqual(Object.keys(reported).sort(), ["complexities", "effective_config", "ok", "problems", "providers", "roles", "sources", "tags"]);
		assert.deepEqual(reported.effective_config, { ...BUILT_IN_EFFECTIVE, defaults: { model: null, thinking: null, parallel: null, complexity: null } });
		assert.deepEqual([reported.providers, reported.complexities, reported.roles, reported.tags], [[], [], [], []]);
	} finally {
		await cleanup(f);
	}
});

test("reports the problem list as data in its own response instead of refusing it like the query tools do", async () => {
	const f = await fixture("reported-problems", BAD_VALUE_CONFIG);
	try {
		const line = `${join(f.roots[0], BASENAME)}: providers.strata.models.beta.thinking must be one of off, minimal, low, medium, high, xhigh, max`;
		const reported = buildCheckResponse(checkConfig(f.context));
		assert.equal(reported.ok, false);
		assert.deepEqual(reported.problems, [line]);
		// Reported, not thrown: this tool has nothing to score, so the caller sees the problem list inside its own response.
		const throughTool = await callCheck(f);
		assert.equal(throughTool.ok, false);
		assert.deepEqual(throughTool.problems, [line]);
	} finally {
		await cleanup(f);
	}
});

test("single-file mode reads only the file it is given, so no root can change what the CLI reports", async () => {
	const f = await fixture("single-file", INVENTORY_CONFIG);
	try {
		for (const root of f.roots) await writeFile(join(root, BASENAME), "marker: decoy\n");
		const named = join(f.context.home, "named.yaml");
		await writeFile(named, `providers:\n  strata:\n    models:\n      alpha:\n        tags: [local]\n`);
		const gate = checkConfigFile(f.context, named);
		// One entry for the named file, treated as named-by-user, and nothing from any root.
		assert.deepEqual(gate.sources, [sourceEntry(ENV_PATH_NAME, named, true, "")]);
		assert.deepEqual(buildCheckResponse(gate).providers, [{ provider: "strata", models: ["alpha"] }]);
		// A parse failure in that same file is a problem here too, because the caller asked for that exact file rather than a root.
		const broken = join(f.context.home, "broken.yaml");
		await writeFile(broken, "providers:\n  strata:\nproviders:\n  other:\n");
		const failed = checkConfigFile(f.context, broken);
		assert.equal(failed.ok, false);
		assert.deepEqual(failed.problems, [`${broken}: duplicate key providers on line 3`]);
	} finally {
		await cleanup(f);
	}
});

test("the CLI validates the worked example through the same gate by default and prints the tool's response", async () => {
	const example = new URL("../../skills/agent-orchestration/resources/example.yaml", import.meta.url);
	const f = await fixture("cli-default", "");
	try {
		// Decoy files at every root prove none of them is consulted: single-file mode has no roots to read, so an injected home with no real path
		// variables still reports only the file it was given.
		for (const root of f.roots) await writeFile(join(root, BASENAME), "marker: decoy\n");
		const printed = await capture("log", [], f.context);
		assert.equal(printed.code, 0);
		assert.deepEqual(JSON.parse(printed.lines.join("\n")), buildCheckResponse(checkConfigFile(f.context, new URL(example).pathname)));
		assert.match(printed.lines.join("\n"), /example\.yaml/);

		const bad = join(f.context.cwd, "bad.yaml");
		await writeFile(bad, BAD_VALUE_CONFIG);
		const failed = await capture("error", [bad], f.context);
		assert.equal(failed.code, 1);
		assert.deepEqual(failed.lines, [`agent-orchestration check: ${bad}`, `  ${bad}: providers.strata.models.beta.thinking must be one of off, minimal, low, medium, high, xhigh, max`]);
		const usage = await capture("log", ["--help"], f.context);
		assert.equal(usage.code, 0);
		assert.match(usage.lines.join("\n"), /usage: node check\.ts/);
	} finally {
		await cleanup(f);
	}
});

test("check.ts takes its context from the caller instead of looking up a home directory", async () => {
	const source = await readFile(new URL("./check.ts", import.meta.url), "utf8");
	assert.doesNotMatch(source, /os\.homedir|from "node:os"/, "single-file mode needs no home, so the context stays injectable");
});
