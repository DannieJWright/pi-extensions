# Query rules

The single source for scoring. Read this before calling `orchestrate_providers` or `orchestrate_complexities`, and report results from here rather than restating these rules somewhere else. `SKILL.md` points to this file instead of repeating it.

## Terms

A term is one whitespace-delimited token, lowercased, with surrounding punctuation stripped. It is a single word, never a phrase: a multi-word value in `tags` cannot match a configured tag, so it earns nothing. Take terms from the tag inventory `orchestrate_check` reports for the config instead of inventing words. The orchestrator turns prose into terms before calling the tools; the tools receive terms, not sentences. Terms go into each query's `tags` field. The `label` field is an identifier only: it is echoed back unchanged and never scored, so signals must be passed as terms in `tags`. Prose left in the label produces no signal, and the default chain answers. Matching against names and tag lists is case-insensitive. A term shorter than three characters is skipped, so a single letter cannot satisfy a substring test against every name. There is no fuzzy spelling correction: the matching stages decide only whether a term hits a source, never which award it takes beyond the rule below.

## Weights

These are the values the tools read. They live in one object in the extension, which stays the fallback for any key a consumer config leaves out: a top-level `scoring` block deep-merges over them, so a missing key takes the value written here. Do not copy these numbers into another file.

```yaml
threshold: 0.3
result_cap: 3
provider:
  provider: 0.3        # query names a provider, exactly or partially, no model given
  model: 0.3           # query names a model, exactly or partially, no provider given
  provider_model: 0.4  # query names both provider and model together
complexity:
  partial: 0.3         # query term partially matches a complexity name
  exact: 0.4           # query term equals a complexity name
shared:
  tags: 0.2            # per query term matching a config item's tags
  name_partial: 0.1    # per query term where item_name contains term or term contains item_name
```

Explicit name fields carry their own awards. The `orchestrate_providers` input has `provider` and `model`; the `orchestrate_complexities` input has an optional `complexity` field. A value in one of those fields matches an item name exactly or as a substring in either direction. Provider alone earns its award, model alone earns its award, and both named together earn the combined award that replaces the two smaller ones. A tag term never earns the partial-complexity award; a tag term that is only a substring of a name earns the name-partial award.

## One award per term

Each term earns exactly one award: the highest-value award among the sources it qualifies for. A term can qualify for several at once — exact equality with a name is also a substring hit, and tag membership can sit alongside either — so the rule is the maximum of everything it qualifies for, not the first stage in source order. There is no tie-break between stages and awards do not stack.

The order below is the order these default values happen to produce, not a claim about which kind of match is stronger. Every weight accepts a value above zero and at most one, and a consumer `scoring` block deep-merges over them, so a config that puts one award past another changes which award applies; taking the largest qualifying award is the part that does not change. With the values stated above, the largest qualifying award is:

1. exact equality with an item name;
2. membership in that item's tag list;
3. substring against an item name, in either direction.

Two consequences follow from those default values: the name-partial award can only fire for a term that is not a member of any tag list, and on its own it cannot reach the threshold — it reorders rows that already pass. Both depend on the numbers rather than on the rule: put the name-partial award past the tag award and a term that is a tag member can earn it instead, and give it a value at or above the threshold and it passes on its own.

The total for a candidate is clamped at one full point. A scored unit is a model row for `orchestrate_providers` and a complexity entry for `orchestrate_complexities`; a model row reads its own signals first and falls back to its parent provider only for terms the model entry does not carry. Role presence never scores: it selects which entry inside a matched complexity supplies the values.

## A named provider filters the providers tool

Name fields normally add score and never remove a row. The one exception is the `provider` field of an `orchestrate_providers` query: when it is given, only rows under a matching provider can be returned. It covers provider names only. A model id alone filters nothing, a tag term that equals a provider name only earns points, and `orchestrate_complexities` has no filter at all, so its selection stays on scoring.

- **Group.** Every provider whose name matches the `provider` field by the same contains rule used everywhere (so `strata` matches `strata` and `strata-remote` together) and that defines at least one model. One group, one pool. A provider with no models is not a member and never answers.
- **Scoring in the group.** Scores are computed as above and award values do not change. Each row reports the provider and model of the entry it scored on, and its own source layer. When both a provider and a model are named, the model matters only as score, and the row must still sit under a provider in the group.
- **Numbers.** `best_score`, ties and the cap describe the group only, so `best_score` can be lower than the best score over the whole config. A query that left rows out says so in a note, and a tie inside the group is reported as a tie.
- **Nothing passes.** The threshold is absolute: a row scored below it is never returned, in a group or anywhere else. When no row in the group passes, the query gets the nothing-passed state (no row, `best_score` over the group, and the note naming the closest row). The group's `defaults` do not answer in its place. The only exception is a query with no signals at all, below.
- **Roles.** A role is matched by exact name after normalisation and is not a scoring target.

## Threshold, cap, ties, and nothing passing

Rows below the threshold are dropped, and the comparison is inclusive (`>=`). The cap limits how many rows a single query returns, ordered by score; a row reports when it was cut off. When two or more candidates share the top score, report them together with a tie note so the user resolves the choice — do not break a tie silently. Surfacing ties keeps the weights debuggable.

When no row passes, results are empty for that query and the response still reports the best score observed plus a note saying why nothing passed. Report unresolved values as null with an unresolved note rather than inventing a value: if nothing in the layers defines a field, the agent uses Pi's own default. A query with no signals at all keeps the default-chain result, because otherwise "nothing specified" would return nothing. The agent is explicitly requesting the default, so the row reports the effective threshold (0.3 built in, or the configured `threshold`) as its score and `best_score`, never 0, so it does not read as below the threshold.

## What to do with the results

Take the top-scoring row silently when the user gave a specific instruction and exactly one row is at the top. Otherwise ask, presenting options labelled with their scores and offering the defaults as an option. Report a tie rather than picking one. When nothing passes, show the best score observed and ask the user instead of guessing.
