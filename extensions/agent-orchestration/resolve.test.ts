// Unit tests for fill-order resolution: identity fixed first, then thinking and parallel down their own chains. Every
// case runs on documents built in memory with placeholder paths, so nothing here reads a real ~/.pi or ~/.agents. The
// fixture is the score.test.ts fixture table with the two
// attribute fields added, because those belong to the fill order rather than to scoring, so simulations B and D are
// asserted against the values worked out there. Candidates are passed as the engines return them; threshold, cap, and
// tie reporting belong to `selectPassing`.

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
import { modelPath, resolveComplexityRow, resolveProviderRow, type ResolvedRow } from "./resolve.ts";

const WORKSPACE = "<workspace>/.agents/agent-orchestration.yaml";

/** One parsed document as the loader hands it over, already placed at its root. */
function doc(root: SourceRoot, path: string, values: Record<string, unknown>): ParsedDocument {
	return { source: { root, path, read: true, status: "read", reason: "" }, values };
}

/** A merged config built entirely in memory. */
function merged(values: Record<string, unknown>): MergedConfig {
	return mergeDocuments([doc("workspace", WORKSPACE, values)]);
}

/** The score.test.ts fixture table plus the attribute fields the fill order owns. Simulations B and D depend on these exact numbers. */
const PLAN_FIXTURE = {
	providers: {
		strata: { tags: ["local", "sequential"], models: { "qwen3.8-flash-next": { tags: ["cheap", "local", "medium", "smart", "high", "sequential"], thinking: "medium", parallel: 1 } } },
		"github-copilot": { tags: ["remote", "sequential"], models: { "claude-sonnet-5.5": { tags: ["remote", "low", "cheap", "dumb", "github", "copilot"], thinking: "high", parallel: -1 } } },
	},
	complexities: {
		"low-local": { tags: ["cheap", "low", "local", "dumb", "low-complexity"], agents: { worker: { model: { provider: "strata", id: "qwen3.8-flash-next" }, thinking: "medium", parallel: 5 } } },
		"remote-low": { tags: ["remote", "low", "cheap", "dumb", "github", "copilot"], agents: { reviewer: { model: { provider: "github-copilot", id: "claude-sonnet-5.5" } } } },
	},
};

/** A field no layer defines is reported as null with this note; nothing is invented for it. */
function unresolvedNote(field: string): string {
	return `${field} is null: no layer in the fill order defines it, so Pi's own default applies`;
}

// Simulation B: identity comes from the role entry and every field is defined there too, so nothing is recorded as
// coming from a different layer. The score itself is asserted in score.test.ts; here the engine's rows are passed on
// as candidates, which is what a caller does.
test("simulation B takes thinking and parallel from the role entry", () => {
	const signals: ComplexityQuerySignals = { role: "worker", tags: ["cheap", "local"] };
	const candidates = scoreComplexityRows(merged(PLAN_FIXTURE), signals, effectiveScoring({}));
	assert.equal(candidates.find((row) => row.complexity === "low-local")?.score, 0.4);
	assert.deepEqual(resolveComplexityRow(merged(PLAN_FIXTURE), signals, candidates), {
		provider: "strata",
		model: "qwen3.8-flash-next",
		thinking: "medium",
		parallel: 5,
		source_layer: "complexities.low-local.agents.worker",
		field_layers: {},
		notes: [],
		complexity: "low-local",
	});
});

// Simulation D: the role entry supplies only the reference, so both fields fall through to the model row named by it.
// That is the case where per-field reporting has to name a different layer than identity.
test("simulation D reports the model layer that supplied thinking and parallel", () => {
	const signals: ComplexityQuerySignals = { role: "reviewer", tags: ["remote", "low", "cheap", "dumb"] };
	const candidates = scoreComplexityRows(merged(PLAN_FIXTURE), signals, effectiveScoring({}));
	assert.equal(candidates.find((row) => row.complexity === "remote-low")?.score, 0.8);
	assert.deepEqual(resolveComplexityRow(merged(PLAN_FIXTURE), signals, candidates), {
		provider: "github-copilot",
		model: "claude-sonnet-5.5",
		thinking: "high",
		parallel: -1,
		source_layer: "complexities.remote-low.agents.reviewer",
		field_layers: {
			thinking: "providers.github-copilot.models.claude-sonnet-5.5",
			parallel: "providers.github-copilot.models.claude-sonnet-5.5",
		},
		notes: [],
		complexity: "remote-low",
	});
});

// The query override is layer 1, above every block in the config.
test("the query override wins over every config layer", () => {
	const signals: ComplexityQuerySignals = { role: "worker", tags: ["low"], thinking: "max", parallel: 9 };
	assert.deepEqual(resolveComplexityRow(merged(PLAN_FIXTURE), signals, [{ complexity: "low-local", score: 0.2 }]), {
		provider: "strata",
		model: "qwen3.8-flash-next",
		thinking: "max",
		parallel: 9,
		source_layer: "complexities.low-local.agents.worker",
		field_layers: { thinking: "query", parallel: "query" },
		notes: [],
		complexity: "low-local",
	});
});

