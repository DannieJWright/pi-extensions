// Unit tests for the two scoring engines: provider model rows and complexity entries. Every case runs on documents built
// in memory with placeholder paths, so nothing here reads a real ~/.pi or ~/.agents. The fixture table is the two-provider
// config below, so simulations A, B, C and D are asserted against the scores worked out for it. The threshold and the cap
// belong to `selectPassing`, so these tests expect every row the engine walked, including rows below the threshold.

import assert from "node:assert/strict";
import { test } from "node:test";
import { type ParsedDocument, type SourceRoot } from "./load.ts";
import { mergeDocuments, type MergedConfig } from "./merge.ts";
import { effectiveScoring } from "./validate.ts";
import {
	scoreComplexityRows,
	scoreProviderRows,
	type ComplexityQuerySignals,
	type ProviderQuerySignals,
	type ScoredComplexityRow,
	type ScoredModelRow,
} from "./score.ts";

const WORKSPACE = "<workspace>/.agents/agent-orchestration.yaml";

/** One parsed document as the loader hands it over, already placed at its root. */
function doc(root: SourceRoot, path: string, values: Record<string, unknown>): ParsedDocument {
	return { source: { root, path, read: true, status: "read", reason: "" }, values };
}

/** The two provider rows of the fixture table. Thinking and parallel are left out because they belong to the fill order, not to scoring. */
const PLAN_FIXTURE = {
	providers: {
		strata: { tags: ["local", "sequential"], models: { "qwen3.8-flash-next": { tags: ["cheap", "local", "medium", "smart", "high", "sequential"] } } },
		"github-copilot": { tags: ["remote", "sequential"], models: { "claude-sonnet-5.5": { tags: ["remote", "low", "cheap", "dumb", "github", "copilot"] } } },
	},
};

/** The two complexity entries of the same fixture table. Tags only: thinking, parallel, and the role lookup belong to the fill order, not to scoring. */
const PLAN_COMPLEXITIES = {
	complexities: {
		"low-local": { tags: ["cheap", "low", "local", "dumb", "low-complexity"] },
		"remote-low": { tags: ["remote", "low", "cheap", "dumb", "github", "copilot"] },
	},
};

/** Rows as the engine returns them: config order, unsorted, unfiltered, names exactly as the fixture writes them. */
function scored(values: Record<string, unknown>, signals: ProviderQuerySignals, scoring: Record<string, unknown> = {}): ScoredModelRow[] {
	return scoreProviderRows(mergeDocuments([doc("workspace", WORKSPACE, values)]), signals, effectiveScoring(scoring));
}

/** Complexity rows as the engine returns them, on the same rule: config order, unsorted, unfiltered. */
function scoredComplexity(values: Record<string, unknown>, signals: ComplexityQuerySignals, scoring: Record<string, unknown> = {}): ScoredComplexityRow[] {
	return scoreComplexityRows(mergeDocuments([doc("workspace", WORKSPACE, values)]), signals, effectiveScoring(scoring));
}

test("simulation A: two tag memberships on one model row total 0.4", () => {
	const rows = scored(PLAN_FIXTURE, { tags: ["cheap", "local"] });
	// `local` is a member of the model's own tags, so the parent provider's copy of the same term adds nothing.
	assert.deepEqual(rows, [
		{ provider: "strata", model: "qwen3.8-flash-next", score: 0.4 },
		{ provider: "github-copilot", model: "claude-sonnet-5.5", score: 0.2 },
	]);
});

test("simulation C: four tag memberships on one model row total 0.8", () => {
	const rows = scored(PLAN_FIXTURE, { tags: ["remote", "low", "cheap", "dumb"] });
	// The strata row scores on `cheap` alone. It is below the threshold, which scoring does not apply here.
	assert.deepEqual(rows, [
		{ provider: "strata", model: "qwen3.8-flash-next", score: 0.2 },
		{ provider: "github-copilot", model: "claude-sonnet-5.5", score: 0.8 },
	]);
});

test("a term that is both a tag entry and a name substring takes membership only", () => {
	// `github` is a member of claude-sonnet-5.5's tags and a substring of github-copilot; it earns once at 0.2.
	assert.deepEqual(scored(PLAN_FIXTURE, { tags: ["github"] }), [
		{ provider: "strata", model: "qwen3.8-flash-next", score: 0 },
		{ provider: "github-copilot", model: "claude-sonnet-5.5", score: 0.2 },
	]);
});

