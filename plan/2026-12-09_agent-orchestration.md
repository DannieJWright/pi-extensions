# Agent orchestration: extension + skill

## Goal

Help a primary agent choose which subagent to dispatch and with what provider, model id, thinking level, and parallel cap, from a user-authored YAML config. The tool resolves values; the orchestrating agent dispatches through its own subagent tooling. This removes guessing by the orchestrator and reduces the effort the user spends naming models.

Ownership split: this work owns **model/thinking/parallel selection**. Subagent dispatch mechanics stay with whatever subagent skill the working project has. SKILL.md states the split and does not restate dispatch rules.

## Deliverables

| Path | Contents |
|---|---|
| `extensions/agent-orchestration/config.ts` | Config loading, multi-root merge, validation gate, scoring, resolution. Testable without a Pi session, like `lib/yaml.ts` consumers today. |
| `extensions/agent-orchestration/index.ts` | Three tools: `orchestrate_providers`, `orchestrate_complexities`, `orchestrate_check`. |
| `extensions/agent-orchestration/*.test.ts` | Gate, merge, fill-order, scoring, award choice per term, term normalisation, threshold/cap, tie detection, tool-shape tests against fixtures in temporary directories. Unit tests cover these pure functions; integration-style contract tests exercise the loader and the tool output shape. |
| `extensions/agent-orchestration/README.md` | Human and CI reference: commands, contract, safety notes. |
| `skills/agent-orchestration/SKILL.md` | Router only: frontmatter, Resources table, route choice, ambiguity rule (including reporting ties), parallel-cap rule. |
| `skills/agent-orchestration/skill.test.mjs` | Skill-side checks run through the existing skills group, which discovers only `*.test.mjs`: frontmatter parses, name matches folder, bundled paths resolve from the skill root, scan for `just `, repo script names, and literal personal paths. |
| `skills/agent-orchestration/resources/config-format.md` | Schema and layer precedence — the single source for those rules. |
| `skills/agent-orchestration/resources/query-rules.md` | Scoring weights, term definition, threshold, cap, tie reporting, unresolved reporting. Single source for scoring. |
| `skills/agent-orchestration/resources/orchestrator-workflow.md` | Steps: read available subagent skills → extract signals per role as terms defined in query-rules.md → build queries → read results → dispatch respecting caps. |
| `skills/agent-orchestration/resources/example.yaml` | Worked example config bundled inside the skill folder (self-contained). |
| `extensions/agent-orchestration/check.ts` | CLI for the `check` action: validates a config file through the same gate. Defaults to `skills/agent-orchestration/resources/example.yaml`, accepts a path. Same shape as `extensions/feature-ledger/check.ts` and `extensions/provider-rules/check.ts`. |
| `package.json` | Add `extensions/agent-orchestration/index.ts` to `pi.extensions`. |
| `README.md` (root) | One line in the extension list naming `extensions/agent-orchestration/`. |
| `justfile` | New `[group('test')]` recipe `agent-orchestration check` / `... test`, added as two group lines (check and test) under the isolation guard, following the `[arg('action', pattern='check|test')]` shape used by the neighbouring recipes. |

No `subagents/` directory. A skill file names no command defined in this repository; it names tools (`orchestrate_providers`, `orchestrate_complexities`, `orchestrate_check`) and defers to the working project's recipes.

## Skill file contents

The Deliverables table lists the files; this states what goes inside each one.

### SKILL.md

Frontmatter follows the repository skill-writing rules:

- description states WHAT and WHEN, with trigger phrases; within 1024 characters; no angle brackets.
- `name` is kebab-case and matches the folder name exactly.
- Negative triggers included (see Skill behavior).

Body is a router, kept short so the reader loads details only when needed:

