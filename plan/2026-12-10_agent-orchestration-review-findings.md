# Agent orchestration: review findings and decisions

Review target: branch `orchestrator-skill`, committed range `main..HEAD` (merge-base `6e79320`), 28 files, about 5.5k added lines. Four fresh-context reviewers (claims audit, engine correctness, tests and validation, simplicity and doc-to-code agreement) looked at the work, then a second round of three reviewers (claim accuracy, design soundness, tests and process) checked this plan file itself. This file records what was found, what the user decided, and what to do. It does not change any code.

Line numbers below were checked against the code at the time of writing and drift as soon as code changes. Find the code by the name or text given, not only by the number.

## What already holds up

No work needs redoing here. Recorded so a later reader knows these were checked, not skipped.

- Tests run green in this environment: `agent-orchestration test` 119 pass, skills group 23 pass, `agent-orchestration check` passes, suite isolation 10 pass. No TypeScript compiler exists here, so nothing beyond runtime tests was checked.
- Every final commit named in the implementing report exists and its subject matches the claim. Commit subjects follow Conventional Commits.
- The one-award-per-term rule, the documented weights, thinking vocabulary, and range rules match `QUERY_SCORES` (`config.ts:12-28`) and `THINKING_VOCABULARY` (`config.ts:31`). The skill-file numbers are asserted equal to those constants by `skills/agent-orchestration/skill.test.mjs`.
- Non-string term guard, pre-coercion label guard, `.yml` roots, single-file mode through `PI_AGENT_ORCHESTRATION_PATH`, injected `{cwd, home, env}`, no live `~/.pi` or `~/.agents` read, no literal personal paths, no `just <recipe>` inside skill files, cross-references resolve, NOTICE entry not needed, fixture coverage table implemented, assertions exact rather than shape echoes.
- Test isolation holds: temporary directories, injected context, `PI_LEDGER_PATH` and `PI_AGENT_ORCHESTRATION_PATH` cleared in `load.test.ts:16-17`, `tools.test.ts:51-52`, `check.test.ts:92-93` and `check.test.ts:103-104`; no-home-lookup asserts at `load.test.ts:255-256` and `check.test.ts:283`; no `/home/` literal anywhere. `skill.test.mjs` covers frontmatter, name match, description length, no angle brackets, bundled paths, the Resources table, forbidden text, and constants equality.
- Just wiring matches the project recipe shape: both new recipes sit under `[group('test')]` (`justfile:74-77`).
- `extensions/agent-orchestration/resolve.test.ts` holds 14 cases; the reported "13" was a miscount. Nothing to fix.

## P0 — a result row can name a model that did not earn its score

Plain English: for a query that names a provider, the tool sometimes reports one entry's identity with another entry's score, or crashes.

What happens today:

1. Scoring runs over every model row. A row earns points from tags even when the query named a different provider, because Decision 9 of the original plan says explicit names add score and do not filter rows out.
2. Resolution then picks the provider and model to report. For a provider-only query it filters the passing candidates down to the named provider with strict equality against one resolved key (`config.ts:791`). The tools call `resolveProviderRow` with one passing row at a time (`config.ts:1063`). If that row belongs to another provider, nothing is left in the pool.
3. Resolution then falls back to the named provider's `defaults.model` and reports that, with the score of the row that did not belong.
4. When the named provider has no `defaults` block, the fallback reads `undefined.model` and throws `TypeError: Cannot read properties of undefined (reading 'model')` at `config.ts:715`. Both query tools turn that into an error reply.

Example config used for all three cases:

```yaml
providers:
  strata:
    models:
      s-one:
        tags: [fast]
    defaults:
      model: s-default
  strata-remote:
    models:
      r-one:
        tags: [cheap]
  github-copilot:
    models:
      c-fast:
        tags: [cheap, local]
```

- Case 1: query `{provider: "strata", tags: ["cheap", "local"]}` answers with a row scoring 0.4, which only `c-fast` earned, but it reports `providers.strata.defaults` as its source layer.
- Case 2: the same config without the `defaults` block throws the `TypeError` above.
- Case 3: `strata` and `strata-remote` both win the name award by the two-way contains rule, but the strict-equality check compares against one key, so the other provider's row is dropped and the fallback runs again.

