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
- **Roles.** A role is matched by exact name after normalisation and is not a scoring target. Normalisation trims,
  lowercases, and removes exactly one trailing s, applied to the query value and to the config key alike, so a plural in
  prose matches the singular key; the first matching key wins. Through this tool a role is always present because the
  schema requires one, and a whitespace-only role normalises to an empty string, which can match a key that normalises
  to nothing.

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
threshold and cap, then resolve the values. Only the scoring target and the identity resolution differ. On the direct
argument path a label that is not a string is refused before anything is scored; on the JSON-encoded path the type is
already converted before the handler sees it, so a number there is read as text and scored.

Node text states one question or one action in short form. Boolean nodes are framed positively, so a failure reads as
no. Multi-way condition nodes ask one thing with named arms. Numbered notes hold wording too long for a node, and each
note starts with the node it describes. Shared stages are stated once here, and both diagrams draw them the same way.

### Shared stages

- Argument stage: `LabelTypeOk` sees only labels the caller actually sent. Pi's own validation runs after it, so
  `ArgsPassValidation` refuses a missing label, an empty field value, an unknown key, an invalid thinking value or an
  invalid parallel value with its own message, which carries no tool name (`RefuseSchema`).
- Config gate: `ConfigReadsCleanly` runs before the label rules. `RefuseProblems` joins one line per problem under the
  tool name, and nothing is scored after a refusal.
- Label rules: `CollectLabels` gathers blank-after-trim labels and duplicates compared as typed in one pass, so a call
  with both reports both lines together. `LabelsAreValid` continues on yes and refuses on no. An empty string never
  reaches this stage because validation refuses it first.
- Signal stage: `HasSignal` looks at presence only, so a tags list whose every term is dropped still counts as a
  signal. On no it scores nothing and answers from the default chain, which reports the effective threshold; on yes
  it enters `PerCandidate`. The name
  fields counted are both fields for `orchestrate_providers` and the single `complexity` field for
  `orchestrate_complexities`; `role` is not a signal.
- Term stage: inside the scoring loop the order is type check, then normalise, then length. `DropTerm` contributes
  nothing. `AwardTerm` takes the largest single award the term qualifies for, as described under One award per term.
- Scoring one unit: `PerCandidate` runs the shape once for each scored unit. `FieldAward` starts the total from the
  explicit name field, `AddTerms` adds what surviving terms contribute, and `ClampTotal` clamps once at the end. Each
  diagram names its own scored unit.
- Threshold and cap: ordering follows the rule under Threshold, cap, ties, and `CountTies` counts across the whole
  passing set before `EmitUpToCap`. best_score covers every candidate seen, including those below the threshold.
  `CandidatesExist` asks whether any candidate was present at all, which is what the code tests when nothing passed.
  `NoRowEnd` means best_score and the note go on the echo entry with no row.
- Tie reporting: `WriteTieNote` goes on the echo entry ahead of the notes rows contribute there. Only reported items at
  the top score carry a tie key; the echo carries the tie flag.
- Field fill: `IdentityPresent` splits the layers. Without an identity only the query override and the top-level
  defaults apply, apart from any layers the diagram shows as already built. `FirstDefiningLayer` takes the first layer
  that defines a field, where -1 in a higher layer beats a positive value below it, and records a field taken from
  another layer than the source. Each diagram gives its own layer order in its notes.
- Reporting: `WasItScored` separates the default-chain answer, which reports the effective threshold as its score and
  best_score, from a result that was scored. The default-chain note names the layer it came through only when
  resolution actually came through one, so there are two wordings. `NotesOnEcho` holds everything: status notes first,
  then each item's notes in emitted order.
- Internal-only branches: these nodes exist inside the resolvers but cannot be reached through either tool, because a
  named field always means there is a signal and a no-signal call names nothing. They appear marked as internal-only in
  the diagram where they live: `LookupModelUnder`, `ProviderDefaultModel` and `FirstHolderOfId` in the providers
  diagram, `NamedFieldLookup` and the entry-absent side of `EntryInConfig` in the complexities diagram.

### orchestrate_providers