1. One-line statement of what the skill does and the ownership split (this work selects model/thinking/parallel; dispatch mechanics stay with the working project's subagent skill).
2. A Resources table naming each bundled file and when to read it.
3. Routing rule for which tool to call.
4. The ambiguity rule, stated by reference to query-rules.md rather than restated.
5. The parallel ceiling duty, stated by reference to the concurrency rules below.

It must not restate merge keywords or agent-to-agent inheritance, which belong to the permission-mode generator README as the single source, and it must not name any recipe or script defined in this repository.

### resources/config-format.md

Single source for schema and precedence. Contents required:

- top-level keys and where roles and models may appear;
- root priority order and the field-by-field deep merge rule;
- array replacement, atomic `model` object, shorthand normalization before merge;
- quoting caveats from the shared YAML subset: bare numeric, `true`, `false`, and `null` scalars become non-strings, so a tag such as `5` or an id such as `3.5` must be quoted; keys containing `/` or `:` need quoting; duplicate keys are a parse error;
- thinking vocabulary.

### resources/query-rules.md

Single source for scoring. Contents required: the weight values, term definition, inclusive threshold, result cap, tie reporting, unresolved-value reporting, and the zero-passing-row behaviour. Values here must equal the constants exported by `config.ts`; a test asserts that equality.

### resources/orchestrator-workflow.md

Steps, in order: invoke whatever subagent skill the agent has available so it knows its real roles and tools (no package named); read the inventory through `orchestrate_check` when roles or tags are unknown; extract terms per role using the term definition in query-rules.md; build one call per tool needed (a mixed request needs both); read results; apply the parallel ceiling; dispatch.

### resources/example.yaml

Self-contained worked example matching the documented shapes. No literal personal paths, no `/home/<name>`, nothing pointing at a user's real config.

### Directory convention

Existing skills in this repository use one directory form for supporting files. **Decided:** follow the `creating-skills` skill: every guidance file and the example config go under `resources/`. No `references/` directory.

## Config file

Priority order, highest first. `.yaml` or `.yml` accepted at every root. When both exist at the same root, `.yaml` wins and the other file is ignored with a note naming it.

1. `./.agents/agent-orchestration.yaml` (workspace) — highest
2. `~/.pi/agent/agent-orchestration.yaml` (Pi root)
3. `~/.agents/configs/agent-orchestration.yaml` (agent root) — lowest

When `PI_AGENT_ORCHESTRATION_PATH` is set, that single file is the whole config; none of the three roots is read.

Relative paths resolve from the current working directory of the process running the tool.

All three roots are merged field by field. A value in a higher-priority file replaces the same field in a lower-priority file, so a workspace file can override one line without copying the whole config. An object merges recursively. An array is replaced, not concatenated. A file that fails to parse is refused with a problem naming the file and position. Unknown top-level and block keys are refused after merging, on the merged result.

Top-level keys: `scoring`, `defaults`, `providers`, `complexities`. Roles live only under `complexities.<name>.agents`; models live only under `providers.<name>.models`.

```yaml
scoring:           # optional, as are all the fields under scoring
  threshold: 0.3   # optional default when absent; comparison is inclusive (score >= threshold)
  result_cap: 3          # optional default when absent
  weights:           # optional deep-merge over the built-in defaults; missing keys take the constant
    provider:
      provider: 0.3        # query names a provider, exactly or partially, no model given
      model: 0.3           # query names a model, exactly or partially, no provider given
      provider_model: 0.4  # query names both provider and model together
    complexity:
      partial: 0.3         # query term partially matches a complexity name
      exact: 0.4           # query term equals a complexity name
    shared:
      tags: 0.2              # per query term matching a config item's tags
      name_partial: 0.1      # per query term where item_name.contains(term) || term.contains(item_name)

defaults:          # optional
  model:           # provider AND id required together; both or neither
    provider: strata
    id: qwen3.8-flash-next
  thinking: medium     # fixed vocabulary
  parallel: 1          # -1 unlimited, 1..N capped; invalid values rejected
  complexity: low-local

providers:
  <provider>:                      # e.g. strata, github-copilot
    tags: [local, sequential]      # optional list of strings
    defaults:                      # optional
      model: <model_id>            # shorthand allowed where the provider is known
      thinking: medium
      parallel: 1
    models:
      <model_id>:                  # model id is the key, eg. qwen3.8-flash-next
        tags: [cheap, local, smart]
        thinking: medium
        parallel: 1

complexities:
  <name>:                          # e.g. low-local, remote-low
    tags: [cheap, low, dumb, github, copilot]
    defaults:                      # optional; used when no role entry exists
      model: { provider: strata, id: qwen3.8-flash-next }
      thinking: medium
      parallel: 1
    agents:                        # free-text role names
      worker:
        model: { provider: strata, id: qwen3.8-flash-next }
        thinking: medium
        parallel: 5
```

Thinking vocabulary follows Pi's documented set: `off, minimal, low, medium, high, xhigh, max`. Validation rejects any value outside this set.

Validation gate, same shape as feature-ledger: one entry point shared by all three tools — resolve path, read once, check parsed values. Problem lines name the field and its position (`complexities.low-local.agents.worker.thinking must be one of ...`). Unknown top-level and block keys are refused. On problems the two query tools refuse with that problem list; `orchestrate_check` returns it as `ok: false` plus `problems`, because it is the diagnostic tool and has nothing to score. It is also the only tool that reports filesystem findings (missing or unreadable files). No test reads live `~/.pi` or `~/.agents`.

The refusal shape is stated explicitly, matching feature-ledger: `{ path, ok, problems, warnings }`, with `isError` set only when `problems` is non-empty. A warning does not fail the check — for example a named file that does not exist yet.

Cross-reference checks, run on the merged result:

- `defaults.complexity` names a complexity that exists;
- `agents.<role>.model` points at a provider and model id present under `providers`;
- shorthand `defaults.model: <id>` resolves to an id present under that provider.

Range checks: weights within (0, 1]; threshold within (0, 1); cap an integer ≥ 1; `parallel` an integer where -1 means unlimited. Problem lines name the originating file once several roots are merged, not only the field path.

The loader takes injected `{ cwd, home, env }` rather than reading `os.homedir()`, because two roots sit under `~` and the Pi root can be relocated.

## Attribute fill order

For each field (thinking, parallel), walk the layers in this order and take the first value found. A layer that does not define the field passes to the next layer down:

1. explicit override in the query itself
2. `complexities.<selected>.agents.<role>`
3. `complexities.<selected>.defaults`
4. `providers.<resolved-provider>.models.<resolved-model>`
5. `providers.<resolved-provider>.defaults`
6. top-level `defaults`
7. nothing → reported as null with an unresolved note; the agent uses Pi's own default

A named input fixes identity first, then attributes fill from this chain. Nothing is invented. There is no cross-tool borrowing: the complexity tool follows only its own layers.

Identity resolution when only part of an identity is given:

- Only a provider name: pick the model under that provider that scores best against the query signals. If the query has no signals for it, use that provider's `defaults.model`.
- Only a model id: the provider is the config path where that model id appears.
- Neither, and no default supplies a model: report null with a not-found note.

## Scoring

Weights live in one object constant, commented per value, so tuning changes one place:

```js
// Calculation shape, recorded from the operator's outline (verbatim). Two changes applied by request:
// the name-contribution rule now covers provider names, model names, and complexity names alike,
// and all shared values sit under `shared`. Original wording kept below for reference.
//   - absolute weights capped at 1.0
//   - for providers query
//     - (partial or exact) provider (no model) =  +0.3
//     - (partial or exact) model (no provider) = +0.3
//     - (partial or exact) provider + model = +0.4
//   - for complexity query
//     - partial complexity name match = +0.3
//     - exact complexity name = +0.4
//     - `for tag in tags  { if complexity.contains(tag) || tag.contains(complexity) { score += 0.1 } }`
//       Extended to providers and models as well: the same contains-either-direction test against
//       provider names and model names, so a query word like "sonnet" earns +0.1 against
//       claude-sonnet-5.5 even when no tag carries it.
//   - for both providers and complexity query
//     - for each tag in the query that matches the tags in the config item = +0.2
//
// Points added per signal that matches a candidate. Total is clamped at 1.0.
const QUERY_SCORES = {
  threshold: 0.3,
  result_cap: 3, 
  provider: {
    provider: 0.3,          // query names a provider, exactly or partially, no model given
    model: 0.3,             // query names a model, exactly or partially, no provider given
    provider_model: 0.4     // query names both provider and model together
  },
  complexity: {
    partial: 0.3,           // query term partially matches a complexity name
    exact: 0.4              // query term equals a complexity name
  },
  shared: {
    tags: 0.2,              // per query term matching a config item's tags; providers, models, and complexities alike
    name_partial: 0.1       // per query term where item_name.contains(term) || term.contains(item_name), for any named item
  }
};
```

Matching rules:

- One unified scoring flow; no exact/partial split. Query tags do not need to match 1:1.
- Deterministic stages decide only *whether* a term hits a source, not which award it takes. No fuzzy spelling correction. A term is one whitespace-delimited token, lowercased, with surrounding punctuation stripped. The skill turns prose into terms before calling the tools; the tools receive terms, not sentences. Matching against names and tag lists is case-insensitive. Terms shorter than three characters are skipped, so a single letter cannot satisfy a substring test against every name.
- **One contribution per term.** Each query term earns exactly one award: the highest-value award among the sources it hits. Values are ordered by size, so there is no separate stage tie-break — `max(award)` is the rule:
  1. exact equality with an item name — complexity 0.4, provider/model 0.3
  2. membership in that item's tag list — 0.2
  3. substring against an item name (`name.contains(term) || term.contains(name)`) — 0.1
  A substring hit (0.1) loses to tag membership (0.2); an exact-name equality beats tag membership. Consequences worth stating: `shared.name_partial` can only fire for a term that is *not* a member of any tag list, and on its own it can never reach the threshold — it reorders rows that already pass.
- A scored unit is a model row for the providers tool. Its signals come from the model entry itself, then from its parent provider as a fallback when the model defines nothing. For the complexities tool the scored unit is a complexity entry, resolved through its role lookup afterwards.
- Role presence does **not** score. It selects which entry inside a matched complexity is used (`agents.<role>`, else the complexity defaults). An unknown role uses that complexity's `defaults` entry as its role entry; role presence still does not contribute signals.
- Rows below `threshold` are dropped; the comparison is inclusive (`>=`). Default 0.3, chosen so a single explicit name signal still passes. When no row passes, report the highest score observed even though it is below the threshold, so the caller can see how close the match was. `result_cap` limits rows per query (default 3), ordered by score. Ties are not broken silently: when two or more candidates share the top score, report them together with a tie note so the user resolves the choice. Surfacing ties makes the scoring weights easier to debug.
- Exception: a query with no signals at all keeps the default-chain result regardless of threshold, reported with score 0. Otherwise "nothing specified" would return nothing. A no-signal query means an empty `tags` array and no provider or model name in the query. Cap applies to the rows such a query returns.
- Explicit names add score; they do not filter. A named provider or model adds its award to matching rows, and rows from other providers can still pass on tags. (Decided during ledger authoring.)
- Explicit name fields. The providers query has `provider` and `model`; the complexities query has an optional `complexity` field. A value in one of these fields matches an item name exactly or as a substring (either direction). Awards: provider only 0.3; model only 0.3; provider and model both matching the row 0.4 in total (it replaces the two 0.3 awards, it does not add to them); complexity exact 0.4; complexity substring 0.3. A tag term never earns `complexity.partial`; a tag term that is a substring of a name earns only `shared.name_partial` (0.1). This keeps simulations A–D unchanged. (Decided during ledger authoring.)

### Where your outline differs from earlier discussion

Recorded so nothing drifts back into the implementation:

- **Partial and exact are one weight for provider/model signals.** Your table gives 0.3 whether the name is matched partially or exactly. That supersedes my earlier tiered proposal (`exact single name = 0.8`, `substring hit = 0.5`). The two-stage matching rule stays only to decide *whether* a signal hits, not to award different points. Only complexity names distinguish partial (0.3) from exact (0.4).
- **Name contributions apply to provider, model, and complexity names alike** (`shared.name_partial`, +0.1). Under best-per-term this fires only when a term matches a name but is not a member of any tag list, so none of the four simulations exercise it. Add a fixture where a term is a name substring and not a tag (for example `sonnet` against `claude-sonnet-5.5`) so the branch is actually tested.
- **No stacking.** A term takes one award, the largest it qualifies for. The earlier note allowing +0.2 plus +0.1 on the same word is retired; the simulation totals below reflect the single-award rule.
- **Parent tags contribute only as a fallback.** A model row scores from its own tags first; the parent provider's tags are consulted only for terms the model entry does not carry. Because each term is awarded once, the two readings give identical totals whenever both lists hold the same term. Simulation A shows that identical-total case. The divergent case is asserted separately as a fixture with a tag-less model entry.
- **No role term** in your table, consistent with the decision that role presence selects an entry but does not score.
- Threshold and cap are filters applied after scoring, not part of the calculation. Cap is 3, threshold 0.3 inclusive.

### Worked calculation breakdown

Fixture basis for the tests. Request: "Please use a cheap local worker followed by 3 low quality remote reviewers with dumb thinking".

Config used for the four simulations:

| Item | Tags | Entry |
|---|---|---|
| provider `strata` | `[local, sequential]` | model `qwen3.8-flash-next`, thinking medium, parallel 1 |
| model `qwen3.8-flash-next` | `[cheap, local, medium, smart, high, sequential]` | — |
| complexity `low-local` | `[cheap, low, local, dumb, low-complexity]` | `agents.worker -> strata/qwen3.8-flash-next` |
| provider `github-copilot` | `[remote, sequential]` | model `claude-sonnet-5.5`, thinking high, parallel -1 |
| model `claude-sonnet-5.5` | `[remote, low, cheap, dumb, github, copilot]` | — |
| complexity `remote-low` | `[remote, low, cheap, dumb, github, copilot]` | `agents.reviewer -> github-copilot/claude-sonnet-5.5` |

The Entry column shows values defined at the provider or model layer. Attribute values in the rows below come from the fill order, not from the tag table: q2 takes `parallel: 5` from `complexities.low-local.agents.worker`, which is layer 2 and outranks the model definition; q4 has no role entry or complexity defaults for `parallel`, so it takes `-1` from the model layer.

Signal extraction from prose (the orchestrator's job, not the tool's):

| Role | Tags pulled from prose | Note |
|---|---|---|
| worker | `cheap`, `local` | "quality" dropped; no `low` or `dumb` attributed to the worker |
| reviewer | `remote`, `low`, `cheap`, `dumb` | "low quality" -> `low`; "remote reviewers" -> `remote`; "dumb thinking" -> `dumb`; `cheap` carried as a shared adjective |

No provider or model was named, so every match below is tag-only and no `provider_model` line applies.

**Simulation A — worker through `orchestrate_providers`.** Query `{ queries: [{ tags: ["cheap", "local"] }] }`.
- Model `qwen3.8-flash-next`: `cheap` is a member of its tags -> +0.2; `local` is a member of its tags -> +0.2. Each term takes one award, so the parent provider's `local` adds nothing.
- No explicit name in the query, so no `provider` / `model` / `provider_model` line. No term hits a name, so no `name_partial` line.
- Total **0.4**, above the inclusive threshold 0.3. Single candidate, cap 3 not reached.
- Row: `{ queryId: "q1", provider: "strata", model: "qwen3.8-flash-next", thinking: "medium", parallel: 1, score: 0.4 }`
- Fallback case (asserted separately): if this model entry had no tags, `local` would be found on the parent provider instead and still award +0.2 once.

**Simulation B — worker through `orchestrate_complexities`.** Query `{ queries: [{ role: "worker", tags: ["cheap", "local"] }] }`.
- Tag awards on `low-local`: `cheap` -> +0.2, `local` -> +0.2 = +0.4.
- `"low-local".contains("local")` is true, but `local` already took its single award from tag membership, so `name_partial` does not add anything here.
- Role presence (`agents.worker`) adds nothing; it only selects which entry inside the matched complexity is read.
- Total **0.4**, above the threshold. Single candidate.
- Row: `{ queryId: "q2", role: "worker", provider: "strata", model: "qwen3.8-flash-next", thinking: "medium", parallel: 5, score: 0.4 }`

**Simulation C — reviewer through `orchestrate_providers`.** Query `{ queries: [{ tags: ["remote", "low", "cheap", "dumb"] }] }`.
- Model `claude-sonnet-5.5`: four terms are members of its tags -> +0.8. The parent provider's `remote` adds nothing because that term was already awarded once.
- Total **0.8**, above the threshold. Single candidate. These four-term examples never reach the clamp at 1.0; a fixture with more distinct terms can exceed 1.0 before clamping.
- Row: `{ queryId: "q3", provider: "github-copilot", model: "claude-sonnet-5.5", thinking: "high", parallel: -1, score: 0.8 }`

**Simulation D — reviewer through `orchestrate_complexities`.** Query `{ queries: [{ role: "reviewer", tags: ["remote", "low", "cheap", "dumb"] }] }`.
- Tag awards on `remote-low`: four terms as members of its tags -> +0.8. `name_partial` would apply to `remote` and `low`, but both already took their single award from tag membership, so it adds nothing.
- Role presence adds nothing.
- Total **0.8**, above the threshold. Single candidate.
- Row: `{ queryId: "q4", role: "reviewer", provider: "github-copilot", model: "claude-sonnet-5.5", thinking: "high", parallel: -1, score: 0.8 }`

Combined picture:

| Query | Tool | Role | Tags from prose | Top candidate | Score |
|---|---|---|---|---|---|
| q1 | providers | worker | cheap, local | strata/qwen3.8-flash-next | 0.4 |
| q2 | complexities | worker | cheap, local | low-local / strata/qwen3.8-flash-next | 0.4 |
| q3 | providers | reviewer | remote, low, cheap, dumb | github-copilot/claude-sonnet-5.5 | 0.8 |
| q4 | complexities | reviewer | remote, low, cheap, dumb | remote-low / github-copilot/claude-sonnet-5.5 | 0.8 |

All four pass the inclusive threshold and stay inside the cap. Each query resolves on its own signals with no cross-tool borrowing. Effective parallel is one value per result item — the first layer in the fill order that defines it, with -1 read as unlimited. A higher layer that defines -1 wins over a lower layer that defines a positive number; there is no min-of-layers rule. The orchestrator dispatches using that single effective value.

## Scoring configuration

Users may override the scoring criteria through a top-level `scoring` block in the consumer config file. The original weights object remains the fallback default, so existing configs keep working unchanged.

Merge semantics: deep merge of `scoring.weights` over the built-in defaults; any key absent from user input takes the constant default. Validation: each weight must be a number in (0, 1]; threshold in (0, 1); cap an integer ≥ 1. Unknown weight keys are refused with a problem line naming the field and position, matching existing unknown-key handling.

### Scoring configuration decisions

- Deep merge: user `scoring.weights` over built-in defaults; missing keys use the constant.
- The built-in weights object lives in `extensions/agent-orchestration/config.ts` and is the single fallback source.
- Users tune criteria directly; the original object remains the fallback for unspecified values.

## Tool contracts

### `orchestrate_providers`

Input: `{ queries: [ { label, provider?, model?, tags?, thinking?, parallel? } ] }`. Arrays required. `label` is required (see decision 5 in "Decisions made during ledger authoring"). At least one signal, or the default path applies.

Output: query echo with deterministic positional ids in request order, plus rows keyed by `queryId`:

```jsonc
{
  "queries": [{ "id": "q1", "label": "worker", "provider": null, "tags": ["cheap", "local"] }],
  "effective_config": { "threshold": 0.3, "result_cap": 3 },
  "results": [
    { "queryId": "q1", "label": "worker", "provider": "strata", "model": "qwen3.8-flash-next",
      "thinking": "medium", "parallel": 1, "score": 0.4, "truncated": false,
      "source_layer": "providers.strata.models.qwen3.8-flash-next" }
  ]
}
```

Effective values come from the layers for that specific model: one `parallel` value per row, taken from the first defined layer in the fill order (-1 means unlimited). Every result row carries `source_layer`, naming the config path that supplied its effective values. Present on every row, not only when a query override changed a value.

When no row passes the threshold, `results` is empty for that query and its query echo entry reports `best_score`: the highest score observed even though it is below the threshold, plus a note saying why nothing passed.

Per-query status lives on the query echo entry, not at the top level, because one call can carry several queries. Each query echo entry carries `best_score` (the highest score observed), `tie` (`true` when two or more rows share the top score), and `notes` (an array of strings: tie note, nothing-passed note, default-chain note, unresolved-value notes, not-found notes). Each tied row also carries `tie: true`. (Decided during ledger authoring.)

### `orchestrate_complexities`

Input: `{ queries: [ { label, role, complexity?, tags?, thinking?, parallel? } ] }`. Arrays required. `label` is required (see decision 5 in "Decisions made during ledger authoring"). At least one signal, or the default path applies.

What `role` is: the subagent role name — the word the orchestrating agent will actually launch a child as (`worker`, `reviewer`, `scout`, etc). It is not a scored signal. It selects which entry inside the matched complexity supplies the values: `complexities.<selected>.agents.<role>` first, otherwise that complexity's `defaults`. So `role` is the caller saying "this result is for my worker", not "give me the worker-shaped candidate". A role that does not exist under the matched complexity is not an error: the complexity's `defaults` entry is used as its role entry, and the response says so in `source_layer` (`complexities.low-local.defaults`) rather than inventing a role. Role names are compared with the config key after the same normalisation as query terms (trimmed, lowercased); the config should keep role keys lowercase so the lookup is unambiguous. A plural form in prose is reduced to its singular before comparison, so "reviewers" matches `agents.reviewer`. **Decided:** always strip one trailing `s` from the role, and apply the same normalisation to the config role key, so both sides compare equal (`process` and `process` both become `proces`). No stemming beyond that.

The query echo carries `role` in place of the input provider and model fields; each result row still reports the resolved provider and model. Query ids are scoped to one call. A request that needs both tools produces two calls, so `q1` can appear in both responses; correlate rows by the required `label`, which is echoed unchanged on the query echo entry and on every result row. `truncated` is set per row when `result_cap` cut off further candidates for that query, and is false otherwise.

Output shape, using the fixture config from Worked calculation breakdown, matching Simulation B:

```jsonc
{
  "queries": [{ "id": "q2", "label": "worker", "role": "worker", "tags": ["cheap", "local"] }],
  "effective_config": { "threshold": 0.3, "result_cap": 3 },
  "results": [
    {
      "queryId": "q2",
      "label": "worker",
      "role": "worker",
      "complexity": "low-local",
      "provider": "strata",
      "model": "qwen3.8-flash-next",
      "thinking": "medium",
      "parallel": 5,
      "score": 0.4,
      "truncated": false,
      "source_layer": "complexities.low-local.agents.worker"
    }
  ]
}
```

Differences from `orchestrate_providers`, stated exactly:

- Every row adds `role` (echoed from the query) and `complexity` (the matched complexity name).
- `source_layer` names the layer that supplied the effective values, which can be a role entry (`complexities.low-local.agents.worker`) or the complexity defaults (`complexities.low-local.defaults`) when the role has no entry. Present on every row, not only on fallbacks.
- Rows below threshold behave the same way: empty `results`, plus `best_score` and a note naming the closest candidate even though it did not pass.

Both tools resolve only. Neither dispatches, tracks live children, or enforces caps at runtime.

### Parallel ceiling rules

- `parallel` is a **ceiling**, not a requested count. It states the maximum number of children allowed at the same time for the scope it is written on.
- One effective number per result item, taken from the first layer in the fill order. `-1` means unlimited.
- The ceiling belongs to the scope it is defined on. When two roles resolve to the same provider and model, they share that one number: total concurrent children for that model is the ceiling, not each role's ceiling added together.
- When more children are needed than the ceiling allows, **[rec]** run them in waves of the ceiling size and say that queueing happened. Ask the user only when they explicitly wanted every child at once.
- Tags carry no built-in meanings. A tag such as `sequential` means whatever the config author intended; the skill must not invent a meaning for it. Recorded here as still open rather than assumed.

### `orchestrate_check`

Read-only. Validates the config and returns the flat inventory: names, tags, roles, effective defaults, effective config, sources, ok, problems. Called at the start of the process so the agent can know about what tags, and roles are avilable instead of guessing.

Note: tags and rules are only the unique values.

Input: `{}`. No arguments required, and none accepted. It does not score anything, so it takes no queries, tags, or role.

Response shape, against the fixture config used in Worked calculation breakdown:

```jsonc
{
  "ok": true,
  "sources": [
    { "root": "workspace", "path": ".agents/agent-orchestration.yaml", "read": true },
    { "root": "pi", "path": "~/.pi/agent/agent-orchestration.yaml", "read": false, "reason": "file not present" },
    { "root": "agent", "path": "~/.agents/configs/agent-orchestration.yaml", "read": true }
  ],
  "effective_config": {
    "threshold": 0.3,
    "result_cap": 3,
    "weights": {
      "provider": { "provider": 0.3, "model": 0.3, "provider_model": 0.4 },
      "complexity": { "partial": 0.3, "exact": 0.4 },
      "shared": { "tags": 0.2, "name_partial": 0.1 }
    },
    "defaults": { "model": null, "thinking": "medium", "parallel": 1, "complexity": "low-local" }
  },
  "providers": [
    {
      "provider": "strata",
      "models": ["qwen3.8-flash-next"]
    },
    {
      "provider": "github-copilot",
      "models": ["claude-sonnet-5.5"]
    }
  ],
  "complexities": [ "low-local", "remote-low" ],
  "roles": ["reviewer", "worker"],
  "tags": ["cheap", "copilot", "dumb", "github", "local", "low", "low-complexity", "remote", "sequential"],
  "problems": []
}
```

Rules for this shape:

- `effective_config` is the merged result actually in force (user `scoring` block over built-in defaults), not the file text. It reports values as they resolve, so a field nobody set shows the constant default; an unset model default is `null`, never invented.
- `sources` lists every root in priority order with whether it was read. When `PI_AGENT_ORCHESTRATION_PATH` is set, only that one entry appears and the other roots are omitted entirely — matching the rule that no root is read then.
- `roles` is a sorted list of unique role name strings, collected from every `complexities.<name>.agents` block. It carries no `source_layer`. (Decided during ledger authoring.)
- When `PI_AGENT_ORCHESTRATION_PATH` names a file that does not exist or cannot be read, that is a problem (`ok: false`), because the user named the file. A root file that is not present is not a finding; it shows only as `read: false` in `sources`. (Decided during ledger authoring.)
- This is the only tool that reports filesystem findings (missing or unreadable files). On validation failure it returns `ok: false` with `problems` naming each field and its position (`complexities.low-local.agents.worker.thinking must be one of ...`) instead of scoring anything; the other two tools turn the same problem list into their refusal message.
- Inventory arrays are sorted by name, not by score, because nothing here is scored.

## Skill behavior

Routing rule in SKILL.md:

- user names a provider or model → `orchestrate_providers`
- user describes the character of the work (cost, size, thinking depth, local/remote) → `orchestrate_complexities`
- nothing specified → `orchestrate_complexities` with just the role, which lands on the default chain

Steps in `resources/orchestrator-workflow.md`: first invoke any subagent skill available to the agent so it knows which roles and tools it actually has (no package named); then read appropriate routed skill files from this skill; then run `orchestrate_check` to gain knowledge of what is available; then extract signals per role from the user's phrasing as terms — one whitespace-delimited token, lowercased, surrounding punctuation stripped, matching case-insensitive — build one call per tool needed (a mixed request needs both), read results, apply the parallel ceiling rules, dispatch. Ambiguity: take the top-scoring row silently when the user gave a specific instruction and exactly one row is at the top; ask when the phrasing left the choice open and more than one row passes the threshold, presenting options labeled with scores and offering defaults as an option. Report a tie to the user rather than picking one. When no row passes, return an empty result with the best score observed and the default-chain fallback noted, and let the skill ask the user rather than guess.

Frontmatter description states what it does and when to use it, with trigger phrases such as "which model should this subagent use", "use the local strata provider", "cheap remote worker and high-thinking local reviewers". Negative triggers: not used for plain delegation when the user already named the model, and not used for task lists unrelated to subagent selection.

## Tests and success criteria

Repository checks (must pass): frontmatter parses and `name` matches the folder; every bundled path referenced from SKILL.md resolves from the skill root; scoring weights, threshold, cap, tie reporting, cross-file merge, fill order, shorthand normalization, invalid values, `.yml` roots, env-var precedence, arrays-only input, the no-signal exception, and a fixture whose total exceeds 1.0 before clamping, asserted against fixtures written in temporary directories; isolation regression test that no fixture reads live state. Wired into `just test` as its own group.

Layer boundary, following the testing skill: unit tests cover pure functions — merge, scoring, award choice per term, term normalisation, tie detection. Integration-style contract tests exercise the loader and the tool output shape end-to-end against temp-directory fixtures. Both run under the `agent-orchestration` group.

Shape assertions for the three contracts:

- `orchestrate_complexities`: every row carries `role` and `complexity`; an unknown role falls back to the complexity defaults and `source_layer` names `complexities.<name>.defaults`, not a fabricated role.
- `orchestrate_check`: `sources` lists all three roots in priority order with read flags; `effective_config` shows merged values as they resolve (an unset model default is null); the `ok: false` path returns problems without scoring; with `PI_AGENT_ORCHESTRATION_PATH` set only that entry appears.
- Both query tools: empty `results` plus `best_score` when nothing passes threshold.

Skill-side checks live in `skills/agent-orchestration/skill.test.mjs`, run through the existing skills group, which discovers only `*.test.mjs`. They assert frontmatter parsing, name-matches-folder, the description length limit and absence of angle brackets, bundled paths resolving from the skill root, and the scan described below. They also assert that the numbers written in `query-rules.md` and `config-format.md` equal the constants exported by `config.ts`, which is what makes those files the single source rather than a copy.

### Fixture coverage

The four simulations exercise tag matching only. Every other query mechanic needs its own case, each run both alone and combined with tags:

| Mechanic | Alone | With tags |
|---|---|---|
| provider name only (`provider: "strata"`) | +0.3, passes the inclusive threshold on its own | +0.3 plus per-term tag awards |
| model name only (`model: "qwen3.8-flash-next"`) | +0.3 | +0.3 plus tag awards |
| provider and model named together | +0.4 | +0.4 plus tag awards |
| complexity partial name match | +0.3 | +0.3 plus tag awards |
| complexity exact name match | +0.4 | +0.4 plus tag awards |
| `shared.name_partial` on a provider or model name | +0.1, below threshold by itself — asserts that it reorders rows already passing | fires only when the term is not a member of any tag list |
| `shared.name_partial` on a complexity name | same | same |
| parent-provider fallback when the model entry defines nothing | term found on the provider awards once | confirms no double award when both lists hold the term |

Named cases to include: `sonnet` against `claude-sonnet-5.5` for the `name_partial` branch (name substring, no tag membership); a query naming only `github-copilot`; a query naming only a model id; a query naming both; a complexities query whose role is unknown; a query producing zero passing rows.

Add a scan over every file under `skills/agent-orchestration/` for `just `, repository script names, and literal personal paths such as `/home/<name>`, including `resources/example.yaml`. Isolation must be explicit, not implied: tests set `HOME` to a temp directory, delete `PI_AGENT_ORCHESTRATION_PATH` and `PI_LEDGER_PATH` before each case, and the loader takes injected `{ cwd, home, env }` rather than reading `os.homedir()`. Fixtures for the Pi root sit under that temp home, outside the test suite's guard home.

Live-session targets are out of scope for repository checks and are verified manually by the user: resolves a dispatch plan in one tool call per batch with no guessed models; zero failed tool calls per run; consistent complexity choice across repeat runs; no user correction needed when they specify nothing; trigger tests on the phrases above. The with-and-without comparison cannot be observed by a test, so it is recorded as out of scope rather than claimed as passing.

## Third-party content

No prompt text or code is taken from another repository at this time. If any wording overlaps an installed package skill, add its entry to the root `NOTICE` before use — source URL, license, copyright holder, observed version, where it is used here, and what changed. Do not commit a third-party prompt body; reference the source by path. Record "no third-party text used" in the pull request when nothing was taken.

## Decisions made during ledger authoring

These settle the open points below and the gaps found while turning the plan into a ledger. Where text elsewhere in this plan disagrees, this section wins.

1. Supporting files go under `resources/`, following the `creating-skills` skill. No `references/` directory.
2. Tags such as `sequential` have no built-in meaning; the config author defines it.
3. When more children are needed than the ceiling allows, run them in waves of the ceiling size and say that queueing happened, without asking.
4. Role plural handling: always strip one trailing `s`, on both the query role and the config role key, before comparing.
5. Every query in both query tools must carry a `label`: a non-empty string after trimming. A missing or empty label, or two queries with the same label in one call, refuses the whole call with a problem naming the query index. The label is echoed unchanged on the query echo entry and on every result row. The skill tells the agent to label each query with the role or purpose it serves (for example `worker` or `reviewer-security`) and to use the same label in both tools for a mixed request. Positional ids `q1`, `q2` stay. Required so an agent cannot omit it and get results it cannot match to a role. (Changed after ledger authoring; supersedes the optional label.)
6. `agent-orchestration check` validates `skills/agent-orchestration/resources/example.yaml` through the same gate, by default.
7. The complexities query gets an optional `complexity` name field (exact 0.4, substring 0.3). Tag terms earn only exact-name, tag-membership, or `name_partial` awards; they never earn `complexity.partial`.
8. Provider and model both named and both matching a row: 0.4 in total, replacing the two 0.3 awards.
9. Explicit provider or model names add score only; they do not filter out rows of other providers.
10. `best_score`, `tie`, and `notes` are fields on each query echo entry; tied rows also carry `tie: true`.
11. `orchestrate_check` `roles` is a sorted list of unique strings, with no `source_layer`.
12. Every inventory array in `orchestrate_check` is sorted by name; the example above is corrected.
13. A missing or unreadable file named by `PI_AGENT_ORCHESTRATION_PATH` is a problem; a missing root file is only `read: false`.
14. Add `extensions/agent-orchestration/check.ts` as the CLI behind the `check` action.
15. Register the extension in `package.json` `pi.extensions` and add one line to the root `README.md` extension list.

## Open points needing your confirmation

All settled; see Decisions made during ledger authoring. The text below is kept for history.

1. Directory form for supporting files: match existing skills (**[rec]**) rather than mixing `resources/` and `references/`.
2. Meaning of tags such as `sequential`: no built-in meaning, author-defined (**[rec]**).
3. Behaviour when requested children exceed a ceiling: wave batching without asking (**[rec]**).
4. Simple plural reduction for role lookup: drop trailing `s` only on an exact-match miss (**[rec]**).
5. Id handling across two tools in one request: optional echoed `label` (**[rec]**).
6. Whether `agent-orchestration check` validates `references/example.yaml` through the same gate (**[rec]** yes).

1. Cross-root deep merge field by field, higher priority wins per field (rather than first file found). Priority order highest first: workspace `./.agents` > Pi root `~/.pi/agent` > agent root `~/.agents/configs`. When `PI_AGENT_ORCHESTRATION_PATH` is set, that single file is the whole config and no root is read. Arrays are replaced, not concatenated; a file that fails to parse is refused. **Confirmed.**
2. Complexity layer beats the provider model definition for attributes, because your config comments say a model definition is a default "unless overridden in a strategy". **Confirmed.**
3. Role presence under a matched complexity is outside the scoring rubric; it only selects the entry.
4. No-signal queries keep the default-chain result at score 0 despite the threshold.
5. Query ids are positional (`q1`, `q2`) in request order; response order preserved.
6. Just recipe named `agent-orchestration` to match the extension directory.
7. Example config lives inside the skill folder as `resources/example.yaml`; no separate `configs/` entry.
8. One award per term, chosen by value (`max(award)` across the sources that term hits); no stacking. **Confirmed.**
9. Threshold lowered to 0.3 and read inclusively (`>=`). Ties are reported to the user rather than broken silently, so tied items stay visible for debugging the weights. **Confirmed.**
10. `-1` means unlimited. Effective parallel is one value per result item from the first defined layer in the fill order; there is no second cap to combine. **Confirmed.**
11. Test isolation stated explicitly: temp `HOME`, cleared `PI_AGENT_ORCHESTRATION_PATH` and `PI_LEDGER_PATH`, injected `{ cwd, home, env }`, and a scan for `just `, repo script names, and literal personal paths. **Confirmed.**
12. Fixture coverage extends beyond tag matching: provider-only, model-only, provider+model, complexity partial and exact names, each alone and combined with tags, plus the `name_partial` branch through `sonnet` against `claude-sonnet-5.5`. **Confirmed.**
13. Zero passing rows returns an empty result plus `best_score`, the highest score observed even though it is below the threshold, and the default-chain fallback noted, and the skill asks the user instead of guessing. **Confirmed.**
14. Scoring criteria configurable via top-level `scoring` block; deep merge over built-in defaults; original object kept as fallback for unspecified values. **Confirmed.**
15. Built-in weights object moved to `extensions/agent-orchestration/config.ts` and is the single fallback source for scoring. **Confirmed.**
16. Identity resolution: a term matching only a provider name selects the best-fitting model from the other query signals; with no tags to match, fall back to the provider default; when the provider has no default, report null/not found rather than invent a model. **Confirmed.**
17. A term is defined once: one whitespace-delimited token, lowercased, surrounding punctuation stripped, matched case-insensitive. The skill states how prose becomes these terms for tool input. **Confirmed.**
18. Test layers follow the testing skill: unit tests cover pure functions (merge, scoring, award choice per term, term normalisation, tie detection); integration-style contract tests exercise the loader and the tool output shape against temp-directory fixtures. Both run under the `agent-orchestration` group. **Confirmed.**
19. Skill-side checks go in `skills/agent-orchestration/skill.test.mjs`, run through the existing skills group, which discovers only `*.test.mjs`. **Confirmed.**
20. Live-session targets are out of scope for repository checks and verified manually by the user. **Confirmed.**
21. Fixture rows state their attribute values explicitly instead of leaving them to be read off the tag table, so the fill order is visible in the expected result. **Confirmed.**
22. Thinking vocabulary follows Pi's documented convention (`off, minimal, low, medium, high, xhigh, max`), not the narrower repo list, and does not add `none`. **Confirmed.**
23. `orchestrate_check` takes no arguments (`{}`), including no optional path override or detail level. **Confirmed.**
24. On validation failure the query tools refuse with the problem list; `orchestrate_check` reports it as `ok: false` plus `problems` instead of refusing. **Confirmed** (this supersedes the earlier "every tool refuses" wording in the Validation gate).
25. Role lookup normalises the role string like a query term (trim, lowercase) before comparing with the config key; skill guidance keeps role keys lowercase. An unmatched role falls back to the complexity defaults and `source_layer` names that layer. **Confirmed.**
26. When `.yaml` and `.yml` exist at the same root, `.yaml` wins and the other is ignored with a note. **Confirmed.**
27. `parallel` is a ceiling, not a requested count. **Confirmed.**
28. Skill files name all three tools, including `orchestrate_complexities`; the earlier omission was because that tool came later. **Confirmed.**
