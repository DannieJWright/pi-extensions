// Unit tests for the cross-root deep merge. Every input is built in memory and the paths are placeholders,
// so nothing here reads a config file, a real home directory, or any live Pi state.

import assert from "node:assert/strict";
import { test } from "node:test";
import { type ParsedDocument, type SourceRoot } from "./load.ts";
import { fieldOrigin, mergeDocuments, type MergedConfig } from "./merge.ts";

const WORKSPACE = "<workspace>/.agents/agent-orchestration.yaml";
const PI_ROOT = "<pi-home>/.pi/agent/agent-orchestration.yaml";
const AGENT_ROOT = "<agent-home>/.agents/configs/agent-orchestration.yaml";

/** One parsed document as the loader would hand it over, already placed at its root. */
function doc(root: SourceRoot, path: string, values: Record<string, unknown>): ParsedDocument {
	return { source: { root, path, read: true, status: "read", reason: "" }, values };
}

test("objects merge field by field, with the higher-priority file winning each field", () => {
	const merged = mergeDocuments([
		doc("workspace", WORKSPACE, { scoring: { weights: { shared: { tags: 0.25 } }, threshold: 0.4 } }),
		doc("pi", PI_ROOT, { scoring: { weights: { shared: { tags: 0.2, name_partial: 0.1 }, complexity: { exact: 0.4 } } } }),
	]);
	assert.deepEqual(merged.values, {
		scoring: { weights: { shared: { tags: 0.25, name_partial: 0.1 }, complexity: { exact: 0.4 } }, threshold: 0.4 },
	}, "the workspace override replaced one field without dropping anything else");
	assert.equal(fieldOrigin(merged, "scoring.weights.shared.tags"), WORKSPACE);
	assert.equal(fieldOrigin(merged, "scoring.weights.shared.name_partial"), PI_ROOT);
	assert.equal(fieldOrigin(merged, "scoring.threshold"), WORKSPACE);
});

test("a lower-priority file contributes only what nothing above it defines", () => {
	const merged = mergeDocuments([doc("pi", PI_ROOT, { defaults: { thinking: "medium" } }), doc("agent", AGENT_ROOT, { defaults: { thinking: "high", parallel: 3 } })]);
	assert.deepEqual(merged.values, { defaults: { thinking: "medium", parallel: 3 } });
	assert.equal(fieldOrigin(merged, "defaults.parallel"), AGENT_ROOT);
});

test("arrays are replaced whole, never concatenated", () => {
	const merged = mergeDocuments([
		doc("workspace", WORKSPACE, { providers: { strata: { tags: ["local"] } } }),
		doc("agent", AGENT_ROOT, { providers: { strata: { tags: ["sequential", "cheap"] }, other: { tags: ["remote"] } } }),
	]);
	assert.deepEqual(merged.values, { providers: { strata: { tags: ["local"] }, other: { tags: ["remote"] } } });
	// A field inside a value taken whole resolves through that value's entry.
	assert.equal(fieldOrigin(merged, "providers.strata.tags[0]"), WORKSPACE);
});

test("a model object is replaced whole, not merged field by field", () => {
	const merged = mergeDocuments([
		doc("workspace", WORKSPACE, { complexities: { "low-local": { defaults: { model: { provider: "strata", id: "qwen3.8-flash-next" } } } } }),
		doc("pi", PI_ROOT, { complexities: { "low-local": { defaults: { model: { provider: "github-copilot", id: "claude-sonnet-5.5" }, thinking: "high" } } } }),
	]);
	// Provider and id came from the same file; a recursive merge would have mixed them. The sibling field still merges.
	assert.deepEqual(merged.values, { complexities: { "low-local": { defaults: { model: { provider: "strata", id: "qwen3.8-flash-next" }, thinking: "high" } } } });
	assert.equal(fieldOrigin(merged, "complexities.low-local.defaults.model"), WORKSPACE);
	assert.equal(fieldOrigin(merged, "complexities.low-local.defaults.thinking"), PI_ROOT);
});