test("a term that hits no tag list awards the name substring value", () => {
	// `sonnet` is inside the model id but in neither tag list, so this is the branch the four simulations never reach.
	assert.equal(scored(PLAN_FIXTURE, { tags: ["sonnet"] })[1].score, 0.1);
});

test("exact equality with a name beats membership in a tag list", () => {
	// A fixture built for precedence: each term is simultaneously a tag entry and a config name.
	const fixture = { providers: { local: { tags: ["local"], models: { cheap: { tags: ["cheap"] } } } } };
	assert.deepEqual(scored(fixture, { tags: ["local", "cheap"] }), [{ provider: "local", model: "cheap", score: 0.6 }]);
});

test("the highest qualifying award wins even when a config reverses the built-in order of two values", () => {
	// Nothing checks ordering between groups, so the size order above is the built-in default, not a rule the engine may
	// assume. A term that qualifies for two awards must take the larger whatever each field holds.
	const reversed = { weights: { shared: { tags: 0.2, name_partial: 0.5 } } };
	// `github` is both a member of claude-sonnet-5.5's own tags and a substring of github-copilot: it takes 0.5, not 0.2.
	assert.deepEqual(scored(PLAN_FIXTURE, { tags: ["github"] }, reversed), [
		{ provider: "strata", model: "qwen3.8-flash-next", score: 0 },
		{ provider: "github-copilot", model: "claude-sonnet-5.5", score: 0.5 },
	]);
	// Exact equality with a name is also a substring hit, so an exact-name term compares its name award with the
	// substring award and keeps the larger. Here the substring value is the larger one.
	assert.equal(scored({ providers: { local: { tags: [], models: { cheap: {} } } } }, { tags: ["cheap"] }, { weights: { provider: { model: 0.1 }, shared: { name_partial: 0.5 } } })[0].score, 0.5);
});

test("a model with no tags reads its parent provider's list", () => {
	// The divergent case from simulation A: nothing on the row itself, so `local` comes from the parent and still awards once.
	const fixture = { providers: { strata: { tags: ["local", "sequential"], models: { "qwen3.8-flash-next": {} } } } };
	assert.deepEqual(scored(fixture, { tags: ["local"] }), [{ provider: "strata", model: "qwen3.8-flash-next", score: 0.2 }]);
	// Each list answers for what it holds, and one term still takes one award across both readings.
	const split = { providers: { strata: { tags: ["local"], models: { "qwen3.8-flash-next": { tags: ["cheap"] } } } } };
	assert.deepEqual(scored(split, { tags: ["cheap", "local"] }), [{ provider: "strata", model: "qwen3.8-flash-next", score: 0.4 }]);
});

test("an explicit provider field alone awards the provider weight", () => {
	assert.deepEqual(scored(PLAN_FIXTURE, { provider: "strata", tags: [] }), [
		{ provider: "strata", model: "qwen3.8-flash-next", score: 0.3 },
		{ provider: "github-copilot", model: "claude-sonnet-5.5", score: 0 },
	]);
});

test("an explicit model field alone awards the model weight", () => {
	assert.deepEqual(scored(PLAN_FIXTURE, { model: "qwen3.8-flash-next", tags: [] }), [
		{ provider: "strata", model: "qwen3.8-flash-next", score: 0.3 },
		{ provider: "github-copilot", model: "claude-sonnet-5.5", score: 0 },
	]);
});

test("an explicit model field combines with a tag term on the same row", () => {
	// 0.3 for the model field plus 0.2 for `cheap`, which is a member of this row's own tags.
	assert.deepEqual(scored(PLAN_FIXTURE, { model: "qwen3.8-flash-next", tags: ["cheap"] }), [
		{ provider: "strata", model: "qwen3.8-flash-next", score: 0.5 },
		{ provider: "github-copilot", model: "claude-sonnet-5.5", score: 0.2 },
	]);
});

test("both fields matching the same row total the pair value, not the sum of two single-name awards", () => {
	assert.equal(scored(PLAN_FIXTURE, { provider: "strata", model: "qwen3.8-flash-next", tags: [] })[0].score, 0.4);
});

