import { test } from "node:test";
import assert from "node:assert/strict";
import { QUERY_SCORES, THINKING_VOCABULARY } from "./constants.ts";

test("the built-in scoring object holds the documented values", () => {
	assert.deepEqual(QUERY_SCORES, {
		threshold: 0.3,
		result_cap: 3,
		provider: { provider: 0.3, model: 0.3, provider_model: 0.4 },
		complexity: { partial: 0.3, exact: 0.4 },
		shared: { tags: 0.2, name_partial: 0.1 },
	});
});

test("scoring thresholds and weights are read as written", () => {
	assert.equal(QUERY_SCORES.threshold, 0.3);
	assert.equal(QUERY_SCORES.result_cap, 3);
	assert.equal(QUERY_SCORES.provider.provider, 0.3);
	assert.equal(QUERY_SCORES.provider.model, 0.3);
	assert.equal(QUERY_SCORES.provider.provider_model, 0.4);
	assert.equal(QUERY_SCORES.complexity.partial, 0.3);
	assert.equal(QUERY_SCORES.complexity.exact, 0.4);
	assert.equal(QUERY_SCORES.shared.tags, 0.2);
	assert.equal(QUERY_SCORES.shared.name_partial, 0.1);
});

test("the thinking vocabulary is the documented set in order", () => {
	assert.deepEqual([...THINKING_VOCABULARY], ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
});