Why this is a real defect: a model must stay with its provider. The code keeps pairs together inside one entry; the mismatch comes from an earlier step, where a row outside the named provider is allowed to answer at all.

Test gap: every provider-name case in `results.test.ts` uses candidates under the named provider. The both-names test (it starts at `results.test.ts:158`, with its assertions around `:154-173`) asserts the opposite of the rule decided below: a query naming provider `strata` expects a `github-copilot/beta` row with score 0.4. That test must be rewritten, see "Tests to change".

### Decided: bring back filtering, providers tool only

When a query names a provider, only rows whose provider matches may be returned. Matching is the existing two-way contains match on sanitized strings (`nameMatches`, `config.ts:529`). **Contains is the rule for every name match: providers, models, complexities and tags.** There is no "exact match first" step. So `strata` matches `strata` and `strata-remote` together, and `github-copilot` is filtered out.

"Names a provider" means the explicit `provider` field of the query item only. A tag term that happens to equal a provider name earns `name_partial` points as today and never filters.

Rules:

1. The provider group is every provider key that matches the `provider` field through `nameMatches`. The group is one pool. Do not use only the first key that `resolveKey` finds (`config.ts:685-691`, strict equality at `config.ts:791`). Group members must have at least one model defined. A provider with no models is not a group member and never answers.
2. Inside the group, score as today and pick the best row. Each row reports the provider and model pair of the entry it scored on, and its own source layer. Award values do not change; only the set of rows that may be returned changes. This is an exception to Decision 9.
3. Model ids: when only a model id is given, no filter. A model cannot be separated from its provider, so the row keeps its own pair. When both halves are named, the model must sit under a provider in the group.
4. Roles: exact match after normalisation only (`normalizeRole`, `config.ts:50`; compared at `config.ts:845`). Do not extend contains to role names. A role identifies an entry inside the selected complexity and is not a scoring target.
5. Complexities tool: no filter, selection stays on scoring (`bestCandidate(candidates)`, `config.ts:832`; the named lookup is only a fallback at `config.ts:828`). The reason for the difference is pairing: a provider and its model must stay together, while a complexity is judged by its tags too, and a name-only filter would make tags pointless for that tool. Keep the existing behaviour and its tests unchanged so the no-filter rule is asserted, not assumed.
6. `best_score`, ties, and the cap are computed over the group only, so reported numbers describe the provider that answered. A caller can therefore see a lower best score than the global one. Add a note on the result stating that rows outside the matched provider group were left out. State this plainly in the docs. A tie inside the group is reported as a tie, not picked silently.
7. The threshold is absolute. When no row in the group passes it, return the nothing-passed state: no row, plus the existing nothing-passed note. Do not answer through the group's default chain. A row below the threshold is never returned. Only a query with no signals keeps its default-chain answer, and its row reports the effective threshold as its score (decided later; the agent explicitly requests the default), not 0.
8. Never throw. With no default chain answering, a missing `defaults` block or a `defaults.model` that points outside the group cannot be reached from a nothing-passed query; the `undefined.model` crash at `config.ts:715` stays closed.
9. Put the grouping logic in one place inside the providers path. Do not build a shared helper across the two tools, since they differ by design.
10. Where to document the exception to Decision 9: write it once in `skills/agent-orchestration/resources/query-rules.md`, which a reader in another project sees. `extensions/agent-orchestration/README.md` links to that section and does not restate it. State there that the exception covers provider names only.

### Tests to add

- A cross-provider row is dropped when a provider is named (Case 1).
- `strata` and `strata-remote` both match; the highest-scoring row wins and keeps its own pair (Case 3). Include a short key such as `a` to show contains matching is applied as written.
- A tie inside the group is reported as a tie.
- Nothing passes: the nothing-passed state, no row, even when the group has defaults.
- Named provider with no `defaults` block and nothing passing gives the nothing-passed state without throwing (Case 2).
- `defaults.model` that points outside the group is never returned when nothing passes.
- No returned row ever scores below the threshold.
- A provider that has `defaults` but no models is not a group member.
- A tag term equal to a provider name does not filter.
- The complexities-tool tests stay unchanged.