// There is no min-of-layers rule: -1 at a higher layer beats a positive number below it, and a layer that does not
// define a field passes down to the next one.
test("-1 defined by a higher layer beats a positive value below it", () => {
	const fixture = {
		defaults: { parallel: 1 },
		providers: { strata: { models: { "m-1": { parallel: 3 } } } },
		complexities: { low: { agents: { worker: { model: { provider: "strata", id: "m-1" } } }, defaults: { parallel: -1 } } },
	};
	assert.deepEqual(resolveComplexityRow(merged(fixture), { role: "worker", tags: [] }, [{ complexity: "low", score: 0.1 }]), {
		provider: "strata",
		model: "m-1",
		thinking: null,
		parallel: -1,
		source_layer: "complexities.low.agents.worker",
		field_layers: { parallel: "complexities.low.defaults" },
		notes: [unresolvedNote("thinking")],
		complexity: "low",
	});
	// The same rule with the model row itself holding -1 against a positive top-level default.
	const lower = { providers: { strata: { models: { alpha: { parallel: -1 } } } }, defaults: { parallel: 5 } };
	assert.equal(resolveProviderRow(merged(lower), { provider: "strata", model: "alpha", tags: [] }, []).parallel, -1);
});

// An unknown role is not an error: the complexity's own defaults act as its role entry, so source_layer names them.
test("an unknown role falls back to the complexity defaults", () => {
	const fixture = {
		providers: { strata: { models: { alpha: {} } } },
		complexities: { low: { agents: { orchestrator: { model: { provider: "strata", id: "alpha" } } }, defaults: { model: { provider: "strata", id: "alpha" }, thinking: "low", parallel: 6 } } },
	};
	assert.deepEqual(resolveComplexityRow(merged(fixture), { role: "scout", tags: [] }, [{ complexity: "low", score: 0.1 }]), {
		provider: "strata",
		model: "alpha",
		thinking: "low",
		parallel: 6,
		source_layer: "complexities.low.defaults",
		field_layers: {},
		notes: [],
		complexity: "low",
	});
});

// Roles are compared after normalisation on both sides, so a plural query reaches the singular key.
test("a plural role matches the singular key through normalizeRole", () => {
	const fixture = {
		providers: { strata: { models: { alpha: {} } } },
		complexities: { low: { agents: { reviewer: { model: { provider: "strata", id: "alpha" }, parallel: 4 } }, defaults: { parallel: 6 } } },
	};
	assert.deepEqual(resolveComplexityRow(merged(fixture), { role: "reviewers", tags: [] }, [{ complexity: "low", score: 0.1 }]), {
		provider: "strata",
		model: "alpha",
		thinking: null,
		parallel: 4,
		source_layer: "complexities.low.agents.reviewer",
		field_layers: {},
		notes: [unresolvedNote("thinking")],
		complexity: "low",
	});
});

// A field no layer defines stays null with its own note. Both notes appear because neither block defines anything.
test("fields nothing defines stay null and each gets an unresolved note", () => {
	const fixture = { providers: { strata: { models: { alpha: {} } } }, complexities: { low: { agents: { worker: { model: { provider: "strata", id: "alpha" } } } } } };
	assert.deepEqual(resolveComplexityRow(merged(fixture), { role: "worker", tags: [] }, [{ complexity: "low", score: 0.1 }]), {
		provider: "strata",
		model: "alpha",
		thinking: null,
		parallel: null,
		source_layer: "complexities.low.agents.worker",
		field_layers: {},
		notes: [unresolvedNote("thinking"), unresolvedNote("parallel")],
		complexity: "low",
	});
});

// Simulation A stands as the check that the two tools do not borrow from each other's layers: resolving the same model
// row reads only the providers chain, even though a complexity entry here defines a different parallel value. Scores
// are asserted in score.test.ts, so candidates are passed through without re-checking them.
test("the providers tool walks only its own layers", () => {
	const signals: ProviderQuerySignals = { provider: "strata", model: "qwen3.8-flash-next", tags: ["cheap", "local"] };
	const candidates = scoreProviderRows(merged(PLAN_FIXTURE), signals, effectiveScoring({}));
	const row = resolveProviderRow(merged(PLAN_FIXTURE), signals, candidates);
	assert.deepEqual(row, {
		provider: "strata",
		model: "qwen3.8-flash-next",
		thinking: "medium",
		parallel: 1,
		source_layer: "providers.strata.models.qwen3.8-flash-next",
		field_layers: {},
		notes: [],
	});
	assert.equal(row.complexity, undefined);
});

