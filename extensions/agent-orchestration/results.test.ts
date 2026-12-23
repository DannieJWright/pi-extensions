// Unit tests for the response shape both query tools return: positional ids in request order, threshold filtering,
// the cap and its truncated flag, ties, best_score when nothing passes, and notes on the query echo entry instead of
// on a row. Every case runs on documents built in memory with placeholder paths, so nothing here reads a real ~/.pi or
// ~/.agents. Label content belongs to these checks because presence and type belong to the tool schema.
// The shapes follow the "Tool contracts" section of extensions/agent-orchestration/README.md; award arithmetic itself is asserted in score.test.ts, so candidates are used exactly as the engines return
// them. Fixtures put attribute values on the layer that supplies identity so field_layers stays empty unless a test is
// about a field coming from elsewhere.
// For a tag-only providers query these checks follow the reading `resolveProviderRow` implements and asserts in resolve.test.ts: with
// nothing named the top-level default chain supplies identity, so every fixture below includes top-level defaults and the
// assertion states what that chain produces. The README's Tool contracts example words the same case as the model row path;
// that wording difference is reported as a limitation, not decided here.

import assert from "node:assert/strict";
import { test } from "node:test";
import { type ParsedDocument, type SourceRoot } from "./load.ts";
import { mergeDocuments, type MergedConfig } from "./merge.ts";
import { effectiveScoring } from "./validate.ts";
import { buildComplexityResponse, buildProviderResponse, checkQueryLabels, type ComplexityQueryInput, type ProviderQueryInput } from "./results.ts";

const WORKSPACE = "<workspace>/.agents/agent-orchestration.yaml";

/** One parsed document as the loader hands it over, already placed at its root. */
function doc(root: SourceRoot, path: string, values: Record<string, unknown>): ParsedDocument {
	return { source: { root, path, read: true, status: "read", reason: "" }, values };
}

/** A merged config built entirely in memory. */
function merged(values: Record<string, unknown>): MergedConfig {
	return mergeDocuments([doc("workspace", WORKSPACE, values)]);
}

/** The three status notes this section writes, mirrored so an assertion shows the wording it expects. */
function nothingPassedNote(id: string, threshold: number, bestScore: number, closestPath: string): string {
	return `${id}: nothing passed, ${closestPath} scored ${bestScore}, which is below the inclusive threshold ${threshold}`;
}

function tieNote(id: string, count: number, score: number): string {
	return `${id}: ${count} rows share the top score ${score}, so the choice stays open for the user to resolve`;
}

function defaultChainNote(id: string, threshold: number, sourceLayer: string): string {
	return `${id}: the query has no signal, so the default chain supplies this result at the threshold score ${threshold} through ${sourceLayer}`;
}

/** A field no layer defines is reported as null with this note; nothing is invented for it. */
function unresolvedNote(field: string): string {
	return `${field} is null: no layer in the fill order defines it, so Pi's own default applies`;
}

// Two queries in one call keep their positional ids in request order and their labels unchanged, and each row is keyed by
// the query it came from. The first query names nothing, so its identity comes from the top-level default chain.
test("queries are echoed in request order with positional ids and labels unchanged", () => {
	const fixture = {
		providers: {
			strata: { models: { alpha: { tags: ["cheap", "local"] } } },
			"github-copilot": { models: { beta: { tags: ["remote", "low"], thinking: "high", parallel: -1 } } },
		},
		defaults: { model: { provider: "strata", id: "alpha" }, thinking: "medium", parallel: 1 },
	};
	const queries: ProviderQueryInput[] = [
		{ label: "worker", tags: ["cheap", "local"] },
		{ label: "reviewer-security", provider: "github-copilot", tags: ["remote", "low"] },
	];

	assert.deepEqual(buildProviderResponse(merged(fixture), queries, effectiveScoring({})), {
		queries: [
			{ id: "q1", label: "worker", tags: ["cheap", "local"], best_score: 0.4, tie: false, notes: [], provider: null, model: null },
			{ id: "q2", label: "reviewer-security", tags: ["remote", "low"], best_score: 0.7, tie: false, notes: [outsideGroupNote("q2")], provider: "github-copilot", model: null },
		],
		effective_config: { threshold: 0.3, result_cap: 3 },
		results: [
			{ queryId: "q1", label: "worker", provider: "strata", model: "alpha", thinking: "medium", parallel: 1, score: 0.4, truncated: false, source_layer: "defaults", field_layers: {} },
			{ queryId: "q2", label: "reviewer-security", provider: "github-copilot", model: "beta", thinking: "high", parallel: -1, score: 0.7, truncated: false, source_layer: "providers.github-copilot.models.beta", field_layers: {} },
		],
	});
});

