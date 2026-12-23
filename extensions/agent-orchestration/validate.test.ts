// Unit tests for the validation gate's key and value checks, its cross-reference checks, and the effective scoring
// merge. The pure checks run on documents built in memory with placeholder paths; the gate itself runs against fixtures
// in a temporary directory with HOME pointed at that home and both Pi path variables cleared before each case, so no
// test reads a real ~/.pi or ~/.agents.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { serializeYaml } from "../../lib/yaml.ts";
import { QUERY_SCORES } from "./constants.ts";
import { type LoadContext, type ParsedDocument, type SourceRoot } from "./load.ts";
import { mergeDocuments } from "./merge.ts";
import { checkConfig, checkCrossReferences, checkValues, effectiveScoring } from "./validate.ts";

const WORKSPACE = "<workspace>/.agents/agent-orchestration.yaml";
const BASENAME = "agent-orchestration.yaml";

/** One parsed document as the loader hands it over, already placed at its root. */
function doc(root: SourceRoot, path: string, values: Record<string, unknown>): ParsedDocument {
	return { source: { root, path, read: true, status: "read", reason: "" }, values };
}

/** A problem line exactly as the gate writes it: the file that supplied the field, then the field path. */
function problem(file: string, fieldPath: string, expectation: string): string {
	return `${file}: ${fieldPath} ${expectation}`;
}

/** The checks as the gate runs them, on the merged result rather than on one file. */
function refuse(values: Record<string, unknown>, file: string = WORKSPACE): string[] {
	return checkValues(mergeDocuments([doc("workspace", file, values)]));
}

/** Both passes in the order the gate runs them: keys and values first, then the names that point across blocks. */
function refuseAll(values: Record<string, unknown>, file: string = WORKSPACE): string[] {
	const merged = mergeDocuments([doc("workspace", file, values)]);
	return [...checkValues(merged), ...checkCrossReferences(merged)];
}

/** Problem lines are compared as a set: the order they come out in follows the document, which these tests do not claim. */
function ordered(lines: string[]): string[] {
	return [...lines].sort();
}

function isolatedEnv(home: string): Record<string, string | undefined> {
	const env = { ...process.env };
	delete env.PI_AGENT_ORCHESTRATION_PATH;
	delete env.PI_LEDGER_PATH;
	env.HOME = home;
	return env;
}

async function fixture(name: string): Promise<{ dir: string; context: LoadContext }> {
	const dir = await mkdtemp(join(tmpdir(), `agent-orchestration-validate-${name}-`));
	const cwd = join(dir, "workspace");
	const home = join(dir, "home");
	for (const root of [join(cwd, ".agents"), join(home, ".pi", "agent"), join(home, ".agents", "configs")]) {
		await mkdir(root, { recursive: true });
	}
	return { dir, context: { cwd, home, env: isolatedEnv(home) } };
}

test("unknown top-level keys are refused naming the field path and the file", () => {
	assert.deepEqual(refuse({ scoring: {}, marker: 1 }), [problem(WORKSPACE, "marker", "is an unknown key (expected one of scoring, defaults, providers, complexities)")]);
});

test("unknown block keys are refused at every level", () => {
	const problems = refuse({
		scoring: { weights: { shared: { tags: 0.2 }, extra_group: {} } },
		defaults: { thinking: "medium", parallel: 1, complexity: "low-local", extra: 1 },
		providers: { strata: { tags: ["local"], models: { "qwen3.8-flash-next": { tags: [], extra: 1 } }, extra: 1 } },
		complexities: { "low-local": { agents: { worker: { thinking: "medium", extra: 1 } }, extra: 1 } },
	});
	assert.deepEqual(ordered(problems), ordered([
		problem(WORKSPACE, "scoring.weights.extra_group", "is an unknown key (expected one of provider, complexity, shared)"),
		problem(WORKSPACE, "defaults.extra", "is an unknown key (expected one of model, thinking, parallel, complexity)"),
		problem(WORKSPACE, "providers.strata.extra", "is an unknown key (expected one of tags, defaults, models)"),
		problem(WORKSPACE, "providers.strata.models.qwen3.8-flash-next.extra", "is an unknown key (expected one of tags, thinking, parallel)"),
		problem(WORKSPACE, "complexities.low-local.extra", "is an unknown key (expected one of tags, defaults, agents)"),
		problem(WORKSPACE, "complexities.low-local.agents.worker.extra", "is an unknown key (expected one of model, thinking, parallel)"),
	]), "one line per unknown key, each naming its own position");
});