### Tests to change

- Rewrite `results.test.ts` (the both-names case, `:154-173`) so it asserts that the `github-copilot` row is dropped.
- Update the comment at `score.test.ts:154` ("does not filter on a named provider") and the comment at `config.ts:786` on the providers path. The comments at `config.ts:824` and `config.ts:829` sit on the complexities resolver and stay true.

## P1 — a number where a table of numbers belongs

**What "table" means here.** Every weight in this config is a list of pairs, key then value. YAML calls that a mapping, JavaScript an object. A bare number where such a list belongs is a non-mapping value.

The intended shape:

```yaml
scoring:
  weights:
    provider:        # a table: award name -> number
      provider: 0.3
      model: 0.3
```

Two shapes that are not tables:

```yaml
# shape 1: a number where the awards table should be
scoring:
  weights:
    provider: 0.5

# shape 2: a number where the whole weights table should be
scoring:
  weights: 5
```

What happens today:

1. Validation walks only the contents of a table. It first asks "is this a table?" (`config.ts:345`) and, if not, skips without a message. Both shapes pass the gate: `checkValues` returns no problems, and `orchestrate_check` reports `ok: true`.
2. The merge copies the bad value and it replaces the built-in table for that group.
3. Shape 1: scoring reads one award, `weights.provider.provider`, from a number. That gives `undefined`, and adding `undefined` to a number gives `NaN`. This only happens when a query term equals a provider or model name, or a provider or model field is set. `NaN` is below the threshold, so every row is dropped and the note reads `q1: nothing passed, providers.acme.models.m-one scored NaN, which is below the inclusive threshold 0.3`.
4. Shape 2: `Object.entries(5)` does not throw (it returns `[]`). The throw comes from `termAward` and `fieldAward` (`config.ts:539-555`), which read `.provider` or `.shared.tags` from a number and get `undefined`, then read a property of `undefined`. So a config accepted by the checker breaks at query time.

This contradicts `skills/agent-orchestration/resources/config-format.md`, which says an invalid value is refused.

Fix: refuse these shapes at the gate. Decided: a value where a table belongs is an error everywhere in the config, not only in `scoring.weights`. See the next two sections.

## P1 — check every position against its own expected type

Decided: the config has a known structure and known data types. A file that does not follow them is an error, plain and simple. Nothing may be accepted quietly. Each refusal is a problem line naming the file and the dotted field path. Parse errors keep their line number as today; validation lines carry the field path, not a line number.

### Positions that expect a table today, all confirmed to pass with no problem line

| Position | Example written | What happens now |
| --- | --- | --- |
| top-level block | `providers: 5` | accepted, nothing to walk, no match later |
| provider entry | `providers.acme.models: 5` | accepted, silent |
| defaults block | `providers.acme.defaults: 5` | accepted, silent |
| model entry | `providers.acme.models.m: 5` | accepted, silent |
| complexity entry | `complexities.low: 5` | accepted, silent |
| role entry | `complexities.low.agents.worker: 5` | accepted, silent |
| weight group | `scoring.weights.provider: 0.5` | accepted, then scores as `NaN` |
| whole weights table | `scoring.weights: 5` | accepted, then throws at query time |

### Per-position type table

The implementer must write exact refusal wording and use it in the tests. Use the model-object check (`checkModelObject`, around `config.ts:296-304`) as the wording model.

| Position | Accepted type | Notes |
| --- | --- | --- |
| top-level blocks, provider entries, defaults blocks, model entries, complexity entries, role entries, weight groups, the weights table | mapping | refuse a number, string or list |
| `tags` | list of strings | a single value is refused; an element that is not a string is refused |
| `thinking` | one string from the vocabulary | refuse any non-string, including a list (`thinking: [high]`) and a number (`thinking: 1`); today `String(value)` at `config.ts:322` lets `[high]` through |
| `defaults.complexity` (top-level defaults only) | one string naming a complexity | refuse any non-string; today only the cross-reference pass checks it (around `config.ts:437`) |
| award values in a weight table, `threshold`, `result_cap`, `parallel` | number (`parallel` an integer) | already checked, keep |
| model references | see below | |