// The comparison is inclusive, so a row at exactly the threshold passes while one below it does not. Here the passing row
// earns its last tenth from a name match, which is what puts it on the line. Nothing is named, so identity still comes
// from the top-level defaults in the fixture rather than from the scored candidate.
test("a row at exactly the threshold passes and one below it does not", () => {
	const fixture = {
		providers: { strata: { models: { alphagamma: { tags: ["cheap"] }, betadelta: { tags: ["cheap"] } } } },
		defaults: { model: { provider: "strata", id: "alphagamma" }, thinking: "medium", parallel: 1 },
	};

	assert.deepEqual(buildProviderResponse(merged(fixture), [{ label: "worker", tags: ["cheap", "gamma"] }], effectiveScoring({})), {
		queries: [{ id: "q1", label: "worker", tags: ["cheap", "gamma"], best_score: 0.3, tie: false, notes: [], provider: null, model: null }],
		effective_config: { threshold: 0.3, result_cap: 3 },
		results: [
			{ queryId: "q1", label: "worker", provider: "strata", model: "alphagamma", thinking: "medium", parallel: 1, score: 0.3, truncated: false, source_layer: "defaults", field_layers: {} },
		],
	});
});

// Rows come back ordered by score, highest first, and the cap cuts off everything past it — which is why every row in a
// capped call carries truncated true even though earlier rows were not cut off themselves.
const CAP_FIXTURE = { providers: { strata: { models: { alpha: { tags: ["cheap", "local"], thinking: "low", parallel: 2 }, beta: { tags: ["cheap"], thinking: "high", parallel: 3 }, gamma: { thinking: "minimal", parallel: 1 } } } } };
const CAP_QUERY: ProviderQueryInput = { label: "worker", provider: "strata", tags: ["cheap", "local"] };

test("the cap keeps only the top rows and reports that it cut candidates off", () => {
	assert.deepEqual(buildProviderResponse(merged(CAP_FIXTURE), [CAP_QUERY], effectiveScoring({ result_cap: 2 })), {
		queries: [{ id: "q1", label: "worker", tags: ["cheap", "local"], best_score: 0.7, tie: false, notes: [], provider: "strata", model: null }],
		effective_config: { threshold: 0.3, result_cap: 2 },
		results: [
			{ queryId: "q1", label: "worker", provider: "strata", model: "alpha", thinking: "low", parallel: 2, score: 0.7, truncated: true, source_layer: "providers.strata.models.alpha", field_layers: {} },
			{ queryId: "q1", label: "worker", provider: "strata", model: "beta", thinking: "high", parallel: 3, score: 0.5, truncated: true, source_layer: "providers.strata.models.beta", field_layers: {} },
		],
	});
});

// Nothing was cut off here, so truncated stays false on every row even though three candidates passed.
test("truncated is false when the cap did not cut anything off", () => {
	const response = buildProviderResponse(merged(CAP_FIXTURE), [CAP_QUERY], effectiveScoring({}));
	assert.equal(response.results.length, 3);
	for (const row of response.results) assert.equal(row.truncated, false);
	assert.deepEqual(response.queries[0].notes, []);
});