test("thinking outside the documented vocabulary is refused", () => {
	assert.deepEqual(refuse({ complexities: { "low-local": { agents: { worker: { thinking: "ultra" } } } } }), [
		problem(WORKSPACE, "complexities.low-local.agents.worker.thinking", "must be one of off, minimal, low, medium, high, xhigh, max"),
	]);
	for (const level of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
		assert.deepEqual(refuse({ defaults: { thinking: level } }), [], `${level} is accepted`);
	}
});

test("parallel must be an integer, -1 or 1 or greater", () => {
	for (const value of [-1, 1, 5]) assert.deepEqual(refuse({ providers: { strata: { models: { "qwen3.8-flash-next": { parallel: value } } } } }), [], `${value} is a valid ceiling`);
	assert.deepEqual(refuse({ defaults: { parallel: 0 } }), [problem(WORKSPACE, "defaults.parallel", "must be an integer, -1 or 1 or greater")]);
	assert.deepEqual(refuse({ defaults: { parallel: -2 } }), [problem(WORKSPACE, "defaults.parallel", "must be an integer, -1 or 1 or greater")]);
	assert.deepEqual(refuse({ defaults: { parallel: 2.5 } }), [problem(WORKSPACE, "defaults.parallel", "must be an integer, -1 or 1 or greater")]);
});

test("a model default needs provider and id together", () => {
	assert.deepEqual(refuse({ defaults: { model: { provider: "strata", id: "qwen3.8-flash-next" } } }), [], "both halves present is accepted");
	assert.deepEqual(refuse({ defaults: { model: { provider: "strata" } } }), [problem(WORKSPACE, "defaults.model", "must name provider and id together")]);
	assert.deepEqual(refuse({ defaults: { model: { id: "qwen3.8-flash-next" } } }), [problem(WORKSPACE, "defaults.model", "must name provider and id together")]);
	// A string shorthand is normalised only under a provider, so anything else reaches this check as written.
	assert.deepEqual(refuse({ defaults: { model: "qwen3.8-flash-next" } }), [problem(WORKSPACE, "defaults.model", "must be a mapping of provider and id")]);
	assert.deepEqual(refuse({ complexities: { "low-local": { agents: { worker: { model: { provider: "strata", id: "glm-4.9", extra: 1 } } } } } }), [
		problem(WORKSPACE, "complexities.low-local.agents.worker.model.extra", "is an unknown key (expected one of provider, id)"),
	]);
});

// A reference is checked by presence only: the name has to be somewhere this config defines it. An absent field is not
// a problem, because every block here is optional.
test("defaults.complexity must name an existing complexity", () => {
	assert.deepEqual(refuseAll({ defaults: { complexity: "low-local" }, complexities: { "low-local": {} } }), [], "a name present under complexities resolves");
	assert.deepEqual(refuseAll({ complexities: { "low-local": {} } }), [], "nothing named means nothing to resolve");
	assert.deepEqual(refuseAll({ defaults: { complexity: "remote-low" }, complexities: { "low-local": {} } }), [
		problem(WORKSPACE, "defaults.complexity", "names complexity remote-low, which is not defined under complexities"),
	]);
});

