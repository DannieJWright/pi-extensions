// Integration-style contract tests for the two registered query tools. Every fixture lives in a temporary directory, HOME points at that
// temporary home, and both Pi path variables are cleared before each case; no fixture reads a real ~/.pi or ~/.agents. The handlers run
// through the same hooks Pi uses — prepareArguments, validateToolArguments, execute — so nothing here needs a Pi session. index.ts takes home
// from homedir(), which follows HOME, so setting it is what keeps these cases on fixture data.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { validateToolArguments } from "@earendil-works/pi-ai";
import extension from "./index.ts";
import { ENV_PATH_NAME } from "./config.ts";

const BASENAME = "agent-orchestration.yaml";
const PROVIDERS = "orchestrate_providers";
const COMPLEXITIES = "orchestrate_complexities";

const tools: Record<string, any> = {};
extension({ registerTool: (tool: any) => { tools[tool.name] = tool; } } as unknown as Parameters<typeof extension>[0]);

const textOf = (result: any): string => result.content.map((part: any) => part.text).join("");
const answered = async (name: string, args: Record<string, unknown>, paths: Paths): Promise<any> => JSON.parse(textOf(await call(name, args, paths)));

/** A valid config for the shape cases: one provider row that an exact provider name reaches, and one complexity entry its name reaches. */
const VALID_CONFIG = `providers:\n  strata:\n    models:\n      alpha:\n        tags: [local]\n        thinking: low\n        parallel: 2\n`;
const VALID_COMPLEXITY_CONFIG = `${VALID_CONFIG}complexities:\n  low-local:\n    tags: [cheap]\n    agents:\n      worker:\n        model: { provider: strata, id: alpha }\n        thinking: minimal\n        parallel: 1\n`;
/** One bad value, so the gate refuses before anything is scored. The line names the file that supplied it, which is why every case below builds its own fixture. */
const BAD_VALUE_CONFIG = `providers:\n  strata:\n    models:\n      beta:\n        thinking: turbo\n`;

type Paths = { cwd: string; home: string; configFile: string };

async function fixture(name: string, configText: string): Promise<Paths> {
	const dir = await mkdtemp(join(tmpdir(), `agent-orchestration-tools-${name}-`));
	const cwd = join(dir, "workspace");
	const home = join(dir, "home");
	for (const root of [join(cwd, ".agents"), join(home, ".pi", "agent"), join(home, ".agents", "configs")]) {
		await mkdir(root, { recursive: true });
	}
	const configFile = join(cwd, ".agents", BASENAME);
	if (configText !== "") await writeFile(configFile, configText);
	return { cwd, home, configFile };
}

/** One call against one fixture. The environment is isolated before the handler runs, and arguments go through the same hooks Pi uses. */
async function call(name: string, args: Record<string, unknown>, paths: Paths): Promise<any> {
	const previousHome = process.env.HOME;
	delete process.env[ENV_PATH_NAME];
	delete process.env.PI_LEDGER_PATH;
	process.env.HOME = paths.home;
	try {
		const prepared = tools[name].prepareArguments(args);
		const validated = validateToolArguments(tools[name], { type: "toolCall", id: "test", name, arguments: prepared } as any);
		return await tools[name].execute("test", validated, undefined, undefined, { cwd: paths.cwd });
	} finally {
		if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
	}
}

// Only the schema step, for what it decides before a handler is reached at all.
function validate(name: string, args: Record<string, unknown>): any {
	return validateToolArguments(tools[name], { type: "toolCall", id: "test", name, arguments: tools[name].prepareArguments(args) } as any);
}

test("registers exactly the two query tools with queries required and a required label in each schema", async () => {
	assert.deepEqual(Object.keys(tools), [PROVIDERS, COMPLEXITIES]);
	const requiredFields: Record<string, string[]> = { [PROVIDERS]: ["label"], [COMPLEXITIES]: ["label", "role"] };
	for (const name of [PROVIDERS, COMPLEXITIES]) {
		const queryItem = tools[name].parameters.properties.queries;
		assert.equal(tools[name].parameters.type, "object");
		assert.deepEqual(tools[name].parameters.required, ["queries"]);
		assert.equal(queryItem.type, "array");
		assert.deepEqual(queryItem.items.required, requiredFields[name]);
		assert.equal(queryItem.items.properties.label.type, "string");
		// No path argument on either tool: the config comes from the resolution order, so nothing outside the schema is accepted.
		assert.equal(tools[name].parameters.additionalProperties, false);
		assert.equal(queryItem.items.additionalProperties, false);
	}
});

test("the schema refuses an absent required field before a handler is reached", async () => {
	for (const name of [PROVIDERS, COMPLEXITIES]) {
		const extra = name === PROVIDERS ? { provider: "strata" } : { role: "worker" };
		assert.throws(() => validate(name, { queries: [extra] }), /queries\.0\.label/);
	}
	// The complexities tool needs its role as well, so a call that has only a label is refused for the missing field first.
	assert.throws(() => validate(COMPLEXITIES, { queries: [{ label: "worker" }] }), /queries\.0\.role/);
});

