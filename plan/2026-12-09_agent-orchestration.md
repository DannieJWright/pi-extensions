# Agent orchestration: extension + skill

## Goal

Help a primary agent choose which subagent to dispatch and with what provider, model id, thinking level, and parallel cap, from a user-authored YAML config. The tool resolves values; the orchestrating agent dispatches through its own subagent tooling. This removes guessing by the orchestrator and reduces the effort the user spends naming models.

Ownership split: this work owns **model/thinking/parallel selection**. Subagent dispatch mechanics stay with whatever subagent skill the working project has. SKILL.md states the split and does not restate dispatch rules.

## Deliverables

| Path | Contents |
|---|---|
| `extensions/agent-orchestration/config.ts` | Config loading, multi-root merge, validation gate, scoring, resolution. Testable without a Pi session, like `lib/yaml.ts` consumers today. |
| `extensions/agent-orchestration/index.ts` | Three tools: `orchestrate_providers`, `orchestrate_complexities`, `orchestrate_check`. |
| `extensions/agent-orchestration/*.test.ts` | Gate, merge, fill-order, scoring, threshold/cap, tie-break, tool-shape tests against fixtures in temporary directories. |
| `extensions/agent-orchestration/README.md` | Human and CI reference: commands, contract, safety notes. |
| `skills/agent-orchestration/SKILL.md` | Router only: frontmatter, Resources table, route choice, ambiguity rule, parallel-cap rule. |
| `skills/agent-orchestration/resources/config-format.md` | Schema and layer precedence — the single source for those rules. |
| `skills/agent-orchestration/resources/query-rules.md` | Scoring weights, threshold, cap, tie-break, unresolved reporting. Single source for scoring. |
| `skills/agent-orchestration/references/orchestrator-workflow.md` | Steps: read available subagent skills → extract signals per role → build queries → read results → dispatch respecting caps. |
| `skills/agent-orchestration/references/example.yaml` | Worked example config bundled inside the skill folder (self-contained). |
| `justfile` | New `[group('test')]` recipe `agent-orchestration check` / `... test`, added as one group line under the isolation guard. |

No `subagents/` directory. A skill file names no command defined in this repository; it names tools (`orchestrate_providers`, `orchestrate_check`) and defers to the working project's recipes.

## Config file

Roots checked in ascending priority, `.yaml` or `.yml` accepted at every root:

1. `./.agents/agent-orchestration.yaml` (workspace)
2. `~/.pi/agent/agent-orchestration.yaml` (Pi root)
3. `~/.agents/configs/agent-orchestration.yaml` (agent root)

Path resolution order: explicit `path` argument, then `PI_AGENT_ORCHESTRATION_PATH`, then the three roots. Relative paths resolve from the session root. Multiple existing files are deep-merged field by field; a higher-priority root wins per field, so a workspace file can override one line without copying the whole config.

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
  <provider>:
    tags: [local, sequential]      # optional list of strings
    defaults:                      # optional
      model: <model_id>            # shorthand allowed where the provider is known
      thinking: medium
      parallel: 1
    models:
      <model_id>:                  # model id is the key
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

Thinking vocabulary: `off, none, low, minimal, medium, high, xhigh, max`.

Validation gate, same shape as feature-ledger: one entry point shared by all three tools — resolve path, read once, check parsed values. Every tool refuses a file with problems. Problem lines name the field and its position (`complexities.low-local.agents.worker.thinking must be one of ...`). Unknown top-level and block keys are refused. Only `orchestrate_check` reports filesystem findings. No test reads live `~/.pi` or `~/.agents`.

## Attribute fill order

Undefined optionals fall back to the closest defined layer. For each field (model identity, thinking, parallel):

1. explicit override in the query itself
2. `complexities.<selected>.agents.<role>`
3. `complexities.<selected>.defaults`
4. `providers.<resolved-provider>.models.<resolved-model>`
5. `providers.<resolved-provider>.defaults`
6. top-level `defaults`
7. nothing → reported as null with an unresolved note; the agent uses Pi's own default