**The only string shorthand is `providers.<p>.defaults.model: <id>`** (`normalizeProviderShorthand`, `config.ts:154-170`), which becomes a `{provider, id}` map before the gate runs. Every other model position, including top-level `defaults.model`, a complexity default, and a role `model`, must already be a mapping with a provider and id. `validate.test.ts:101-102` asserts that a top-level `defaults.model` string is refused with "must be a mapping of provider and id". Existing tests that assert the one allowed shorthand stay green. Do not write tests for any other string shorthand.

Order of work inside this step: the type check runs on the normalised value (after shorthand normalisation), so `thinking` and the other positions are checked in their final form.

### Name positions: rule dropped

The proposal to refuse non-string entry names (a YAML key such as `5:`) is dropped. The parser stores keys as JavaScript object keys, which are always strings, so `5:` and `"5":` cannot be told apart after parsing. Refusing them would need quote tracking in the shared parser `lib/yaml.ts`, which would affect `feature-ledger` and `ui-capture`. Instead, add a short comment in the shared YAML parser stating this limitation: mapping keys are always strings, and the parser does not record whether a key was quoted. Mention the limitation in the config-format doc only if it is needed to explain why a numeric key is read as text.

### Tests to add

- One refusal case per row of the type table above, each asserting the exact problem line wording and the field path, and that `orchestrate_check` returns `ok: false`.
- List versus single value for `tags`, and a non-string element inside a list.
- `thinking: [high]` and `thinking: 1` refused; `defaults.complexity: [low]` refused.
- Allowed shapes still pass: `providers.<p>.defaults.model: s-default`, numeric awards, `threshold`, `result_cap`, `parallel`, `thinking: high`.
- Each new refusal test must be shown to fail on the code before the fix (red, then green).

### Docs to update once

In `skills/agent-orchestration/resources/config-format.md`: state that a value of the wrong shape or type is refused and names the field path, list the positions where a plain value is legitimate, and name the single allowed string shorthand. This needs the CHANGELOG entry already planned, because behaviour changes for files that parse quietly today.

## P1 — plan files are now tracked

The `.gitignore` hunk removed `/plan/*` and the ledger negation, so `plan/2026-12-10_agent-orchestration.md` is committed. `AGENTS.md` (the "Checks" section, around lines 93-97) still says `plan/` is gitignored except ledger files, that plan files are cleaned before a pull request opens, and that agents must not ask about an untracked or gitignored file under `plan/`. That last sentence would make a reviewer stay silent about a committed plan file.

Decided: update `AGENTS.md`, not the ignore rules. Rewrite that whole passage, not one line of it. New meaning: plan files may be committed during development; they must be removed before merging into main; that removal stays a manual user step raised during code review; there is no automated check. The reminder is written once, in `AGENTS.md`, and not repeated in skill files. Keep `ledger_check`'s note that it does not check other files in `plan/`.

## P1 — CHANGELOG has no entry for this work

`CHANGELOG.md` states that every notable change gets an entry naming observable behaviour, because consumers match problem wording against their own parsing. This branch changes observable behaviour in shared code: duplicate keys inside flow collections are refused (`lib/yaml.ts:187`), and scalar and flow errors gained a `bad line N:` prefix (`lib/yaml.ts:127-129`). Consumers are `extensions/feature-ledger/ledger.ts` and `extensions/ui-capture/spec.ts`. Valid inputs are unchanged, but a ledger or spec containing `{a: 1, a: 2}` used to parse last-wins and now fails. The new extension, its skill, and the two new test recipes have no entry.

Decided: add entries under Unreleased for the parser tightening, the new extension, the new skill, and the new recipes. Write them after the behaviour-changing steps below (type refusals, provider filtering, the unreadable-root warning), so they describe the final behaviour and use the exact refusal wording from the tests. Also update `AGENTS.md` with a note that every change must get a CHANGELOG entry. This `AGENTS.md` note is a separate edit from the plan-file wording above; do both in the same step.

