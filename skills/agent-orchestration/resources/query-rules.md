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

## Branch view

The flowcharts below show what each tool does with a call, branch by branch, including every way a call can end. The
prose above is normative: if a diagram and this file disagree, the prose wins. Read a diagram when you need to know why
a result came back the way it did.

Both tools share the same shape: refuse before scoring, decide per query whether there is any signal, score, apply the
threshold and cap, then resolve the values. Only the scoring target and the identity resolution differ. A label that is
not a string is refused at the argument stage, ahead of the config gate, so it never reaches the scoring path.

### orchestrate_providers

A term-only match scores against a row but does not take its identity from that row: without an explicit name field the
top-level default chain supplies provider and model while the score still came from the matched row. The name-based
lookups inside the diagram are the resolver's own fallback for a row nothing was scored on; through the tool they cannot
be reached, because a scored call always has a candidate and a no-signal call names nothing.

```mermaid
flowchart TD
    A1["Call received"] --> B0{"a label the caller sent is not a string?"}
    B0 -- "yes" --> C0["Refused at the argument stage, ahead of the config gate: queries[i].label must be a string. This message reaches the caller without the tool-name prefix."]
    B0 -- "no" --> B1{"config gate reports problems?"}
    B1 -- "yes" --> C1["Refuse with the problem list joined by newlines, returned as an error under the tool-name prefix. Nothing is scored."]
    B1 -- "no" --> D1{"every label non-empty after trimming, and unique against the others compared exactly as written?"}
    D1 -- "no" --> C1
    D1 -- "yes" --> E1["Per query in request order: create its echo entry q1, q2 ..."]
    E1 --> F1{"tags empty and both name fields absent or empty?"}
    F1 -- "yes" --> G1["Nothing is scored. Resolution runs with an empty candidate list, so only the nothing-named arm below can apply."]
    F1 -- "no" --> J0["Terms are lowercased and stripped of surrounding punctuation. A term shorter than MIN_TERM_LENGTH, or not a string, is dropped. A tags list whose every term is dropped still counts as a signal: it scores nothing and gets the nothing-passed note."]
    J0 --> J1["Score every model row under providers: field award for provider/model, then one max award per normalised term. Total clamped at 1."]
    J1 --> K1{"provider field given?"}
    K1 -- "yes" --> L1["Candidates narrowed to the matching provider group; rows outside it are noted on the echo. A provider with no models is never a member, so a named provider that matches nothing leaves an empty candidate set."]
    K1 -- "no" --> M1["Every scored row stays a candidate."]
    L1 --> N1["Passing set: score >= threshold, highest first, equal scores keep config order. best_score is the best over all candidates, including those below the threshold."]
    M1 --> N1
    N1 --> O1{"passing set empty?"}
    O1 -- "yes" --> P1["No result rows for this query. The note names the closest path when there is one; when nothing was scored it says no candidate was scored instead, and best_score is 0."]
    O1 -- "no" --> Q1["Emit up to result_cap rows; truncated=true when the cap cut rows off. Ties are counted on the full passing set before the cap, so a tie is reported even when the cap shows only one tied row."]
    Q1 --> R1{"tie?"}
    R1 -- "yes" --> S1["Tie note written on the echo before any row; only emitted rows at the top score carry a tie key."]
    R1 -- "no" --> T1["No tie note."]
    S1 --> U1["Resolution runs for each result (for a no-signal query, with its empty candidate list)."]
    T1 --> U1
    G1 --> U1
    U1 --> V1{"a name field was given and a candidate supplied?"}
    V1 -- "yes" --> W1["Identity is the pair of the row that earned this score."]
    V1 -- "no" --> X1{"what was named?"}
    X1 -- "both" --> X2["Fallback inside the resolver, not reachable through this tool: model id looked up under that provider, exact match first then the first substring hit."]
    X1 -- "provider only" --> X3["Same fallback rule: that provider's defaults.model object."]
    X1 -- "model id only" --> X4["Same fallback rule: first provider where that id appears, in config order."]
    X1 -- "neither" --> X5["Top-level defaults.model object."]
    W1 --> Y0["A block supplies identity only through a complete provider-and-id pair; half a pair resolves nothing and gives an identity-not-found note."]
    X2 --> Y0
    X3 --> Y0
    X4 --> Y0
    X5 --> Y0
    Y0 --> Y1["Fill thinking and parallel down this order: query override, model row, that provider's defaults, top-level defaults."]
    Y1 --> Z1{"a layer defines the field?"}
    Z1 -- "no" --> AA1["Field stays null with its own unresolved note; Pi's own default applies."]
    Z1 -- "yes" --> AB1["First defining layer wins; -1 beats a positive value lower down; a field from another layer is recorded in field_layers."]
    P1 --> REP["Reporting: a no-signal query reports the effective threshold as both its score and best_score, with truncated=false and no tie key on the row. Other rows carry their own score, truncated when the cap cut them off, and a tie key only when they share the top score. The default-chain note names the layer resolution came through."]
    AA1 --> REP
    AB1 --> REP
    REP --> AC1["Notes go on the echo entry, never on the row. Status notes first, then row notes in emitted order."]
```

### orchestrate_complexities