test("shorthand defaults.model under a provider becomes { provider, id } before the merge", () => {
	const lower = doc("agent", AGENT_ROOT, { providers: { strata: { defaults: { model: "qwen3.8-flash-next", thinking: "medium" } } } });
	const onlyShorthand = mergeDocuments([lower]);
	assert.deepEqual((onlyShorthand.values.providers as Record<string, Record<string, Record<string, unknown>>>).strata.defaults.model, { provider: "strata", id: "qwen3.8-flash-next" });
	assert.equal(fieldOrigin(onlyShorthand, "providers.strata.defaults.model"), AGENT_ROOT, "the normalised value keeps the file that wrote the shorthand");

	// Normalising first is what lets a higher-priority model object replace the shorthand as one unit instead of filling in its id.
	const both = mergeDocuments([doc("workspace", WORKSPACE, { providers: { strata: { defaults: { model: { provider: "strata", id: "glm-4.9" } } } } }), lower]);
	assert.deepEqual(both.values, { providers: { strata: { defaults: { model: { provider: "strata", id: "glm-4.9" }, thinking: "medium" } } } });
	assert.equal(fieldOrigin(both, "providers.strata.defaults.model"), WORKSPACE);
});

test("a non-string shorthand is left for the validator to refuse", () => {
	// An unquoted `3.5` parses as a number, which is why the documented config form requires quoting.
	const merged = mergeDocuments([doc("pi", PI_ROOT, { providers: { strata: { defaults: { model: 3.5 } } } })]);
	assert.equal((merged.values.providers as Record<string, Record<string, Record<string, unknown>>>).strata.defaults.model, 3.5);
});

test("every field names the file it came from, and nothing invents one", () => {
	const merged = mergeDocuments([doc("workspace", WORKSPACE, { scoring: { result_cap: 2 }, complexities: { "remote-low": { tags: ["remote"] } } })]);
	for (const path of ["scoring.result_cap", "complexities.remote-low.tags"]) {
		assert.equal(fieldOrigin(merged, path), WORKSPACE, `${path} names the file that supplied it`);
	}
	assert.equal(fieldOrigin(merged, "defaults.thinking"), "", "no file defined it, so there is no origin to name");
});

test("merging does not change the documents it was given", () => {
	const input = doc("agent", AGENT_ROOT, { providers: { strata: { defaults: { model: "qwen3.8-flash-next" } } }, scoring: { threshold: 0.5 } });
	const before = structuredClone(input);
	mergeDocuments([input]);
	assert.deepEqual(input, before);
});

// Reference positions are found by structure: the parent block is a defaults block or a role entry. The key name alone decides nothing.
test("an entry named model merges field by field at a model id and at a role name", () => {
	const modelId = mergeDocuments([
		doc("workspace", WORKSPACE, { providers: { strata: { models: { model: { tags: ["local"] } } } } }),
		doc("pi", PI_ROOT, { providers: { strata: { models: { model: { parallel: 2, tags: ["remote"] } } } } }),
	]);
	assert.deepEqual(modelId.values, { providers: { strata: { models: { model: { tags: ["local"], parallel: 2 } } } } });
	assert.equal(fieldOrigin(modelId, "providers.strata.models.model.parallel"), PI_ROOT);

	const roleName = mergeDocuments([
		doc("workspace", WORKSPACE, { complexities: { low: { agents: { model: { thinking: "high" } } } } }),
		doc("pi", PI_ROOT, { complexities: { low: { agents: { model: { parallel: 2, thinking: "low" } } } } }),
	]);
	assert.deepEqual(roleName.values, { complexities: { low: { agents: { model: { thinking: "high", parallel: 2 } } } } });
	assert.equal(fieldOrigin(roleName, "complexities.low.agents.model.parallel"), PI_ROOT);
});

test("a model reference is replaced whole at each of its four positions", () => {
	const high = { provider: "strata", id: "one" };
	const low = { provider: "other", id: "two" };
	const place = (reference: Record<string, string>): Record<string, unknown> => ({
		defaults: { model: reference },
		providers: { strata: { defaults: { model: reference } } },
		complexities: { low: { defaults: { model: reference }, agents: { worker: { model: reference } } } },
	});
	const merged = mergeDocuments([doc("workspace", WORKSPACE, place({ provider: "strata" })), doc("pi", PI_ROOT, place(low)), doc("agent", AGENT_ROOT, place(high))]);
	assert.deepEqual(merged.values, place({ provider: "strata" }), "the higher-priority pair wins whole; no half is borrowed");
});