## P1 — skill doc describes an absent root wrongly

`skills/agent-orchestration/resources/config-format.md` line 21 says an absent root file appears as "unreadable". The tool reports reason `file not present` (`config.ts:194`, `config.ts:206`), asserted in `load.test.ts:74` and `check.test.ts:154`. `extensions/agent-orchestration/README.md:58-59` apologises for the loose wording and leaves a broken line wrap around lines 58-60.

Decided: fix the sentence to name the actual reason strings (`file not present` for an absent root, `could not be read` for an unreadable one), and remove the apology paragraph and repair the wrap.

## Documentation gaps (all accepted)

- `config-format.md` lists top-level keys but not the per-level key sets. Model-entry keys and role-entry keys can only be learned from refusals (`ENTRY_KEYS`, `config.ts:260`). It also says `defaults` holds `model`, `thinking`, `parallel`, `complexity`, which is true only at the top level; provider and complexity defaults reject `complexity` (`DEFAULTS_KEYS`, `config.ts:253`). List the allowed keys per level.
- "Naming the field and its position" (`config-format.md`, around line 7) is misleading. Validation lines give the file plus a dotted field path; only parse errors carry a line number. Say "field path".
- `query-rules.md` defines terms but never says they go into each query's `tags` field. Say so.
- Resource reading: remove the single-resource-per-phase sentence from `skills/agent-orchestration/SKILL.md` (at `SKILL.md:22`). State that resources are read as needed. `SKILL.md` owns the rule; `resources/orchestrator-workflow.md` step 2 points at `SKILL.md` instead of restating it.
- Ceiling rule: each result row carries the ceiling for its own request item, keyed by that item's unique id, and reports the provider and model pair it matched. One row's ceiling never applies to another row. `SKILL.md:45-46` says "Two roles that resolve to the same provider and model share that one number", which contradicts that. Replace it with the approved wording: "Each result row reports the ceiling for its own request item. A row's value applies to that row only; never carry it to another row." The same sentence is repeated in `extensions/agent-orchestration/README.md:130-131`. Fix both. Dispatch belongs to the working project's skill, so this is wording only.
- `field_layers` appears in result rows and is documented in `extensions/agent-orchestration/README.md:86`, but the original plan's output shape omits it. Report-only.

## Code changes beyond the P0 and type checks (all accepted)

Small correctness changes:

1. Unreadable root: a root file that exists but cannot be read only sets a `reason`. Add a warning naming the file so queries do not score on a silent partial merge. Needs a test and changes the output shape for that case.
2. Atomic model rule by position, not key name. `fillMissing` tests `key !== MODEL_FIELD` (`config.ts:181`), so an entry actually named `model` (`providers.acme.models.model`, `complexities.low.agents.model`) is replaced whole instead of merged field by field. Identify reference positions by structure: the parent block is a `defaults` block or a role entry. There the pair replaces whole; everywhere else it merges field by field. One test per position, including an entry whose id is literally `model`. Existing shorthand tests stay green.
3. Make `QUERY_SCORES` immutable with `as const`, keep the clone already used, and drop the cast at `config.ts:348`. No behaviour change.
4. `gateFromLoad` (`config.ts:1133`) decides how to report a failure with `reason.startsWith("could not")`. Add a status field on `ConfigSource` and use it.
5. Remove the unused parameter in `loadNamedFile` (`config.ts:192`).

Larger cleanups:

6. One helper for `buildProviderResponse` and `buildComplexityResponse` (`config.ts:1034-1115`), which repeat about 30 lines; only signals, scorer and resolver differ. This is the only shared helper between the two tools. It must not hold the provider-group logic from the P0 section.
7. One take-the-largest helper for `termAward` and `complexityTermAward`.
8. Comments cite ledger item ids (`ao-results`, `ao-resolve`, `ao-config-validate`, `ao-query-tools`) and "the plan" in about fifteen places, including test headers. Those names dangle once plan files are removed. Name functions instead (`selectPassing`, `resolveProviderRow`, `checkValues`) and point at README sections.
9. `valueOnLine` (`lib/yaml.ts:129`, tested at `yaml.test.ts:111`) adds a line number unless the inner message already contains one. A quoted value such as `"see line 3"` is taken as an inner error, so that report loses its line number. Pass nesting state instead of testing the text.
10. Split the ~1260-line `config.ts` into loader, validate, score, and resolve parts.