test("a label that is empty after trimming passes the schema and is refused as content before anything is scored", async () => {
	const f = await fixture("label-content", VALID_CONFIG);
	try {
		// minLength 1 is satisfied by spaces, so presence and type are the schema's decision and the content check belongs to checkQueryLabels.
		const args = { queries: [{ label: "   " }, { label: "worker" }, { label: "worker" }] };
		assert.deepEqual(validate(PROVIDERS, args).queries[0].label, "   ");
		const refusedLabels = ["queries[0].label must be a non-empty string after trimming", 'queries[2].label duplicates queries[1] ("worker")'];
		const result = await call(PROVIDERS, args, f);
		assert.equal(result.isError, true);
		// The refusal is the whole output: nothing was scored, because labels are checked before scoring starts.
		assert.equal(textOf(result), `${PROVIDERS}: ${refusedLabels.join("\n")}`);
		assert.equal((await call(COMPLEXITIES, { queries: [{ label: "worker", role: "worker" }, { label: "worker", role: "scout" }] }, f)).isError, true);
	} finally {
		await rm(f.cwd, { recursive: true, force: true });
		await rm(f.home, { recursive: true, force: true });
	}
});

test("both tools run the gate first and refuse with the problem list unchanged", async () => {
	const f = await fixture("gate-refusal", BAD_VALUE_CONFIG);
	const line = `${f.configFile}: providers.strata.models.beta.thinking must be one of off, minimal, low, medium, high, xhigh, max`;
	try {
		const queriesByTool: Record<string, Record<string, unknown>> = { [PROVIDERS]: { label: "worker", provider: "strata" }, [COMPLEXITIES]: { label: "worker", role: "worker", complexity: "low-local" } };
		for (const name of [PROVIDERS, COMPLEXITIES]) {
			const result = await call(name, { queries: [queriesByTool[name]] }, f);
			assert.equal(result.isError, true);
			assert.equal(textOf(result), `${name}: ${line}`);
		}
		// The gate runs before the label check, so a call with both problems reports only the config one.
		const both = await call(PROVIDERS, { queries: [{ label: "worker" }, { label: "worker" }] }, f);
		assert.equal(textOf(both), `${PROVIDERS}: ${line}`);
	} finally {
		await rm(f.cwd, { recursive: true, force: true });
		await rm(f.home, { recursive: true, force: true });
	}
});

test("answers a providers call with each query echoed and its rows in reported shape", async () => {
	const f = await fixture("providers-shape", VALID_CONFIG);
	try {
		// q1 names no tags at all, so the handler supplies the empty list the response builder reads, and reaches the inclusive threshold
		// through an exact provider name alone. q2 has only a tag signal, so it reports best_score and a note instead of a row.
		const response = await answered(PROVIDERS, { queries: [{ label: "worker", provider: "strata" }, { label: "slow", tags: ["local"] }] }, f);
		assert.deepEqual(response, {
			queries: [
				{ id: "q1", label: "worker", tags: [], best_score: 0.3, tie: false, notes: [], provider: "strata", model: null },
				{ id: "q2", label: "slow", tags: ["local"], best_score: 0.2, tie: false, notes: ["q2: nothing passed, providers.strata.models.alpha scored 0.2, which is below the inclusive threshold 0.3"], provider: null, model: null },
			],
			effective_config: { threshold: 0.3, result_cap: 3 },
			results: [
				{ queryId: "q1", label: "worker", provider: "strata", model: "alpha", thinking: "low", parallel: 2, score: 0.3, truncated: false, source_layer: "providers.strata.models.alpha", field_layers: {} },
			],
		});
	} finally {
		await rm(f.cwd, { recursive: true, force: true });
		await rm(f.home, { recursive: true, force: true });
	}
});

test("answers a complexities call with role and complexity added to each row", async () => {
	const f = await fixture("complexities-shape", VALID_COMPLEXITY_CONFIG);
	try {
		const response = await answered(COMPLEXITIES, { queries: [{ label: "fast", role: "worker", complexity: "low-local", tags: ["cheap"] }] }, f);
		assert.deepEqual(response, {
			queries: [{ id: "q1", label: "fast", role: "worker", tags: ["cheap"], best_score: 0.6, tie: false, notes: [] }],
			effective_config: { threshold: 0.3, result_cap: 3 },
			results: [
				{ queryId: "q1", label: "fast", role: "worker", complexity: "low-local", provider: "strata", model: "alpha", thinking: "minimal", parallel: 1, score: 0.6, truncated: false, source_layer: "complexities.low-local.agents.worker", field_layers: {} },
			],
		});
	} finally {
		await rm(f.cwd, { recursive: true, force: true });
		await rm(f.home, { recursive: true, force: true });
	}
});