// A tie belongs to the whole passing set, so it is reported before the cap is applied and every tied row carries tie as
// well as the entry. Equal scores keep config order because that is how the engines return them.
const TIE_FIXTURE = { providers: { strata: { models: { alpha: { tags: ["cheap", "local"], thinking: "low", parallel: 2 }, beta: { tags: ["cheap", "local"], thinking: "high", parallel: -1 } } } } };
const TIE_QUERY: ProviderQueryInput = { label: "worker", provider: "strata", tags: ["cheap", "local"] };

test("two rows sharing the top score are reported as a tie instead of picked", () => {
	assert.deepEqual(buildProviderResponse(merged(TIE_FIXTURE), [TIE_QUERY], effectiveScoring({})), {
		queries: [{ id: "q1", label: "worker", tags: ["cheap", "local"], best_score: 0.7, tie: true, notes: [tieNote("q1", 2, 0.7)], provider: "strata", model: null }],
		effective_config: { threshold: 0.3, result_cap: 3 },
		results: [
			{ queryId: "q1", label: "worker", provider: "strata", model: "alpha", thinking: "low", parallel: 2, score: 0.7, truncated: false, source_layer: "providers.strata.models.alpha", field_layers: {}, tie: true },
			{ queryId: "q1", label: "worker", provider: "strata", model: "beta", thinking: "high", parallel: -1, score: 0.7, truncated: false, source_layer: "providers.strata.models.beta", field_layers: {}, tie: true },
		],
	});
});

// The cap can show only part of a tie; the tie is still reported on the entry, and the single row it does show keeps tie.
test("a tie is still reported when the cap shows only one of the tied rows", () => {
	const response = buildProviderResponse(merged(TIE_FIXTURE), [TIE_QUERY], effectiveScoring({ result_cap: 1 }));
	assert.equal(response.queries[0].tie, true);
	assert.deepEqual(response.queries[0].notes, [tieNote("q1", 2, 0.7)]);
	assert.equal(response.results.length, 1);
	assert.equal(response.results[0].truncated, true);
	assert.equal(response.results[0].tie, true);
});

// A named provider filters the providers tool: rows under another provider are dropped before best_score, ties and the cap
// are computed, so the row keeps the pair of the entry it scored on and nothing from outside the matched group answers.
// The github-copilot row would score 0.4 on tags alone; it is left out and the query says so.
test("a row under another provider is dropped when a provider is named", () => {
	const fixture = {
		providers: {
			strata: { models: { alpha: { tags: ["cheap", "local"], thinking: "low", parallel: 2 } } },
			"github-copilot": { models: { beta: { tags: ["cheap", "local"], thinking: "high", parallel: -1 } } },
		},
	};

	assert.deepEqual(buildProviderResponse(merged(fixture), [{ label: "worker", provider: "strata", model: "alpha", tags: ["cheap", "local"] }], effectiveScoring({})), {
		queries: [{ id: "q1", label: "worker", provider: "strata", model: "alpha", tags: ["cheap", "local"], best_score: 0.8, tie: false, notes: [outsideGroupNote("q1")] }],
		effective_config: { threshold: 0.3, result_cap: 3 },
		results: [{ queryId: "q1", label: "worker", provider: "strata", model: "alpha", thinking: "low", parallel: 2, score: 0.8, truncated: false, source_layer: "providers.strata.models.alpha", field_layers: {} }],
	});
});

/** The note written when rows outside the matched provider group were left out of a providers query. */
function outsideGroupNote(id: string): string {
	return `${id}: rows outside the matched provider group were left out`;
}

// Case 1 of the review: the answer used to come from a row that belongs to another provider.
const CASE_CONFIG = {
	providers: {
		strata: { models: { "s-one": { tags: ["fast"] } }, defaults: { model: "s-default" } },
		"strata-remote": { models: { "r-one": { tags: ["cheap"] } } },
		"github-copilot": { models: { "c-fast": { tags: ["cheap", "local"] } } },
	},
};