test("the pair award plus a tag term stacks, so the row reads as the pair value plus that term", () => {
	// 0.4 for the pair, not 0.6, plus 0.2 for `cheap`. The other row still scores on its own membership.
	assert.deepEqual(scored(PLAN_FIXTURE, { provider: "strata", model: "qwen3.8-flash-next", tags: ["cheap"] }), [
		{ provider: "strata", model: "qwen3.8-flash-next", score: 0.6 },
		{ provider: "github-copilot", model: "claude-sonnet-5.5", score: 0.2 },
	]);
});

test("a name-substring term sits alongside a tag-membership term on one row", () => {
	// `sonnet` takes the substring award because it is in neither tag list; `remote` is a member of this row's own tags.
	assert.deepEqual(scored(PLAN_FIXTURE, { tags: ["sonnet", "remote"] }), [
		{ provider: "strata", model: "qwen3.8-flash-next", score: 0 },
		{ provider: "github-copilot", model: "claude-sonnet-5.5", score: 0.3 },
	]);
});

test("fields are matched exactly or as a substring in either direction", () => {
	// The query value is shorter than the name.
	assert.equal(scored(PLAN_FIXTURE, { model: "sonnet", tags: [] })[1].score, 0.3);
	// The query value holds the whole name.
	assert.equal(scored(PLAN_FIXTURE, { provider: "github-copilot-lab", tags: [] })[1].score, 0.3);
});

test("explicit fields add score only; rows under another provider stay candidates", () => {
	// The scoring engine returns every row unfiltered; the providers response builder drops rows outside a named provider group (results.test.ts).
	assert.deepEqual(scored(PLAN_FIXTURE, { provider: "strata", tags: ["remote", "low", "cheap", "dumb"] }), [
		{ provider: "strata", model: "qwen3.8-flash-next", score: 0.5 },
		{ provider: "github-copilot", model: "claude-sonnet-5.5", score: 0.8 },
	]);
});

test("a field and tag signals combine on the same row", () => {
	assert.equal(scored(PLAN_FIXTURE, { provider: "strata", tags: ["cheap"] })[0].score, 0.5);
});

test("totals come from the effective scoring config, not from numbers written here", () => {
	// Only the tag membership weight is overridden; every other award still takes the constant.
	const raised = { weights: { shared: { tags: 0.4 } } };
	assert.equal(scored(PLAN_FIXTURE, { tags: ["cheap", "local"] }, raised)[0].score, 0.8);
	assert.equal(scored(PLAN_FIXTURE, { tags: ["sonnet"] }, raised)[1].score, 0.1);
});

test("a non-string tag entry contributes nothing on either side", () => {
	// Both sides skip an entry that is not a string before it is compared: a config list through comparableTags, a query
	// term before normalisation. Element types still belong to the tool schema; this only records that one side no longer
	// throws on the same value the other side drops, such as an unquoted YAML-style numeric.
	assert.deepEqual(scored({ providers: { strata: { tags: [7, "local"], models: { "qwen3.8-flash-next": {} } } } }, { tags: ["local"] }), [
		{ provider: "strata", model: "qwen3.8-flash-next", score: 0.2 },
	]);
	const numericTag = { tags: [7] } as unknown as ProviderQuerySignals;
	assert.deepEqual(scored(PLAN_FIXTURE, numericTag), [
		{ provider: "strata", model: "qwen3.8-flash-next", score: 0 },
		{ provider: "github-copilot", model: "claude-sonnet-5.5", score: 0 },
	]);
});

test("a total above 1.0 is clamped to 1.0", () => {
	// Six members on the qwen row would be 1.2 before the clamp.
	assert.equal(scored(PLAN_FIXTURE, { tags: ["cheap", "local", "medium", "smart", "high", "sequential"] })[0].score, 1);
});

// The complexities engine. The scored unit is one complexity entry, so each case below walks both entries in the fixture
// table even where a response reports only the winning row.

test("simulation B: two tag memberships on one complexity entry total 0.4", () => {
	// `local` is a member of low-local's tags and a substring of its name at the same time; it takes membership once,
	// so name_partial adds nothing. Role presence selects an entry later and contributes no signal here.
	assert.deepEqual(scoredComplexity(PLAN_COMPLEXITIES, { role: "worker", tags: ["cheap", "local"] }), [
		{ complexity: "low-local", score: 0.4 },
		// remote-low reads `cheap` alone; `local` hits neither its name nor its tags.
		{ complexity: "remote-low", score: 0.2 },
	]);
});