## Deferred or ignored, with reasons

- **The 13 vs 14 test count.** Nothing to fix. Kept so nobody re-checks it.
- **Field-shape deviations in child replies** (missing fields, truncated long fields, runs with no reply text). Process noise in how workers reported results, not a defect in the extension. It would need a worker-contract change in the feature-ledger skill, which is separate work.
- **Repeated limitation lines across ledger rounds.** Harmless duplicate metadata.
- **Commit hash verification.** Closed: all named commits exist and match their claims.
- **Submission counts versus ledger fields.** Some rows show "1 + fix" while `failed_reviews` records 1, because a wording round is not a failed review.
- **Test pass counts** were not re-run by the plan reviewers; the numbers above come from the earlier review.
- **No typecheck ran.** There is no compiler in this environment. It is not a finding against this work, but see step 8 below.

## Plan of action

Ordered by what blocks merge. Each step names its target so an independent session can pick it up from this file alone. After each step run the validation list below. Before a step is called done, each new test must be shown to fail on the code from before the step, then pass.

1. **P0 provider filter.** Implement the rules under "Decided: bring back filtering" in `extensions/agent-orchestration/config.ts`. Add the tests listed under "Tests to add"; change the tests and comments listed under "Tests to change". Write the exception to Decision 9 once in `skills/agent-orchestration/resources/query-rules.md`; link to it from `extensions/agent-orchestration/README.md`.
2. **Type checks.** Implement the per-position type table. Add the tests and the docs listed in that section. Add the limitation comment in the shared YAML parser.
3. **Code corrections 1-5** (unreadable-root warning, atomic model rule by position, `as const`, `gateFromLoad` status field, unused parameter), each with its test.
4. **Doc fixes.** `config-format.md` line 21 reason strings; remove the apology and repair the wrap at `extensions/agent-orchestration/README.md:58-60`; the "Documentation gaps" list above (including both copies of the ceiling sentence and the resource-reading rule).
5. **CHANGELOG and AGENTS.md.** Write the CHANGELOG entries listed above, now that behaviour is final. Rewrite the plan-file passage in `AGENTS.md` and add the CHANGELOG-upkeep note.
6. **Cleanups 6-9** (response-builder helper, take-the-largest helper, comment cleanup, `valueOnLine` nesting state). Behaviour must not change.
7. **Module split (cleanup 10).** Do this last.
8. **Type check gate before step 7.** There is no compiler here, and step 7 is a large rename-heavy change guarded only by `node --test`. Before step 7, either run `tsc` where a compiler exists, or get the user's explicit sign-off to go without it.

Validation after each step: `agent-orchestration check`, `agent-orchestration test`, `skills`, `feature-ledger check`, and `test` (the whole suite), all through the just tools. The shared YAML parser is used by `feature-ledger` and `ui-capture`, so the full `test` run is required whenever `lib/yaml.ts` changes. Report results as pass counts and say plainly which parts could not be checked here.

## Decisions record (nothing here is open)

- Provider names, model names, complexity names and tags all use contains matching. No exact-match-first step.
- A provider group member must have at least one model. The threshold is absolute: nothing passing in the group gives the nothing-passed state, never a default-chain answer (supersedes the earlier default-chain and cross-provider not-found rules).
- Ties inside the matched group are reported, not picked silently. `best_score`, ties and the cap are computed over the group only.
- Name positions (numeric keys): rule dropped; limitation noted in the shared YAML parser.
- Only the one-step provider shorthand `defaults.model: <id>` is an allowed string reference.
- All code and doc items above are in scope. Order is steps 1-7. Work can be done in one pass, with the step 8 gate before the module split.
- Before opening the pull request, remove the plan Markdown files by hand, keeping the ledger file. This is a manual review-time step, not automated.