test("a cross-provider row never answers a query that names a provider", () => {
	const response = buildProviderResponse(merged(CASE_CONFIG), [{ label: "w", provider: "strata", tags: ["cheap", "local"] }], effectiveScoring({}));
	for (const row of response.results) assert.notEqual(row.provider, "github-copilot");
	for (const row of response.results) assert.notEqual(row.source_layer, "providers.strata.defaults");
});

// Case 3: strata and strata-remote both match by contains, the best row in the group wins and keeps its own pair.
test("every provider the name matches by contains forms one group and the best row keeps its own pair", () => {
	const response = buildProviderResponse(merged(CASE_CONFIG), [{ label: "w", provider: "strata", tags: ["cheap"] }], effectiveScoring({}));
	assert.equal(response.queries[0].best_score, 0.5);
	assert.deepEqual(response.results.map((row) => [row.provider, row.model, row.score, row.source_layer]), [
		["strata-remote", "r-one", 0.5, "providers.strata-remote.models.r-one"],
		["strata", "s-one", 0.3, "providers.strata.models.s-one"],
	]);
	assert.ok(response.queries[0].notes.includes(outsideGroupNote("q1")));
});

test("contains matching applies to a short provider key as written", () => {
	const fixture = { providers: { a: { models: { m1: { tags: ["cheap"] } } }, "github-copilot": { models: { m2: { tags: ["cheap"] } } }, zeta: { models: { m3: { tags: ["cheap"] } } } } };
	const response = buildProviderResponse(merged(fixture), [{ label: "w", provider: "a", tags: ["cheap"] }], effectiveScoring({}));
	// `a` is contained in zeta as well as equal to a, so both join the group; github-copilot does not contain it.
	assert.deepEqual(response.results.map((row) => row.provider).sort(), ["a", "zeta"]);
});

test("a tie inside the group is reported as a tie", () => {
	const fixture = { providers: { strata: { models: { x: { tags: ["cheap"] } } }, "strata-remote": { models: { y: { tags: ["cheap"] } } }, other: { models: { z: { tags: ["cheap"] } } } } };
	const response = buildProviderResponse(merged(fixture), [{ label: "w", provider: "strata", tags: ["cheap"] }], effectiveScoring({}));
	assert.equal(response.queries[0].tie, true);
	assert.deepEqual(response.results.map((row) => [row.provider, row.tie]), [["strata", true], ["strata-remote", true]]);
});

// The threshold is absolute: nothing in the group passing gives the nothing-passed state, never a row answered through defaults.
test("when nothing in the group passes, no row is returned even though the group has defaults", () => {
	const fixture = {
		providers: {
			strata: { models: { x: { tags: ["slow"] } }, defaults: { model: "d-strata", thinking: "low", parallel: 1 } },
			"strata-remote": { models: { y: { tags: ["fast"] } }, defaults: { model: "d-remote", thinking: "high", parallel: 2 } },
			other: { models: { z: { tags: ["cheap", "local"] } } },
		},
	};
	const response = buildProviderResponse(merged(fixture), [{ label: "w", provider: "strata", tags: ["fast"] }], effectiveScoring({ threshold: 0.9 }));
	assert.deepEqual(response.results, []);
	assert.equal(response.queries[0].best_score, 0.5);
	assert.ok(response.queries[0].notes.includes(nothingPassedNote("q1", 0.9, 0.5, "providers.strata-remote.models.y")));
});

// Case 2: no defaults block used to throw a TypeError.
test("a named provider with no defaults block and nothing passing gives the nothing-passed state without throwing", () => {
	const fixture = { providers: { strata: { models: { "s-one": { tags: ["fast"] } } }, "github-copilot": { models: { "c-fast": { tags: ["cheap", "local"] } } } } };
	const response = buildProviderResponse(merged(fixture), [{ label: "w", provider: "strata", tags: ["cheap", "local"] }], effectiveScoring({ threshold: 0.9 }));
	assert.deepEqual(response.results, []);
	assert.ok(response.queries[0].notes.some((note) => note.includes("nothing passed")));
});

