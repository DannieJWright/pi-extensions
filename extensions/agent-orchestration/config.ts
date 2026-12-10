// Built-in scoring defaults and the thinking vocabulary for agent-orchestration.
// This module is the single fallback source for the weights: a consumer config's `scoring` block deep-merges
// over it, and any key it leaves out takes the value here. The skill's resources files state the same numbers,
// and a test asserts they are equal. Nothing here reads cwd, home, or env; those are supplied at the edge.

/** Built-in scoring defaults. Total per candidate is clamped at 1.0; threshold comparison is inclusive (>=). */
export const QUERY_SCORES = {
	threshold: 0.3,
	result_cap: 3,
	provider: {
		provider: 0.3, // query names a provider, exactly or partially, no model given
		model: 0.3, // query names a model, exactly or partially, no provider given
		provider_model: 0.4, // query names both provider and model together
	},
	complexity: {
		partial: 0.3, // query term partially matches a complexity name
		exact: 0.4, // query term equals a complexity name
	},
	shared: {
		tags: 0.2, // per query term matching a config item's tags
		name_partial: 0.1, // per query term where item_name.contains(term) || term.contains(item_name)
	},
};

/** Thinking levels accepted by the config, following Pi's documented set. Validation rejects anything outside it. */
export const THINKING_VOCABULARY = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type ThinkingLevelName = (typeof THINKING_VOCABULARY)[number];
