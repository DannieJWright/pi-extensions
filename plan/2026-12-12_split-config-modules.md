# Split agent-orchestration config.ts into per-concern modules

Pure refactor. `extensions/agent-orchestration/config.ts` (1346 lines) holds every concern in one file while the
test suite already groups its imports by concern. The split follows those existing boundaries. No behaviour changes:
same outputs, same refusal wording, same scoring numbers, same fill order. Every defensive check stays exactly as
written, including the ones a tool call cannot reach. Nothing in `skills/agent-orchestration/` changes.

## Decisions taken during planning

1. Module boundaries mirror the eight concerns the tests already target, because each test file imports only the
   symbols belonging to its concern. That grouping is evidence the boundaries are real, so no regrouping is needed.
2. `config.ts` is deleted. All callers switch to the new paths. No re-export barrel, because a barrel adds
   indirection and leaves `load.test.mjs` scanning a file that no longer contains logic.
3. Each type stays with the module that produces it. Only types used across modules move to a named owner:
   `LoadContext` goes to `load.ts` (the loader owns its shape), `ProblemReporter` and `ConfigProblem` go to
   `validate.ts` (the gate owns them). No shared `types.ts`.
4. Defensive validation is not removed or changed. Diagrams keep their branches; they describe what the engine
   functions do internally, which stays accurate even when the tool pipeline cannot supply those inputs. This task
   does not touch diagrams or skill resources.
5. One commit, since nothing observable changes. Per AGENTS.md this needs no CHANGELOG entry: no behaviour is
   altered. If review prefers an entry anyway, put it under Changed as "internal layout only".

## Target files

All flat inside `extensions/agent-orchestration/`, matching how provider-rules splits `config.ts` and `recovery.ts`.

| New file | Contents moved out of `config.ts` | Existing test that covers it |
|---|---|---|
| `constants.ts` | `QUERY_SCORES`, `SCORE_GROUPS`, thinking vocabulary (`THINKING_VOCABULARY`) | `constants.test.mjs` |
| `terms.ts` | `MIN_TERM_LENGTH`, `normalizeTerm`, `normalizeRole`, `comparable`, `nameMatches`, `largestAward`, `normalizedTerms` | `terms.test.mjs` |
| `load.ts` | `LoadContext`, `LoadedFile`, `LoadResult`, root discovery, `ENV_PATH_NAME`, parse-and-read entry | `load.test.mjs` |
| `merge.ts` | `ParsedDocument`, `MergedConfig`, `SourceRoot`, `mergeDocuments`, `fieldOrigin` | `merge.test.mjs` |
| `validate.ts` | gate: `checkValues`, `checkCrossReferences`, `checkTags`, `requireMapping`, `ProblemReporter`, `ConfigProblem`, `effectiveScoring`, `gateFromLoad`, `checkConfig`, `checkConfigFile` | `validate.test.mjs` |
| `score.ts` | signal and row-signal types, `fieldAward`, `termAward`, `complexityFieldAward`, `complexityTermAward`, `scoreProviderRows`, `scoreComplexityRows` | `score.test.mjs` |
| `resolve.ts` | fill-layer types, `candidateIdentity`, `identityFromModelObject`, `entryIn`, `resolveKey`, `fillField`, `overrideLayer`, `lowerLayers`, `assembleRow`, `resolveProviderRow`, `resolveComplexityRow` | `resolve.test.mjs` |
| `results.ts` | label rules (`checkQueryLabels`), `hasNoSignals`, `passingInReportedOrder`, `selectPassing`, note builders (`nothingPassedNote`, `tieNote`, `defaultChainNote`), `reportedRow`, `reportedComplexityRow`, `outsideGroupNote`, `providerGroup`, `ResponseRules`, `buildResponse`, `reportEffectiveConfig`, both response builders, result/echo/response types | `results.test.mjs` |
| `check-report.ts` (new) | `buildCheckResponse` and its inventory helpers (`tagEntries`, sorted unique name lists). It stays out of `check.ts` so the CLI remains a thin edge. | `check.test.mjs` |

`index.ts` and `check.ts` keep their current role as edges: argument handling, schemas, tool registration, output
printing. They import from the new modules instead of `config.ts`. Argument-stage code (`requireStringLabels`,
`readQueries`, `callContext`) does not move.

## Dependency direction

Acyclic, one direction only:

```
constants -> terms -> load -> merge -> validate -> score -> resolve -> results -> check-report
```

Notes that matter for keeping it acyclic:

- `terms.ts` must not import `validate.ts`. The gate calls term normalisation through nothing; today the gate
  validates tag element types itself, which is fine because it does not call `normalizedTerms`.
- `effectiveScoring` stays in `validate.ts` even though `score.ts`, `results.ts` and `check-report.ts` use it, so
  the merged-values owner stays single. If moving it to `constants.ts` would create an import back into merge, do
  not do it.
- `resolve.ts` owns `entryIn` and `resolveKey`; `results.ts` uses them for `providerGroup`. That is allowed since
  results already depends on resolve.
- No module imports `index.ts` or `check.ts`.

Keep each file's header comment describing what it holds, in the style of the current `config.ts` header. Where a
comment states a cross-module fact ("the single fallback source for the weights", "element types belong to the tool
schema"), keep the claim and name the owning module instead of the old filename.

## Breakages to fix

1. `load.test.mjs:251-252` reads `./config.ts` as text to assert no direct `os.homedir()` or `process.env` use.
   Rewrite it to scan every module in the extension directory except the two edges, asserting the same rule per
   file. Keep the test's intent: only `index.ts` and `check.ts` may supply cwd, home and env at the edge.
2. `skills/agent-orchestration/skill.test.mjs` imports `QUERY_SCORES` and `THINKING_VOCABULARY` from
   `../../extensions/agent-orchestration/config.ts`. Point it at `constants.ts`. It asserts values, not prose, so
   the assertions themselves stay unchanged.
3. `README.md:9` says core logic stays in `config.ts`. Reword to list the modules by responsibility, following the
   provider-rules README pattern (`config.ts — parse, resolve, render, report`). Also re-check `README.md:41` and
   any other place naming `config.ts` as a single file before changing wording. Do not copy numbers or vocabularies
   into docs; links stay pointing at the skill resources.

Test files otherwise change only their import lines. Assertions, fixtures and expected strings stay identical.

## Verification

Run through the exposed just tools, not raw shell:

1. `just agent-orchestration check` (reference ledger path) — must pass unchanged.
2. `just agent-orchestration test` — all groups pass with the same counts as before the split.
3. `just skills` — the constants/vocabulary equality assertion still resolves against `constants.ts`.
4. `just test` full suite — exit 0, no group changed its result.

Confirm no behaviour drift by comparing a fixture run before and after: build the same response twice, once from
the pre-split tree and once after, and diff the JSON. Any difference means something moved that should not have.

## Out of scope

- Removing or narrowing defensive checks. They stay as they are.
- The flowcharts in `skills/agent-orchestration/resources/query-rules.md`, including which branches can be reached
  through a tool call versus inside the engine functions. If you later want the Branch view claim narrowed, that is
  a separate documentation task.
- Plan files under `plan/` are removed before merge by hand; this plan is reviewed like any other file and
  `ledger_check` does not cover it.