test("a defaults.model that points outside the group is never returned when nothing passes", () => {
	const fixture = { providers: { strata: { models: { x: { tags: ["slow"] } }, defaults: { model: { provider: "github-copilot", id: "c-fast" } } }, "github-copilot": { models: { "c-fast": { tags: ["cheap"] } } } } };
	const response = buildProviderResponse(merged(fixture), [{ label: "w", provider: "strata", tags: ["cheap"] }], effectiveScoring({ threshold: 0.9 }));
	assert.deepEqual(response.results, []);
	assert.ok(response.queries[0].notes.some((note) => note.includes("nothing passed")));
});

test("no returned row ever scores below the threshold", () => {
	const fixture = {
		providers: {
			strata: { models: { x: { tags: ["slow"] }, w: { tags: ["fast"] } }, defaults: { model: "x" } },
			"strata-remote": { models: { y: { tags: ["fast", "local"] } }, defaults: { model: "y" } },
			other: { models: { z: { tags: ["cheap"] } } },
		},
		defaults: { model: { provider: "other", id: "z" } },
	};
	for (const threshold of [0.1, 0.3, 0.5, 0.7, 0.9]) {
		for (const query of [{ label: "g", provider: "strata", tags: ["fast"] }, { label: "n", provider: "strata", tags: ["cheap"] }, { label: "a", tags: ["fast", "local"] }, { label: "m", model: "y", tags: ["fast"] }]) {
			const response = buildProviderResponse(merged(fixture), [query], effectiveScoring({ threshold }));
			for (const row of response.results) assert.ok(row.score >= threshold, `${query.label} at ${threshold} returned ${row.score}`);
		}
	}
});

test("a provider with defaults but no models is not a group member", () => {
	const fixture = { providers: { strata: { defaults: { model: "s-default" } }, "github-copilot": { models: { c: { tags: ["cheap", "local"] } } } } };
	const response = buildProviderResponse(merged(fixture), [{ label: "w", provider: "strata", tags: ["cheap", "local"] }], effectiveScoring({}));
	// The group is empty, so the github-copilot row that would pass on tags is left out and strata's defaults never answer.
	assert.deepEqual(response.results, []);
});

test("a tag term equal to a provider name earns points and never filters", () => {
	// A tag-only query takes its identity from the top-level default chain, so the rows are told apart by score here.
	const fixture = { providers: { strata: { models: { x: { tags: ["cheap", "local"] } } }, "github-copilot": { models: { c: { tags: ["cheap", "local"] } } } }, defaults: { model: { provider: "strata", id: "x" } } };
	const response = buildProviderResponse(merged(fixture), [{ label: "w", tags: ["strata", "cheap", "local"] }], effectiveScoring({}));
	assert.deepEqual(response.results.map((row) => row.score), [0.7, 0.4]);
	assert.deepEqual(response.queries[0].notes.filter((note) => note.includes("left out")), []);
});

// The same contract for a complexities query: the named complexity earns its award on one entry while another entry passes
// on tags, and each row names the entry it scored on plus the layer that supplied its values.
test("a named complexity does not make every row name that entry", () => {
	const fixture = {
		complexities: {
			low: { tags: ["cheap"], agents: { worker: { model: { provider: "strata", id: "alpha" }, thinking: "low", parallel: 2 } } },
			remote: { tags: ["cheap", "local"], agents: { worker: { model: { provider: "github-copilot", id: "beta" }, thinking: "max", parallel: 7 } } },
		},
	};

	assert.deepEqual(buildComplexityResponse(merged(fixture), [{ label: "worker", role: "worker", complexity: "low", tags: ["cheap", "local"] }], effectiveScoring({})), {
		queries: [{ id: "q1", label: "worker", role: "worker", tags: ["cheap", "local"], best_score: 0.6, tie: false, notes: [] }],
		effective_config: { threshold: 0.3, result_cap: 3 },
		results: [
			{ queryId: "q1", label: "worker", role: "worker", complexity: "low", provider: "strata", model: "alpha", thinking: "low", parallel: 2, score: 0.6, truncated: false, source_layer: "complexities.low.agents.worker", field_layers: {} },
			{ queryId: "q1", label: "worker", role: "worker", complexity: "remote", provider: "github-copilot", model: "beta", thinking: "max", parallel: 7, score: 0.4, truncated: false, source_layer: "complexities.remote.agents.worker", field_layers: {} },
		],
	});
});