A named input fixes identity first, then attributes fill from this chain. Nothing is invented. There is no cross-tool borrowing: the complexity tool follows only its own layers.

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
- Deterministic stages decide only *whether* a term hits a source, not which award it takes. No fuzzy spelling correction.
- **One contribution per term.** Each query term earns exactly one award: the highest-value award among the sources it hits. Values are ordered by size, so there is no separate stage tie-break — `max(award)` is the rule:
  1. exact equality with an item name — complexity 0.4, provider/model 0.3
  2. membership in that item's tag list — 0.2
  3. substring against an item name (`name.contains(term) || term.contains(name)`) — 0.1
  A term that hits both a tag list and a name takes 0.2, never 0.3. Consequences worth stating: `shared.name_partial` can only fire for a term that is *not* a member of any tag list, and on its own it can never reach the threshold — it reorders rows that already pass.
- A scored unit is a model row for the providers tool. Its signals come from the model entry itself, then from its parent provider as a fallback when the model defines nothing. For the complexities tool the scored unit is a complexity entry, resolved through its role lookup afterwards.
- Role presence does **not** score. It selects which entry inside a matched complexity is used (`agents.<role>`, else the complexity defaults). Unknown roles resolve anyway through the fill order.
- Rows below `score_threshold` are dropped; the comparison is inclusive (`>=`). Default 0.3, chosen so a single explicit name signal still passes. `result_cap` limits rows per query (default 3), ordered by score. Ties break by config declaration order, then alphabetically by provider then model id, so results are stable and assertable.
- Exception: a query with no signals at all keeps the default-chain result regardless of threshold, reported with score 0. Otherwise "nothing specified" would return nothing.
- Explicit names beat tag scoring when present; tags refine attributes only.

### Where your outline differs from earlier discussion

Recorded so nothing drifts back into the implementation:

- **Partial and exact are one weight for provider/model signals.** Your table gives 0.3 whether the name is matched partially or exactly. That supersedes my earlier tiered proposal (`exact single name = 0.8`, `substring hit = 0.5`). The two-stage matching rule stays only to decide *whether* a signal hits, not to award different points. Only complexity names distinguish partial (0.3) from exact (0.4).
- **Name contributions apply to provider, model, and complexity names alike** (`shared.name_partial`, +0.1). Under best-per-term this fires only when a term matches a name but is not a member of any tag list, so none of the four simulations exercise it. Add a fixture where a term is a name substring and not a tag (for example `sonnet` against `claude-sonnet-5.5`) so the branch is actually tested.
- **No stacking.** A term takes one award, the largest it qualifies for. The earlier note allowing +0.2 plus +0.1 on the same word is retired; the simulation totals below reflect the single-award rule.
- **Parent tags contribute only as a fallback.** A model row scores from its own tags first; the parent provider's tags are consulted only for terms the model entry does not carry. Because each term is awarded once, the two readings give identical totals whenever both lists hold the same term — the difference appears only when the model defines nothing. Simulation A now shows that case.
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
- Row: `{ queryId: "q2", role: "worker", provider: "strata", model: "qwen3.8-flash-next", thinking: "medium", parallel: 1, score: 0.4 }`

**Simulation C — reviewer through `orchestrate_providers`.** Query `{ queries: [{ tags: ["remote", "low", "cheap", "dumb"] }] }`.
- Model `claude-sonnet-5.5`: four terms are members of its tags -> +0.8. The parent provider's `remote` adds nothing because that term was already awarded once.
- Total **0.8**, above the threshold. Single candidate. The clamp at 1.0 is never reached under one-award-per-term.
- Row: `{ queryId: "q3", provider: "github-copilot", model: "claude-sonnet-5.5", thinking: "high", parallel: -1, score: 1.0 }`