A term-only match scores against a row but does not take its identity from that row: without an explicit name field the
top-level default chain supplies provider and model while the score came from the matched row. The lookups marked
internal-only are the resolver's own fallbacks; see Internal-only branches above.

```mermaid
flowchart TD
    subgraph ArgsStage["Argument stage"]
        ReadArgs["call received"] --> LabelTypeOk{"is every label the caller sent a string?"}
        LabelTypeOk -- "no" --> RefuseLabelType["refused before validation runs"]
        LabelTypeOk -- "yes" --> ArgsPassValidation
        ArgsPassValidation{"does the call pass argument validation?"} -- "no" --> RefuseSchema["Pi's own message, no tool name"]
        ArgsPassValidation -- "yes" --> ConfigReadsCleanly
    end

    subgraph GateStage["Config gate"]
        ConfigReadsCleanly{"does the config read cleanly?"} -- "no" --> RefuseProblems["problem list under the tool name"]
        ConfigReadsCleanly -- "yes" --> CollectLabels
    end

    subgraph LabelRules["Label rules"]
        CollectLabels["blank-after-trim and duplicates gathered together"] --> LabelsAreValid{"are all labels free of problems?"}
        LabelsAreValid -- "no" --> RefuseProblems
        LabelsAreValid -- "yes" --> PerQuery["per query, in request order"]
    end

    subgraph SignalStage["Signal stage"]
        PerQuery --> HasSignal{"does this query carry a signal?"}
        HasSignal -- "no" --> AnswerFromDefaults["answer comes from the default chain"]
        HasSignal -- "yes" --> PerCandidate
    end

    subgraph TermStage["Per term inside the loop"]
        TermIsString{"is this entry a string?"} -- "no" --> DropTerm["contributes nothing to the score"]
        TermIsString -- "yes" --> NormalizeTerm["trim, strip surrounding punctuation, lowercase"]
        NormalizeTerm --> TermLongEnough{"is it long enough after normalising?"}
        TermLongEnough -- "no" --> DropTerm
        TermLongEnough -- "yes" --> AwardTerm["highest single award this term qualifies for"]
    end

    subgraph ScoringStage["Scoring one model row"]
        PerCandidate["run once for each model row"] --> FieldAward["award from provider or model field, or pair award"]
        PerCandidate --> TermIsString
        FieldAward --> AddTerms["add what surviving terms contribute"]
        DropTerm --> AddTerms
        AwardTerm --> AddTerms
        AddTerms --> ClampTotal["total clamped at one"]
    end

    subgraph GroupFilter["Provider group filter"]
        ClampTotal --> NamesProvider{"does the query name a provider?"}
        NamesProvider -- "yes" --> NarrowToGroup["narrowed to that provider group"]
        NarrowToGroup --> RowsWereDropped{"did the filter drop scored rows?"}
        RowsWereDropped -- "yes" --> OutsideNote["echo note says rows were left out"]
        RowsWereDropped -- "no" --> PassingSet
        OutsideNote --> PassingSet
        NamesProvider -- "no" --> KeepAllRows["every scored row stays a candidate"]
        KeepAllRows --> PassingSet
    end

    subgraph ThresholdAndCap["Threshold and cap"]
        PassingSet["rows at or above the threshold, highest first"] --> CountTies["ties counted before the cap"]
        CountTies --> AnyPassed{"did any row reach the threshold?"}
        AnyPassed -- "no" --> CandidatesExist{"was any candidate present?"}
        CandidatesExist -- "yes" --> NoteClosestRow["note names the closest row"]
        CandidatesExist -- "no" --> NoteNothingScored["note says no candidate was scored"]
        NoteClosestRow --> NoRowEnd["no row, best_score and note on the echo"]
        NoteNothingScored --> NoRowEnd
        AnyPassed -- "yes" --> EmitUpToCap["keep up to result_cap rows"]
        EmitUpToCap --> CapCutRows{"were rows cut off by the cap?"}
        CapCutRows -- "yes" --> TruncatedFlag["truncated flag set on reported rows"]
        CapCutRows -- "no" --> TruncatedClear["truncated flag clear"]
    end

    subgraph TieReporting["Tie reporting"]
        TruncatedFlag --> SharesTopScore{"do several candidates share the top score?"}
        TruncatedClear --> SharesTopScore
        SharesTopScore -- "yes" --> WriteTieNote["the tie note is written here"]
        SharesTopScore -- "no" --> SkipTieNote["no tie note"]
    end

    subgraph IdentityResolution["Identity resolution"]
        AnswerFromDefaults --> ResolveResult["resolve each result"]
        WriteTieNote --> ResolveResult
        SkipTieNote --> ResolveResult
        ResolveResult --> NameGiven{"does the query name a provider or model?"}
        NameGiven -- "yes" --> CandidateScored{"was this query scored against a candidate?"}
        CandidateScored -- "yes" --> IdentityFromRow["identity is that row's pair"]
        CandidateScored -- "no" --> WhatWasNamed{"what did the query name?"}
        NameGiven -- "no" --> WhatWasNamed
        WhatWasNamed -- "both names" --> LookupModelUnder["internal fallback only"]
        WhatWasNamed -- "provider only" --> ProviderDefaultModel["that provider's default model object"]
        WhatWasNamed -- "model id only" --> FirstHolderOfId["first provider holding that id"]
        WhatWasNamed -- "nothing named" --> TopDefaultModel["top-level default model object"]
        IdentityFromRow --> ModelObjectOk{"does this layer supply a complete pair?"}
        LookupModelUnder --> ModelObjectOk
        ProviderDefaultModel --> ModelObjectOk
        FirstHolderOfId --> ModelObjectOk
        TopDefaultModel --> ModelObjectOk
        ModelObjectOk -- "no" --> NoIdentity["not-found note; names stay null"]
        ModelObjectOk -- "yes" --> HasIdentity["identity resolved"]
    end

    subgraph FieldFill["Field fill"]
        HasIdentity --> IdentityPresent{"is an identity present here?"}
        NoIdentity --> IdentityPresent
        IdentityPresent -- "no" --> OverrideAndTop["field takes override, then top defaults only"]
        IdentityPresent -- "yes" --> FillOrder["fill through its own layer order"]
        FillOrder --> LayerDefinesField{"does a layer define this field?"}
        LayerDefinesField -- "no" --> FieldNull["field stays null with its unresolved note"]
        LayerDefinesField -- "yes" --> FirstDefiningLayer["first defining layer wins"]
    end

    subgraph Reporting["Reporting"]
        NoRowEnd --> NotesOnEcho["notes go on the echo entry, never on the row"]
        FieldNull --> WasItScored{"was anything scored for this query?"}
        FirstDefiningLayer --> WasItScored
        OverrideAndTop --> WasItScored
        WasItScored -- "no" --> ReportAtThreshold["report at the effective threshold as score and best_score"]
        WasItScored -- "yes" --> ReportOwnScore["own score, truncated when cut off, tie key only when tied"]
        ReportAtThreshold --> NotesOnEcho
        ReportOwnScore --> NotesOnEcho
    end
```