// A single top-scoring row is not a tie, so tie stays false and no tie note is written.
test("one row at the top is not reported as a tie", () => {
	const fixture = { providers: { strata: { models: { alpha: { tags: ["cheap", "local"] } } } }, defaults: { model: { provider: "strata", id: "alpha" }, thinking: "low", parallel: 2 } };
	const response = buildProviderResponse(merged(fixture), [{ label: "worker", tags: ["cheap", "local"] }], effectiveScoring({}));
	assert.equal(response.queries[0].tie, false);
	assert.deepEqual(response.queries[0].notes, []);
});

// When nothing passes, results is empty for that query but best_score still reports what was observed, and the note names
// the closest candidate by its config path even though it did not pass.
test("nothing passing leaves results empty and reports the best score seen", () => {
	const providersFixture = { providers: { strata: { models: { alpha: { tags: ["cheap"] } } } } };
	assert.deepEqual(buildProviderResponse(merged(providersFixture), [{ label: "worker", tags: ["cheap"] }], effectiveScoring({})), {
		queries: [{ id: "q1", label: "worker", tags: ["cheap"], best_score: 0.2, tie: false, notes: [nothingPassedNote("q1", 0.3, 0.2, "providers.strata.models.alpha")], provider: null, model: null }],
		effective_config: { threshold: 0.3, result_cap: 3 },
		results: [],
	});

	const complexitiesFixture = { complexities: { "low-local": { tags: ["cheap"] } } };
	assert.deepEqual(buildComplexityResponse(merged(complexitiesFixture), [{ label: "worker", role: "worker", tags: ["cheap"] }], effectiveScoring({})), {
		queries: [{ id: "q1", label: "worker", role: "worker", tags: ["cheap"], best_score: 0.2, tie: false, notes: [nothingPassedNote("q1", 0.3, 0.2, "complexities.low-local")] }],
		effective_config: { threshold: 0.3, result_cap: 3 },
		results: [],
	});
});

// A query with no signal is requesting the default, so it answers through the default chain and reports the effective
// threshold as its score, which never reads as below it. Here the threshold is overridden to 0.9. The note says which layer
// supplied the answer.
test("a providers query with no signal returns the default-chain result at the effective threshold", () => {
	const fixture = {
		providers: { strata: { models: { alpha: { tags: ["cheap"] } } } },
		defaults: { model: { provider: "strata", id: "alpha" }, thinking: "medium", parallel: 1 },
	};

	assert.deepEqual(buildProviderResponse(merged(fixture), [{ label: "worker", tags: [] }], effectiveScoring({ threshold: 0.9 })), {
		queries: [{ id: "q1", label: "worker", tags: [], best_score: 0.9, tie: false, notes: [defaultChainNote("q1", 0.9, "defaults")], provider: null, model: null }],
		effective_config: { threshold: 0.9, result_cap: 3 },
		results: [
			{ queryId: "q1", label: "worker", provider: "strata", model: "alpha", thinking: "medium", parallel: 1, score: 0.9, truncated: false, source_layer: "defaults", field_layers: {} },
		],
	});
});

// With the built-in threshold the no-signal row reports 0.3.
test("a no-signal query reports the built-in threshold 0.3 as its score", () => {
	const fixture = { providers: { strata: { models: { alpha: { tags: ["cheap"] } } } }, defaults: { model: { provider: "strata", id: "alpha" } } };
	const response = buildProviderResponse(merged(fixture), [{ label: "worker", tags: [] }], effectiveScoring({}));
	assert.equal(response.results[0].score, 0.3);
	assert.equal(response.queries[0].best_score, 0.3);
});