test("simulation D: four tag memberships on one complexity entry total 0.8", () => {
	// `remote` hits nothing on low-local, so that entry reads three members. Both entries are still walked because
	// scoring does not apply the threshold.
	assert.deepEqual(scoredComplexity(PLAN_COMPLEXITIES, { role: "reviewer", tags: ["remote", "low", "cheap", "dumb"] }), [
		{ complexity: "low-local", score: 0.6 },
		{ complexity: "remote-low", score: 0.8 },
	]);
});

test("the explicit complexity field awards exact equality on its own", () => {
	// The field matches one entry exactly and hits nothing on the other, so the second row stays at 0.
	assert.deepEqual(scoredComplexity(PLAN_COMPLEXITIES, { complexity: "low-local", tags: [] }), [
		{ complexity: "low-local", score: 0.4 },
		{ complexity: "remote-low", score: 0 },
	]);
});

test("the explicit complexity field awards a substring hit, in either direction", () => {
	// The query value is shorter than both names, so both entries take the partial award.
	assert.deepEqual(scoredComplexity(PLAN_COMPLEXITIES, { complexity: "low", tags: [] }), [
		{ complexity: "low-local", score: 0.3 },
		{ complexity: "remote-low", score: 0.3 },
	]);
	// The query value holds the whole name.
	assert.equal(scoredComplexity(PLAN_COMPLEXITIES, { complexity: "low-local-entry", tags: [] })[0].score, 0.3);
});

test("a field award stacks with a tag term on the same entry, for exact and partial alike", () => {
	// Field awards are separate signals from the tag terms, so they add rather than compete.
	// 0.4 for the named field plus 0.2 for `cheap`, which is a member of this entry's tags.
	assert.deepEqual(scoredComplexity(PLAN_COMPLEXITIES, { complexity: "low-local", tags: ["cheap"] }), [
		{ complexity: "low-local", score: 0.6 },
		{ complexity: "remote-low", score: 0.2 },
	]);
	// 0.3 for the partial field match plus 0.2 for `remote`.
	assert.deepEqual(scoredComplexity(PLAN_COMPLEXITIES, { complexity: "remot", tags: ["remote"] }), [
		{ complexity: "low-local", score: 0 },
		{ complexity: "remote-low", score: 0.5 },
	]);
});

test("a tag term never earns the partial-name award even when it only hits the name as a substring", () => {
	// `remot` is inside remote-low but in no tag list, so it takes shared.name_partial (0.1), not complexity.partial (0.3).
	assert.deepEqual(scoredComplexity(PLAN_COMPLEXITIES, { role: "reviewer", tags: ["remot"] }), [
		{ complexity: "low-local", score: 0 },
		{ complexity: "remote-low", score: 0.1 },
	]);
});

test("exact equality with a complexity name beats membership in its tag list", () => {
	// A fixture built for precedence: one term is simultaneously a tag entry and the config name.
	const fixture = { complexities: { local: { tags: ["local"] } } };
	assert.deepEqual(scoredComplexity(fixture, { tags: ["local"] }), [{ complexity: "local", score: 0.4 }]);
	// Nothing checks ordering between groups, so the size order above is the built-in default, not a rule the engine may
	// assume. The same term compares its two awards against whatever the config holds.
	const reversed = { weights: { complexity: { exact: 0.1, partial: 0.3 }, shared: { tags: 0.5 } } };
	assert.equal(scoredComplexity(fixture, { tags: ["local"] }, reversed)[0].score, 0.5);
});

test("a name-substring term sits alongside a tag-membership term on one entry", () => {
	// `remot` takes the substring award because it is in no tag list; `remote` is a member of this entry's own tags.
	assert.deepEqual(scoredComplexity(PLAN_COMPLEXITIES, { tags: ["remot", "remote"] }), [
		{ complexity: "low-local", score: 0 },
		{ complexity: "remote-low", score: 0.3 },
	]);
});

test("the role adds no score", () => {
	// The same signals with and without a role give identical rows, including a role that does not exist under an entry.
	const base = { tags: ["cheap", "local"] };
	assert.deepEqual(scoredComplexity(PLAN_COMPLEXITIES, { ...base, role: "worker" }), scoredComplexity(PLAN_COMPLEXITIES, base));
	assert.deepEqual(scoredComplexity(PLAN_COMPLEXITIES, { ...base, role: "scouts" }), scoredComplexity(PLAN_COMPLEXITIES, base));
});