Notes for the providers diagram:

1. `FieldAward` takes the awards described under Weights.
2. `NamesProvider` is the filter described under A named provider filters the providers tool, including what an empty
   group does.
3. `ModelObjectOk` tests a complete pair. A scored row always gives one; the internal arms can only fail when their key
   is absent.
4. Fill order here: query override, the model row named by the resolved identity, that provider's defaults, then the
   top-level defaults.
5. `NameGiven` yes needs a scored candidate before `IdentityFromRow`, so a term-only match goes to `WhatWasNamed` and
   takes the top-level default chain. That arm is also how the no-signal path arrives.

### orchestrate_complexities

The shared stages are drawn the same way as in the providers diagram above. Only the scored unit and which entry is used
differ. The entry that was scored decides what the row names, even when the caller named a different one.

```mermaid
flowchart TD
    subgraph ArgsStage["Argument stage"]
        ReadArgs["call received"] --> LabelTypeOk{"is every label the caller sent a string?"}
        LabelTypeOk -- "no" --> RefuseLabelType["refused before validation runs"]
        LabelTypeOk -- "yes" --> ArgsPassValidation
        ArgsPassValidation{"does the call pass argument validation?"} -- "no" --> RefuseSchema["Pi's own message, no tool name"]
        ArgsPassValidation -- "yes" --> ConfigReadsCleanly
    end

    subgraph GateStage["Config gate"]
        ConfigReadsCleanly{"does the config read cleanly?"} -- "no" --> RefuseProblems["problem list under the tool name"]
        ConfigReadsCleanly -- "yes" --> CollectLabels
    end

    subgraph LabelRules["Label rules"]
        CollectLabels["blank-after-trim and duplicates gathered together"] --> LabelsAreValid{"are all labels free of problems?"}
        LabelsAreValid -- "no" --> RefuseProblems
        LabelsAreValid -- "yes" --> PerQuery["per query, in request order"]
    end

    subgraph SignalStage["Signal stage"]
        PerQuery --> HasSignal{"does this query carry a signal?"}
        HasSignal -- "no" --> AnswerFromDefaults["answer comes from the default chain"]
        HasSignal -- "yes" --> PerCandidate
    end

    subgraph TermStage["Per term inside the loop"]
        TermIsString{"is this entry a string?"} -- "no" --> DropTerm["contributes nothing to the score"]
        TermIsString -- "yes" --> NormalizeTerm["trim, strip surrounding punctuation, lowercase"]
        NormalizeTerm --> TermLongEnough{"is it long enough after normalising?"}
        TermLongEnough -- "no" --> DropTerm
        TermLongEnough -- "yes" --> AwardTerm["highest single award this term qualifies for"]
    end

    subgraph ScoringStage["Scoring one complexity entry"]
        PerCandidate["run once for each complexity entry"] --> FieldAward["exact or partial award for the named field"]
        PerCandidate --> TermIsString
        FieldAward --> AddTerms["add what surviving terms contribute"]
        DropTerm --> AddTerms
        AwardTerm --> AddTerms
        AddTerms --> ClampTotal["total clamped at one"]
    end

    subgraph ThresholdAndCap["Threshold and cap"]
        ClampTotal --> PassingSet["entries at or above the threshold, highest first"]
        PassingSet --> CountTies["ties counted before the cap"]
        CountTies --> AnyPassed{"did any entry reach the threshold?"}
        AnyPassed -- "no" --> CandidatesExist{"was any candidate present?"}
        CandidatesExist -- "yes" --> NoteClosestRow["note names the closest row"]
        CandidatesExist -- "no" --> NoteNothingScored["note says no candidate was scored"]
        NoteClosestRow --> NoRowEnd["no row, best_score and note on the echo"]
        NoteNothingScored --> NoRowEnd
        AnyPassed -- "yes" --> EmitUpToCap["keep up to result_cap entries"]
        EmitUpToCap --> CapCutRows{"were entries cut off by the cap?"}
        CapCutRows -- "yes" --> TruncatedFlag["truncated flag set on reported rows"]
        CapCutRows -- "no" --> TruncatedClear["truncated flag clear"]
    end

    subgraph TieReporting["Tie reporting"]
        TruncatedFlag --> SharesTopScore{"do several candidates share the top score?"}
        TruncatedClear --> SharesTopScore
        SharesTopScore -- "yes" --> WriteTieNote["the tie note is written here"]
        SharesTopScore -- "no" --> SkipTieNote["no tie note"]
    end

    subgraph EntrySelection["Which entry is used"]
        AnswerFromDefaults --> ResolveResult["resolve each result"]
        WriteTieNote --> ResolveResult
        SkipTieNote --> ResolveResult
        ResolveResult --> CandidatePresent{"is a candidate supplied here?"}
        CandidatePresent -- "yes" --> ScoredEntryWins["the scored entry wins over the name written"]
        CandidatePresent -- "no" --> FieldNamed{"does the query name an entry field?"}
        FieldNamed -- "yes" --> NamedFieldLookup["internal fallback only"]
        FieldNamed -- "no" --> DefaultsSet{"is defaults.complexity set?"}
        DefaultsSet -- "yes" --> DefaultsLookup["top-level default complexity through the same lookup"]
        DefaultsSet -- "no" --> NoEntrySelected["complexity stays null with its own note"]
        ScoredEntryWins --> EntryInConfig{"is that entry in the merged config?"}
        NamedFieldLookup --> EntryInConfig
        DefaultsLookup --> EntryInConfig
        EntryInConfig -- "no" --> EntryAbsentNote["not reachable through this tool"]
        EntryInConfig -- "yes" --> RoleMatchesKey{"does the role equal an agent key after normalising?"}
        RoleMatchesKey -- "yes" --> RoleEntryWins["the matching agent key is used"]
        RoleMatchesKey -- "no" --> EntryDefaultsActAsRole["the entry's own defaults act as the role"]
        RoleEntryWins --> IdentityOrder["role entry, then entry defaults, then top defaults"]
        EntryDefaultsActAsRole --> IdentityOrder
        IdentityOrder --> AnyLayerGivesPair{"does any layer in that order give a complete pair?"}
        AnyLayerGivesPair -- "no" --> NullIdentity["note names what was tried, names stay null"]
        AnyLayerGivesPair -- "yes" --> HasIdentity["identity resolved"]
    end

    subgraph FieldFill["Field fill"]
        HasIdentity --> IdentityPresent{"is an identity present here?"}
        NoEntrySelected --> IdentityPresent
        EntryAbsentNote --> IdentityPresent
        IdentityPresent -- "no" --> OverrideAndTop["field takes override, then top defaults only"]
        IdentityPresent -- "yes" --> FillOrder["fill through its own layer order"]
        NullIdentity --> TriedLayersStillApply["layers built before the identity check still apply"]
        TriedLayersStillApply --> LayerDefinesField
        FillOrder --> LayerDefinesField{"does a layer define this field?"}
        LayerDefinesField -- "no" --> FieldNull["field stays null with its unresolved note"]
        LayerDefinesField -- "yes" --> FirstDefiningLayer["first defining layer wins"]
    end

    subgraph Reporting["Reporting"]
        NoRowEnd --> NotesOnEcho["notes go on the echo entry, never on the row"]
        FieldNull --> WasItScored{"was anything scored for this query?"}
        FirstDefiningLayer --> WasItScored
        OverrideAndTop --> WasItScored
        TriedLayersStillApply --> WasItScored
        WasItScored -- "no" --> ReportAtThreshold["report at the effective threshold as score and best_score"]
        WasItScored -- "yes" --> ReportOwnScore["own score, truncated when cut off, tie key only when tied"]
        ReportAtThreshold --> NotesOnEcho
        ReportOwnScore --> NotesOnEcho
    end
```