// The same exemption for a complexities query, answered by defaults.complexity. Its echo carries role where a providers
// echo carries provider and model; the matched entry name belongs to the row.
test("a complexities query with no signal returns the default-chain result at the effective threshold", () => {
	const fixture = {
		providers: { strata: { models: { alpha: { tags: ["cheap"], thinking: "low", parallel: 2 } } } },
		defaults: { complexity: "low" },
		complexities: { low: { agents: { worker: { model: { provider: "strata", id: "alpha" }, thinking: "medium", parallel: 5 } } } },
	};

	assert.deepEqual(buildComplexityResponse(merged(fixture), [{ label: "worker", role: "worker", tags: [] }], effectiveScoring({ threshold: 0.9 })), {
		queries: [{ id: "q1", label: "worker", tags: [], best_score: 0.9, tie: false, notes: [defaultChainNote("q1", 0.9, "complexities.low.agents.worker")], role: "worker" }],
		effective_config: { threshold: 0.9, result_cap: 3 },
		results: [
			{ queryId: "q1", label: "worker", role: "worker", complexity: "low", provider: "strata", model: "alpha", thinking: "medium", parallel: 5, score: 0.9, truncated: false, source_layer: "complexities.low.agents.worker", field_layers: {} },
		],
	});
});

// Per-query status lives on the entry, so a row never carries notes: the status note comes first, then each emitted row's
// own unresolved-value notes in the order those rows were reported.
test("notes land on the query echo entry, not on a row", () => {
	const fixture = { providers: { strata: { models: { alpha: { tags: ["cheap", "local"] }, beta: { tags: ["cheap", "local"] } } } } };
	assert.deepEqual(buildProviderResponse(merged(fixture), [{ label: "worker", provider: "strata", tags: ["cheap", "local"] }], effectiveScoring({})), {
		queries: [{ id: "q1", label: "worker", provider: "strata", tags: ["cheap", "local"], best_score: 0.7, tie: true, notes: [
			tieNote("q1", 2, 0.7),
			unresolvedNote("thinking"),
			unresolvedNote("parallel"),
			unresolvedNote("thinking"),
			unresolvedNote("parallel"),
		], model: null }],
		effective_config: { threshold: 0.3, result_cap: 3 },
		results: [
			{ queryId: "q1", label: "worker", provider: "strata", model: "alpha", thinking: null, parallel: null, score: 0.7, truncated: false, source_layer: "providers.strata.models.alpha", field_layers: {}, tie: true },
			{ queryId: "q1", label: "worker", provider: "strata", model: "beta", thinking: null, parallel: null, score: 0.7, truncated: false, source_layer: "providers.strata.models.beta", field_layers: {}, tie: true },
		],
	});
});

// Label content is checked here because presence and type belong to the tool schema: an absent value, one that is blank
// after trimming, and a repeat all refuse the whole call with a line naming the query index. A valid label is echoed
// exactly as written, spaces included, and labels are compared as written rather than normalised.
test("label content is refused per query index", () => {
	assert.deepEqual(checkQueryLabels(["worker", "", "   ", "worker", 5]), [
		'queries[1].label must be a non-empty string after trimming',
		'queries[2].label must be a non-empty string after trimming',
		'queries[3].label duplicates queries[0] ("worker")',
		'queries[4].label must be a non-empty string after trimming',
	]);
	assert.deepEqual(checkQueryLabels(["Worker", "worker"]), []);
});

test("a label accepted by the check is echoed unchanged including surrounding spaces", () => {
	const fixture = { providers: { strata: { models: { alpha: { tags: ["cheap"] } } } } };
	const response = buildProviderResponse(merged(fixture), [{ label: " worker ", tags: ["cheap"] }], effectiveScoring({}));

	assert.equal(response.queries[0].label, " worker ");
	assert.equal(response.results.length, 0);
});