test("every model reference points at a provider and model id under providers", () => {
	const resolving = {
		providers: { strata: { models: { "qwen3.8-flash-next": {}, "glm-4.9": {} } } },
		defaults: { model: { provider: "strata", id: "qwen3.8-flash-next" } },
		complexities: { "low-local": { defaults: { model: { provider: "strata", id: "glm-4.9" } }, agents: { worker: { model: { provider: "strata", id: "qwen3.8-flash-next" } } } } },
	};
	assert.deepEqual(refuseAll(resolving), [], "each reference reads through its own path");

	// The same three positions with one half pointing at something the config does not define.
	assert.deepEqual(ordered(refuseAll({ defaults: { model: { provider: "github-copilot", id: "glm-4.9" } } })), [
		problem(WORKSPACE, "defaults.model", "names provider github-copilot, which is not defined under providers"),
	], "an unknown provider is reported before its model id");
	assert.deepEqual(ordered(refuseAll({
		providers: { strata: { models: { "qwen3.8-flash-next": {} } } },
		complexities: { "low-local": { agents: { worker: { model: { provider: "strata", id: "glm-4.9" } } } } },
	})), [problem(WORKSPACE, "complexities.low-local.agents.worker.model", "names model id glm-4.9, which is not defined under providers.strata.models")]);
	assert.deepEqual(ordered(refuseAll({
		providers: { strata: { models: { "qwen3.8-flash-next": {} } } },
		complexities: { "low-local": { defaults: { model: { provider: "strata", id: "glm-4.9" } } } },
	})), [problem(WORKSPACE, "complexities.low-local.defaults.model", "names model id glm-4.9, which is not defined under providers.strata.models")]);
});

// A shorthand is normalised inside one file before merge, so it resolves as a model object like any other spelling.
test("a provider's shorthand default must name a model id under that provider", () => {
	assert.deepEqual(refuseAll({ providers: { strata: { defaults: { model: "qwen3.8-flash-next" }, models: { "qwen3.8-flash-next": {} } } } }), [], "the shorthand resolves against its own provider");
	assert.deepEqual(refuseAll({ providers: { strata: { defaults: { model: "glm-4.9" }, models: { "qwen3.8-flash-next": {} } } } }), [
		problem(WORKSPACE, "providers.strata.defaults.model", "names model id glm-4.9, which is not defined under providers.strata.models"),
	]);
});

test("scoring values are refused outside their ranges", () => {
	const problems = refuse({
		scoring: { threshold: 1, result_cap: 0, weights: { shared: { tags: 0, name_partial: 1.5 }, provider: { provider: "0.3" } } },
	});
	assert.deepEqual(ordered(problems), ordered([
		problem(WORKSPACE, "scoring.threshold", "must be a number in (0, 1)"),
		problem(WORKSPACE, "scoring.result_cap", "must be an integer of 1 or more"),
		problem(WORKSPACE, "scoring.weights.shared.tags", "must be a number in (0, 1]"),
		problem(WORKSPACE, "scoring.weights.shared.name_partial", "must be a number in (0, 1]"),
		problem(WORKSPACE, "scoring.weights.provider.provider", "must be a number in (0, 1]"),
	]), "the boundary that belongs to each field decides the line");

	// The documented boundaries that pass: a weight may equal 1, a threshold may not.
	assert.deepEqual(refuse({ scoring: { threshold: 0.3, result_cap: 1, weights: { complexity: { exact: 1 } } } }), []);
});

// An award name inside a weight group is checked against the constants of that same group, so there is no second list.
test("unknown weight award names are refused against their own group", () => {
	assert.deepEqual(refuse({ scoring: { weights: { shared: { extra_award: 0.1 } } } }), [
		problem(WORKSPACE, "scoring.weights.shared.extra_award", "is an unknown key (expected one of tags, name_partial)"),
	], "the award list comes from the constants of its group");
	// The same rule read through a second root, so the line still names the file that supplied the award.
	const piFile = "<pi-home>/.pi/agent/agent-orchestration.yaml";
	assert.deepEqual(refuse({ scoring: { weights: { provider: { extra_award: 0.1 } } } }, piFile), [
		problem(piFile, "scoring.weights.provider.extra_award", "is an unknown key (expected one of provider, model, provider_model)"),
	], "a line names the file that supplied the award, not only the field path");
});