The scored entry always decides what the row names, whether or not the caller named it, because name fields add score and
never filter. Role is not a scoring target; it only picks the entry inside the matched complexity that supplies values.
Role matching normalises both sides by trimming, lowercasing and removing one trailing `s`; the first matching key wins,
and an absent role normalises to an empty string, which matches nothing.

```mermaid
flowchart TD
    A2["Call received"] --> B3{"a label the caller sent is not a string?"}
    B3 -- "yes" --> C3["Refused at the argument stage, ahead of the config gate: queries[i].label must be a string. This message reaches the caller without the tool-name prefix."]
    B3 -- "no" --> B2{"config gate reports problems?"}
    B2 -- "yes" --> C2["Refuse with the problem list joined by newlines, returned as an error under the tool-name prefix. Nothing is scored."]
    B2 -- "no" --> D2{"every label non-empty after trimming, and unique against the others compared exactly as written?"}
    D2 -- "no" --> C2
    D2 -- "yes" --> E2["Per query in request order: create its echo entry q1, q2 ..., with role echoed only when it was given"]
    E2 --> F2{"tags empty and the complexity field absent or empty?"}
    F2 -- "yes" --> G2["Nothing is scored. Resolution runs with an empty candidate list, so defaults.complexity can still select an entry through the same lookup."]
    F2 -- "no" --> J3["Terms are lowercased and stripped of surrounding punctuation. A term shorter than MIN_TERM_LENGTH, or not a string, is dropped. A tags list whose every term is dropped still counts as a signal: it scores nothing and gets the nothing-passed note."]
    J3 --> J2["Score every complexity entry under complexities: exact/partial award for the named field, then one max award per normalised term. Total clamped at 1. Role presence never scores."]
    J2 --> N2["Passing set: score >= threshold, highest first, equal scores keep config order. No group filter exists here. best_score is the best over all candidates, including those below the threshold."]
    N2 --> O2{"passing set empty?"}
    O2 -- "yes" --> P2["No result rows for this query. The note names the closest entry path when there is one; when nothing was scored it says no candidate was scored instead, and best_score is 0."]
    O2 -- "no" --> Q2["Emit up to result_cap entries; truncated=true when the cap cut any off. Ties are counted on the full passing set before the cap, so a tie is reported even when the cap shows only one tied row."]
    Q2 --> R2{"tie?"}
    R2 -- "yes" --> S2["Tie note written on the echo before any row; only emitted rows at the top score carry a tie key."]
    R2 -- "no" --> T2["No tie note."]
    S2 --> U2["Resolution runs for each result (for a no-signal query, with its empty candidate list)."]
    T2 --> U2
    G2 --> U2
    U2 --> V2{"candidate supplied?"}
    V2 -- "yes" --> W2["The entry this row scored on is selected, even when it is not the entry the caller named."]
    V2 -- "no" --> X6{"what selects an entry?"}
    X6 -- "named field" --> X7["Fallback inside the resolver, not reachable through this tool: a named field means there is a signal, so a scored call always has candidates. When nothing was scored, the named entry is resolved by exact match first, then the first substring hit."]
    X6 -- "nothing named" --> X8["defaults.complexity, read through the same lookup."]
    X6 -- "neither" --> X9["complexity stays null with the note saying nothing selects one. Identity stays null too, so provider and model stay null and source_layer is empty; thinking and parallel can still fill from the top-level chain."]
    W2 --> Y2{"entry present in the merged config?"}
    X7 --> Y2
    X8 --> Y2
    Y2 -- "no" --> Y3["Identity stays null with the note naming that path; attributes still fill down the lower layers."]
    Y2 -- "yes" --> K2{"role matches an agents key after normalising both sides?"}
    K2 -- "yes" --> L2["Role entry supplies identity, but only through a complete provider-and-id model object."]
    K2 -- "no" --> M2["Not an error: the complexity's own defaults act as the role entry."]
    L2 --> N3["Identity order: role entry, then the complexity's defaults, then the top-level default chain."]
    M2 --> N3
    N3 --> NF{"do all three layers lack a model object?"}
    NF -- "yes" --> NN["Identity stays null with the note naming the role path, the entry defaults, and the top-level default. Provider and model stay null while thinking and parallel fill."]
    NF -- "no" --> O3["Fill thinking and parallel down this order: query override, role entry, complexity defaults, model row named by identity, that provider's defaults, top-level defaults."]
    X9 --> O3
    Y3 --> O3
    NN --> O3
    O3 --> P3{"a layer defines the field?"}
    P3 -- "no" --> Q3["Field stays null with its own unresolved note; Pi's own default applies."]
    P3 -- "yes" --> R3["First defining layer wins; -1 beats a positive value lower down; a field from another layer is recorded in field_layers."]
    P2 --> REP2["Reporting: a no-signal query reports the effective threshold as both its score and best_score, with truncated=false and no tie key on the row. Other rows carry their own score, truncated when the cap cut them off, and a tie key only when they share the top score. A row names the selected entry, and role appears on it only when one was given."]
    Q3 --> REP2
    R3 --> REP2
    REP2 --> AC2["Notes go on the echo entry, never on the row. Status notes first, then row notes in emitted order."]
```