// Identity rules for the providers tool: a provider alone takes the best-scoring candidate it is given. Keeping other
// providers' rows out is the response builder's job (results.test.ts), so the resolver is passed only the named group.
test("a provider alone resolves to the best-scoring candidate it is given", () => {
	const fixture = {
		providers: {
			strata: { models: { alpha: { thinking: "low", parallel: 2 }, beta: { thinking: "high", parallel: -1 } } },
			"github-copilot": { models: { gamma: { thinking: "minimal", parallel: 4 } } },
		},
	};
	const candidates: ScoredModelRow[] = [
		{ provider: "strata", model: "alpha", score: 0.2 },
		{ provider: "strata", model: "beta", score: 0.5 },
	];
	assert.deepEqual(resolveProviderRow(merged(fixture), { provider: "strata", tags: [] }, candidates), {
		provider: "strata",
		model: "beta",
		thinking: "high",
		parallel: -1,
		source_layer: "providers.strata.models.beta",
		field_layers: {},
		notes: [],
	});
});

// With nothing scored under that provider its own defaults supply the identity, while the fields still fill from the
// higher layer that defines them — which is why both are recorded as coming from elsewhere.
test("a provider with no rows falls back to its own defaults.model", () => {
	const fixture = { providers: { strata: { defaults: { model: { provider: "strata", id: "alpha" }, thinking: "low" }, models: { alpha: { thinking: "medium", parallel: 6 } } } } };
	assert.deepEqual(resolveProviderRow(merged(fixture), { provider: "strata", tags: [] }, []), {
		provider: "strata",
		model: "alpha",
		thinking: "medium",
		parallel: 6,
		source_layer: "providers.strata.defaults",
		field_layers: { thinking: "providers.strata.models.alpha", parallel: "providers.strata.models.alpha" },
		notes: [],
	});
});

// A model id alone takes the provider where that id appears.
test("a model id alone resolves through the provider it appears under", () => {
	assert.deepEqual(resolveProviderRow(merged(PLAN_FIXTURE), { model: "claude-sonnet-5.5", tags: [] }, []), {
		provider: "github-copilot",
		model: "claude-sonnet-5.5",
		thinking: "high",
		parallel: -1,
		source_layer: "providers.github-copilot.models.claude-sonnet-5.5",
		field_layers: {},
		notes: [],
	});
});

// Nothing named and no default supplies an identity: names stay null with a not-found note, and each field keeps its own unresolved note.
test("nothing named and no default leaves identity null with a not-found note", () => {
	assert.deepEqual(resolveProviderRow(merged({}), { tags: [] }, []), {
		provider: null,
		model: null,
		thinking: null,
		parallel: null,
		source_layer: "",
		field_layers: {},
		notes: ["identity not found: no name was given and no default supplies a provider and model", unresolvedNote("thinking"), unresolvedNote("parallel")],
	});
});

// The top-level default chain can supply identity on its own; fields taken from that same layer are not recorded as coming from elsewhere.
test("the top-level default chain supplies identity when no name is given", () => {
	const fixture = { providers: { strata: { models: { alpha: {} } } }, defaults: { model: { provider: "strata", id: "alpha" }, thinking: "minimal", parallel: 3 } };
	assert.deepEqual(resolveProviderRow(merged(fixture), { tags: [] }, []), {
		provider: "strata",
		model: "alpha",
		thinking: "minimal",
		parallel: 3,
		source_layer: "defaults",
		field_layers: {},
		notes: [],
	});
});

// For a query with nothing to score, defaults.complexity selects the entry. When it is unset nothing is picked.
test("defaults.complexity selects the entry for a no-signal query", () => {
	const fixture = {
		providers: { strata: { models: { alpha: {} } } },
		defaults: { complexity: "low" },
		complexities: { low: { agents: { worker: { model: { provider: "strata", id: "alpha" }, thinking: "low", parallel: 2 } } } },
	};
	assert.deepEqual(resolveComplexityRow(merged(fixture), { role: "worker", tags: [] }, []), {
		provider: "strata",
		model: "alpha",
		thinking: "low",
		parallel: 2,
		source_layer: "complexities.low.agents.worker",
		field_layers: {},
		notes: [],
		complexity: "low",
	});
	assert.deepEqual(resolveComplexityRow(merged({ complexities: { low: {} } }), { role: "worker", tags: [] }, []), {
		provider: null,
		model: null,
		thinking: null,
		parallel: null,
		source_layer: "",
		field_layers: {},
		notes: ["complexity is null: no signal matched an entry and defaults.complexity is unset, so nothing selects one", unresolvedNote("thinking"), unresolvedNote("parallel")],
		complexity: null,
	});
});

test("modelPath names a model entry the way a config file nests it", () => {
	assert.equal(modelPath("anthropic", "claude-x"), "providers.anthropic.models.claude-x");
});