Notes for the complexities diagram:

1. `CandidatePresent` answers yes only for a scored query, so the entry that scored decides what the row names even
   when another entry was written in the call. Its other side is reached here only from the no-signal stage.
2. `FieldNamed` then `DefaultsSet` follow the chain stated at the top of the orchestrate_complexities
   section: the scored entry, else the named field, else `defaults.complexity`. Nothing named and no default set leaves complexity
   null with its own note, and identity stays null as well.
3. `EntryInConfig` cannot answer no through this tool, because the gate already refuses an entry that is not a mapping
   and a `defaults.complexity` naming a missing entry. It stays drawn as an internal-only branch.
4. `RoleMatchesKey` draws only the match decision; see Roles for normalisation and which key wins. A role entry without
   a model object still supplies its thinking and parallel values but not identity, which is why `AnyLayerGivesPair`
   walks the whole order instead of stopping at the role entry.
5. Fill order here: query override, the role entry, the entry defaults, the model row named by the resolved identity,
   that provider's defaults, then the top-level defaults. When nothing gave a complete pair, the layers built before the
   identity check are what fill fields, so `TriedLayersStillApply` does not use `OverrideAndTop`, which belongs to the
   paths where no entry was selected or the entry was absent.
6. `NullIdentity` has two wordings: when no role key matched it names the role as the caller wrote it rather than a
   config path, otherwise it names the entry defaults and the top-level default.
7. `ReportOwnScore` carries role only when the caller gave one, and names the entry resolution selected, which can
   differ from what was written in the call.