**Simulation D — reviewer through `orchestrate_complexities`.** Query `{ queries: [{ role: "reviewer", tags: ["remote", "low", "cheap", "dumb"] }] }`.
- Tag awards on `remote-low`: four terms as members of its tags -> +0.8. `name_partial` would apply to `remote` and `low`, but both already took their single award from tag membership, so it adds nothing.
- Role presence adds nothing.
- Total **0.8**, above the threshold. Single candidate.
- Row: `{ queryId: "q4", role: "reviewer", provider: "github-copilot", model: "claude-sonnet-5.5", thinking: "high", parallel: -1, score: 1.0 }`

Combined picture:

| Query | Tool | Role | Tags from prose | Top candidate | Score |
|---|---|---|---|---|---|
| q1 | providers | worker | cheap, local | strata/qwen3.8-flash-next | 0.4 |
| q2 | complexities | worker | cheap, local | low-local / strata/qwen3.8-flash-next | 0.4 |
| q3 | providers | reviewer | remote, low, cheap, dumb | github-copilot/claude-sonnet-5.5 | 0.8 |
| q4 | complexities | reviewer | remote, low, cheap, dumb | remote-low / github-copilot/claude-sonnet-5.5 | 0.8 |

All four pass the inclusive threshold and stay inside the cap. Each query resolves on its own signals with no cross-tool borrowing. Effective parallel is one value per result item — the highest-priority layer that defines it for that model or role, with -1 read as unlimited. The orchestrator dispatches using that single effective value; there is no combining of two caps.

## Scoring configuration

Users may override the scoring criteria through a top-level `scoring` block in the consumer config file. The original weights object remains the fallback default, so existing configs keep working unchanged.

Merge semantics: deep merge of `scoring.weights` over the built-in defaults; any key absent from user input takes the constant default. Validation: each weight must be a number in (0, 1]; threshold in (0, 1); cap an integer ≥ 1. Unknown weight keys are refused with a problem line naming the field and position, matching existing unknown-key handling.

### Scoring configuration decisions

- Deep merge: user `scoring.weights` over built-in defaults; missing keys use the constant.
- The built-in weights object lives in `extensions/agent-orchestration/config.ts` and is the single fallback source.
- Users tune criteria directly; the original object remains the fallback for unspecified values.

## Tool contracts

### `orchestrate_providers`

Input: `{ queries: [ { provider?, model?, tags?, thinking?, parallel? } ] }`. Arrays required. At least one signal, or the default path applies.

Output: query echo with deterministic positional ids in request order, plus rows keyed by `queryId`:

```jsonc
{
  "queries": [{ "id": "q1", "provider": null, "tags": ["local"] }],
  "effective_config": { "score_threshold": 0.3, "result_cap": 3 },
  "results": [
    { "queryId": "q1", "provider": "strata", "model": "qwen3.8-flash-next",
      "thinking": "medium", "parallel": 1, "score": 0.4, "truncated": false }
  ]
}
```

Effective values come from the layers for that specific model: one `parallel` value per row, taken from the first defined layer in the fill order (-1 means unlimited). Report which layer supplied it when a query override changed the value.

### `orchestrate_complexities`

Input: `{ queries: [ { role, tags?, thinking?, parallel? } ] }`. Same output shape, with `role` echoed instead of provider/model fields. The agent makes no decision; it uses whatever maps to its query id for its role.

Both tools resolve only. Neither dispatches, tracks live children, or enforces caps at runtime.

### `orchestrate_check`

Read-only. Validates the config and returns the flat inventory: names, tags, roles, effective defaults, configured threshold and cap. Called only when the user asks what is available, or after a query returns nothing — never in the normal path.

## Skill behavior

Routing rule in SKILL.md:

- user names a provider or model → `orchestrate_providers`
- user describes the character of the work (cost, size, thinking depth, local/remote) → `orchestrate_complexities`
- nothing specified → `orchestrate_complexities` with just the role, which lands on the default chain