test("scoring.weights deep-merges over the built-in constants", () => {
	const effective = effectiveScoring({ weights: { shared: { tags: 0.25 } }, threshold: 0.4 });
	assert.deepEqual(effective, {
		threshold: 0.4,
		result_cap: QUERY_SCORES.result_cap,
		weights: {
			provider: structuredClone(QUERY_SCORES.provider),
			complexity: structuredClone(QUERY_SCORES.complexity),
			shared: { ...structuredClone(QUERY_SCORES.shared), tags: 0.25 },
		},
	}, "a key the config leaves out takes the constant");
	assert.equal(effective.weights.shared.name_partial, QUERY_SCORES.shared.name_partial, "an untouched award still reads as the constant");
	assert.deepEqual(effectiveScoring({}), {
		threshold: QUERY_SCORES.threshold,
		result_cap: QUERY_SCORES.result_cap,
		weights: { provider: structuredClone(QUERY_SCORES.provider), complexity: structuredClone(QUERY_SCORES.complexity), shared: structuredClone(QUERY_SCORES.shared) },
	}, "nothing supplied means the constants unchanged");
});

test("the gate resolves one path, reads once, merges and checks", async () => {
	const f = await fixture("gate-");
	try {
		await writeFile(join(f.context.cwd, ".agents", BASENAME), `defaults:\n  thinking: ultra\n`);
		await writeFile(join(f.context.home, ".pi", "agent", BASENAME), `scoring:\n  threshold: 1.5\n`);
		const gate = checkConfig(f.context);
		assert.deepEqual(Object.keys(gate).sort(), ["merged", "ok", "path", "problems", "scoring", "sources", "warnings"]);
		assert.equal(gate.ok, false, "problems set ok");
		assert.deepEqual(gate.path, join(f.context.cwd, ".agents", BASENAME), "the highest-priority file that contributed");
		assert.deepEqual(ordered(gate.problems), ordered([
			problem(join(f.context.cwd, ".agents", BASENAME), "defaults.thinking", "must be one of off, minimal, low, medium, high, xhigh, max"),
			problem(join(f.context.home, ".pi", "agent", BASENAME), "scoring.threshold", "must be a number in (0, 1)"),
		]), "each line names the file that supplied the field, not only the field path");
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

// The cross-reference pass reads the merged result, so a reference in one root can resolve against a block another
// root supplied. Each line still names the file that wrote the reference.
test("cross-reference problems name the field path and the file that supplied it", async () => {
	const f = await fixture("references-");
	try {
		await writeFile(join(f.context.cwd, ".agents", BASENAME), `defaults:\n  complexity: remote-low\n`);
		await writeFile(join(f.context.home, ".pi", "agent", BASENAME), `providers:\n  strata:\n    models:\n      qwen3.8-flash-next: {}\n`);
		await writeFile(join(f.context.home, ".agents", "configs", BASENAME), `complexities:\n  low-local:\n    agents:\n      worker:\n        model:\n          provider: github-copilot\n          id: glm-4.9\n`);
		const gate = checkConfig(f.context);
		assert.equal(gate.ok, false);
		assert.deepEqual(ordered(gate.problems), ordered([
			problem(join(f.context.cwd, ".agents", BASENAME), "defaults.complexity", "names complexity remote-low, which is not defined under complexities"),
			problem(join(f.context.home, ".agents", "configs", BASENAME), "complexities.low-local.agents.worker.model", "names provider github-copilot, which is not defined under providers"),
		]), "each line names its own originating file, and the reference resolving across roots produces none");
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

test("a warning is reported and does not fail the check", async () => {
	const f = await fixture("warning-");
	try {
		await writeFile(join(f.context.cwd, ".agents", BASENAME), `defaults:\n  parallel: -1\n`);
		await writeFile(join(f.context.cwd, ".agents", "agent-orchestration.yml"), `defaults:\n  thinking: low\n`);
		const gate = checkConfig(f.context);
		assert.equal(gate.ok, true, "only problems decide ok");
		assert.deepEqual(gate.problems, []);
		assert.equal(gate.warnings.length, 1, "the ignored second spelling at the same root is a warning");
		assert.match(gate.warnings[0], /ignored .*\.yml$/);
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

test("the gate reports effective scoring for a config that passes", async () => {
	const f = await fixture("effective-");
	try {
		await writeFile(join(f.context.home, ".agents", "configs", BASENAME), `scoring:\n  result_cap: 2\n  weights:\n    shared:\n      tags: 0.25\n`);
		const gate = checkConfig(f.context);
		assert.equal(gate.ok, true);
		assert.deepEqual(gate.problems, []);
		assert.deepEqual(gate.scoring, {
			threshold: QUERY_SCORES.threshold,
			result_cap: 2,
			weights: { provider: structuredClone(QUERY_SCORES.provider), complexity: structuredClone(QUERY_SCORES.complexity), shared: { ...structuredClone(QUERY_SCORES.shared), tags: 0.25 } },
		}, "values as they resolve, with the constants behind them");
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

// Every position is checked against its own expected type; each refusal names the field path, and the same config
// through the gate makes orchestrate_check report ok: false.
const MAPPING_REFUSALS: { position: string; values: Record<string, unknown>; fieldPath: string; expectation: string }[] = [
	{ position: "top-level block", values: { providers: 5 }, fieldPath: "providers", expectation: "must be a mapping of provider names to provider entries" },
	{ position: "scoring block", values: { scoring: "fast" }, fieldPath: "scoring", expectation: "must be a mapping of threshold, result_cap and weights" },
	{ position: "defaults block", values: { defaults: 5 }, fieldPath: "defaults", expectation: "must be a mapping of model, thinking, parallel and complexity" },
	{ position: "provider entry", values: { providers: { acme: 5 } }, fieldPath: "providers.acme", expectation: "must be a mapping of tags, defaults and models" },
	{ position: "provider defaults block", values: { providers: { acme: { defaults: 5 } } }, fieldPath: "providers.acme.defaults", expectation: "must be a mapping of model, thinking and parallel" },
	{ position: "provider models block", values: { providers: { acme: { models: 5 } } }, fieldPath: "providers.acme.models", expectation: "must be a mapping of model ids to model entries" },
	{ position: "model entry", values: { providers: { acme: { models: { m: 5 } } } }, fieldPath: "providers.acme.models.m", expectation: "must be a mapping of tags, thinking and parallel" },
	{ position: "complexity entry", values: { complexities: { low: 5 } }, fieldPath: "complexities.low", expectation: "must be a mapping of tags, defaults and agents" },
	{ position: "complexity defaults block", values: { complexities: { low: { defaults: "x" } } }, fieldPath: "complexities.low.defaults", expectation: "must be a mapping of model, thinking and parallel" },
	{ position: "agents block", values: { complexities: { low: { agents: 5 } } }, fieldPath: "complexities.low.agents", expectation: "must be a mapping of role names to role entries" },
	{ position: "role entry", values: { complexities: { low: { agents: { worker: 5 } } } }, fieldPath: "complexities.low.agents.worker", expectation: "must be a mapping of model, thinking and parallel" },
	{ position: "weight group", values: { scoring: { weights: { provider: 0.5 } } }, fieldPath: "scoring.weights.provider", expectation: "must be a mapping of award names to numbers" },
	{ position: "weights table", values: { scoring: { weights: 5 } }, fieldPath: "scoring.weights", expectation: "must be a mapping of weight groups to award tables" },
];

test("a value of the wrong shape where a mapping belongs is refused at every position", () => {
	for (const { position, values, fieldPath, expectation } of MAPPING_REFUSALS) {
		assert.deepEqual(refuse(values), [problem(WORKSPACE, fieldPath, expectation)], position);
	}
	for (const value of ["text", ["a"], 1.5, null]) {
		assert.deepEqual(refuse({ providers: { acme: { models: { m: value } } } }), [problem(WORKSPACE, "providers.acme.models.m", "must be a mapping of tags, thinking and parallel")], `a ${JSON.stringify(value)} model entry`);
	}
});

test("tags must be a list of strings", () => {
	const positions: [string, Record<string, unknown>, string][] = [
		["provider tags", { providers: { acme: { tags: "fast" } } }, "providers.acme.tags"],
		["model tags", { providers: { acme: { models: { m: { tags: "fast" } } } } }, "providers.acme.models.m.tags"],
		["complexity tags", { complexities: { low: { tags: "fast" } } }, "complexities.low.tags"],
	];
	for (const [position, values, fieldPath] of positions) {
		assert.deepEqual(refuse(values), [problem(WORKSPACE, fieldPath, "must be a list of strings")], `${position}: a single value`);
	}
	assert.deepEqual(refuse({ providers: { acme: { models: { m: { tags: ["fast", 5, ["x"]] } } } } }), [
		problem(WORKSPACE, "providers.acme.models.m.tags[1]", "must be a string"),
		problem(WORKSPACE, "providers.acme.models.m.tags[2]", "must be a string"),
	], "an element that is not a string");
	assert.deepEqual(refuse({ providers: { acme: { tags: [], models: { m: { tags: ["fast"] } } } } }), [], "lists of strings are accepted");
});

test("thinking is one string from the vocabulary and nothing else", () => {
	const expectation = "must be one of off, minimal, low, medium, high, xhigh, max";
	assert.deepEqual(refuse({ defaults: { thinking: ["high"] } }), [problem(WORKSPACE, "defaults.thinking", expectation)], "a list is not a string");
	assert.deepEqual(refuse({ providers: { acme: { models: { m: { thinking: 1 } } } } }), [problem(WORKSPACE, "providers.acme.models.m.thinking", expectation)], "a number is not a string");
	assert.deepEqual(refuse({ complexities: { low: { agents: { worker: { thinking: null } } } } }), [problem(WORKSPACE, "complexities.low.agents.worker.thinking", expectation)], "an empty value is not a string");
});

test("defaults.complexity must be one string", () => {
	const expectation = "must be a string naming a complexity";
	assert.deepEqual(refuseAll({ defaults: { complexity: ["low"] }, complexities: { low: {} } }), [problem(WORKSPACE, "defaults.complexity", expectation)]);
	assert.deepEqual(refuseAll({ defaults: { complexity: 5 }, complexities: { low: {} } }), [problem(WORKSPACE, "defaults.complexity", expectation)]);
});

test("the allowed shapes still pass the type checks", () => {
	assert.deepEqual(refuseAll({
		scoring: { threshold: 0.4, result_cap: 2, weights: { provider: { provider: 0.5 }, shared: { tags: 0.25 } } },
		defaults: { thinking: "high", parallel: 2, complexity: "low", model: { provider: "acme", id: "m" } },
		providers: { acme: { tags: ["fast"], defaults: { model: "m", thinking: "low", parallel: -1 }, models: { m: { tags: ["cheap"], thinking: "off", parallel: 1 } } } },
		complexities: { low: { tags: ["small"], defaults: { thinking: "medium" }, agents: { worker: { model: { provider: "acme", id: "m" }, thinking: "max", parallel: 3 } } } },
	}), []);
});

test("the gate reports ok false for every wrong-shaped position", async () => {
	const f = await fixture("type-gate-");
	try {
		for (const { position, values } of MAPPING_REFUSALS) {
			await writeFile(join(f.context.cwd, ".agents", BASENAME), serializeYaml(values as Record<string, any>));
			assert.equal(checkConfig(f.context).ok, false, position);
		}
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});