Steps in `references/orchestrator-workflow.md`: first invoke any subagent skill available to the agent so it knows which roles and tools it actually has (no package named); then extract signals per role from the user's phrasing, build one batched call, read results, respect parallel caps, dispatch. Ambiguity: take the top-scoring row silently when the user gave a specific instruction; ask when the phrasing left the choice open and more than one row passes the threshold, presenting options labeled with scores and offering defaults as an option. When no row passes, return an empty result with the default-chain fallback noted, and let the skill ask the user rather than guess.

Frontmatter description states what it does and when to use it, with trigger phrases such as "which model should this subagent use", "use the local strata provider", "cheap remote worker and high-thinking local reviewers". Negative triggers: not used for plain delegation when the user already named the model, and not used for task lists unrelated to subagent selection.

## Tests and success criteria

Repository checks (must pass): frontmatter parses and `name` matches the folder; every bundled path referenced from SKILL.md resolves from the skill root; scoring weights, threshold, cap, tie-break, cross-file merge, fill order, shorthand normalization, invalid values, `.yml` roots, env-var precedence, arrays-only input, and the no-signal exception asserted against fixtures written in temporary directories; isolation regression test that no fixture reads live state. Wired into `just test` as its own group.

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

Isolation must be explicit, not implied: tests set `HOME` to a temp directory, delete `PI_AGENT_ORCHESTRATION_PATH` and `PI_LEDGER_PATH` before each case, and the loader takes injected `{ cwd, home, env }` rather than reading `os.homedir()`. Fixtures for the Pi root sit under that temp home, outside the test suite's guard home. Add a scan over every file under `skills/agent-orchestration/` for `just `, repository script names, and literal personal paths such as `/home/<name>`, including `references/example.yaml`. If a test later imports package code from the Pi install, it skips when that package is absent instead of failing.

Live-session targets (not measurable from the repository, recorded as such): resolves a dispatch plan in one tool call per batch with no guessed models; zero failed tool calls per run; consistent complexity choice across repeat runs; no user correction needed when they specify nothing; trigger tests on the phrases above. The with-and-without comparison cannot be observed by a test, so it is reported as out of scope rather than claimed as passing.

## Decisions carried forward from recommendations — correct any of these

1. Cross-root deep merge field by field, higher priority wins per field (rather than first file found). **Confirmed.**
2. Complexity layer beats the provider model definition for attributes, because your config comments say a model definition is a default "unless overridden in a strategy". **Confirmed.**
3. Role presence under a matched complexity is outside the scoring rubric; it only selects the entry.
4. No-signal queries keep the default-chain result at score 0 despite the threshold.
5. Query ids are positional (`q1`, `q2`) in request order; response order preserved.
6. Just recipe named `agent-orchestration` to match the extension directory.
7. Example config lives inside the skill folder as `references/example.yaml`; no separate `configs/` entry.
8. One award per term, chosen by value (`max(award)` across the sources that term hits); no stacking. **Confirmed.**
9. Threshold lowered to 0.3 and read inclusively (`>=`). **Confirmed.**
10. `-1` means unlimited. Effective parallel is one value per result item from the first defined layer in the fill order; there is no second cap to combine. **Confirmed.**
11. Test isolation stated explicitly: temp `HOME`, cleared `PI_AGENT_ORCHESTRATION_PATH` and `PI_LEDGER_PATH`, injected `{ cwd, home, env }`, and a scan for `just `, repo script names, and literal personal paths. **Confirmed.**
12. Fixture coverage extends beyond tag matching: provider-only, model-only, provider+model, complexity partial and exact names, each alone and combined with tags, plus the `name_partial` branch through `sonnet` against `claude-sonnet-5.5`. **Confirmed.**
13. Zero passing rows returns an empty result with the default-chain fallback noted, and the skill asks the user instead of guessing. **Confirmed.**
14. Scoring criteria configurable via top-level `scoring` block; deep merge over built-in defaults; original object kept as fallback for unspecified values. **Confirmed.**
15. Built-in weights object moved to `extensions/agent-orchestration/config.ts` and is the single fallback source for scoring. **Confirmed.**
