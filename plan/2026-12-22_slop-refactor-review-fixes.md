# Slop-refactor review fixes: clean CLI parse errors, README accuracy, CHANGELOG corrections

Branch: `slop-refactor` (worktree `/home/nhbody/git/pi-extensions/.worktrees/orchestrator-skill`).

## Background

Four parallel reviewers audited this branch's breaking changes against the code. All four returned
"Merge verdict: OK with notes". The findings below were triaged with the user, who set these rules for
the CHANGELOG:

- No project-specific just-recipe information in the CHANGELOG. (So the reviewers' P1 about marking the
  single-action recipe call-form change as Breaking is DROPPED. The existing Changed entry stays as it is;
  do not add an Upgrading item and do not delete the existing entry.)
- No internal-import details in the CHANGELOG. (DROPPED: adding `agent-orchestration` to the shared YAML
  parser header sentence.)
- No dependency version numbers anywhere in the CHANGELOG. (The reviewers' "state each peer range" fix is
  REPLACED by removing the version ranges already present.)

The code-level fix (check.ts) and the two CHANGELOG content fixes the user approved remain in scope.

## Work items

### A. `check.ts` CLI reports ledger parse failures as a clean line (code fix)

`extensions/feature-ledger/check.ts` reads the file with try/catch, but calls `parseLedger(text)` uncaught.
Since this branch, `parseLedger` (extensions/feature-ledger/model.ts, calls `parseYaml`) throws on malformed
YAML such as a top-level list (`top level must be a mapping, found a list on line N`). Before the branch the
same input produced the problem line `no ledger block` and exit 1; now the CLI crashes with a stack trace.
The tool path is unaffected (`runTool` catches); only the CLI is broken.

Fix: wrap the `parseLedger(text)` call in `run()` in try/catch and on error print
`feature-ledger check: <path>: <message>` (using the already-imported `errorMessage`) to stderr and return 1.
No other behaviour changes. Do not change `parseLedger`, `parseYaml`, or the tool path.

Acceptance criteria:
1. `node extensions/feature-ledger/check.ts <list-shaped-ledger-file>` exits 1 and prints exactly one clean
   line starting `feature-ledger check:` that contains the parse message (e.g. `top level must be a mapping,
   found a list on line N`). No stack trace, no uncaught exception.
2. Other malformed YAML (e.g. a `bad line N: ...` parse error) likewise prints a clean line and exits 1.
3. A valid ledger still prints `feature-ledger check: <path> parses (N features)` and exits 0.
4. A ledger that parses but has model problems still prints the path line plus indented problem lines and
   exits 1 (unchanged).
5. An unreadable file still prints the existing `cannot read` line and exits 1 (unchanged).
6. Regression test added. Find the existing test that exercises the check CLI (several test files reference
   `check.ts`; `extensions/feature-ledger/filesystem-check.test.ts` is one) and extend it, or add
   `extensions/feature-ledger/check.test.ts` if no suitable home exists. The test must assert the clean
   message and non-zero exit for a list-shaped ledger, and must not depend on user state.
7. `just feature-ledger check` (default reference example) still passes.

### B. just-tools README: Tests section matches the recipe

`extensions/just-tools/README.md`, "Tests" section, second paragraph currently says:
"The recipe runs the just-tools tests and the permission-mode merge tests."
The justfile recipe (justfile:109-131) now runs only `extensions/just-tools/*.test.ts`; the justfile comment
says "The permission-mode merge and generate tests belong to `just perm`, which owns them." The CHANGELOG
Changed entry says the same.

Fix: reword the sentence so it says the recipe runs the just-tools tests, and the permission-mode merge and
generate tests belong to `just perm`. Keep the rest of the paragraph (temporary justfiles, `just` on PATH,
installed Pi release, manual verification note) unchanged.

Acceptance criteria:
1. The README Tests section no longer claims the recipe runs permission-mode merge tests.
2. Wording is consistent with the justfile comment and the CHANGELOG entry.
3. No other README content changes.

### C. CHANGELOG: subagents fragments list six tool names, not five

CHANGELOG.md line ~149 (Changed section, permission examples entry): "The subagents fragments list those five
names, so `tools+` and `mutationTools+` no longer carry `ledger_list` or `ledger_next`."
But `configs/permissions.example.src.jsonc` `ledgerTools` fragment (line 292) lists six names in `tools+`:
`ledger_check`, `ledger_get_feature`, `ledger_orchestrate`, `ledger_work`, `ledger_review`,
`ledger_release_claim`.

Fix: reword so the sentence matches the config — e.g. "The subagents fragments list those five names plus
`ledger_release_claim`, so ..." or "list the six feature-ledger tool names, so ...". Keep the rest of the
entry unchanged.

Acceptance criteria:
1. The sentence no longer says "those five names" while the config lists six.
2. The claim about `tools+`/`mutationTools+` not carrying `ledger_list`/`ledger_next` stays (still true).
3. No other CHANGELOG content changes in that entry.

### D. CHANGELOG: remove dependency version numbers

User rule: no dependency version numbers in the CHANGELOG. Three occurrences today:
1. Line ~35-36 (Upgrading item 7): "... `@earendil-works/pi-ai`\n    (`^1.5.2`) are declared as
   peerDependencies." — remove the `(^1.5.2)` range; keep the item otherwise intact.
2. Line ~111 (Changed): "- `@earendil-works/pi-ai` is now also declared as a peerDependency (`^1.5.2`)
   because ..." — remove `(^1.5.2)`.
3. Line ~113 (same entry): "... is declared as a devDependency (`^1.10.0`)." — remove `(^1.10.0)`.

Acceptance criteria:
1. `grep -n '\^[0-9]' CHANGELOG.md` returns no matches.
2. Item 7 and the peerDependency entry still read as correct, complete sentences after the removals.
3. No other CHANGELOG content changes.

## Out of scope (decided)

- Adding an Upgrading item or Breaking marker for the just-recipe call-form change (user: no just-recipe
  info in the CHANGELOG; existing entry untouched).
- Adding `agent-orchestration` to the shared YAML parser header sentence (internal import detail).
- Restating peer dependency version ranges (replaced by removal, item D).
- Rewording Upgrading item 3 (git failure prefix scope) — deferred as marginal.
- The disproved AGENTS.md finding — no action.

## Validation

Run through the just tools (not raw shell):
- `just feature-ledger check` — must pass.
- `just test` — all groups must pass (includes typecheck, feature-ledger tests with the new regression
  test, and the suite isolation guard).

## Commits

Two commits, Conventional Commits per AGENTS.md:
1. `fix(feature-ledger): report CLI parse failures as clean check lines` — work item A (check.ts + test).
2. `docs: correct tool-name count, drop dependency versions, fix just-tools readme` — work items B, C, D
   (no scope: cross-cutting docs).

Do not create or update any ledger file. Do not touch plan/ beyond this file.

## Workflow

1. Worker subagent (fresh context, strata/qwen4-35b-a35b-balanced) implements A–D, runs validation,
   commits, and reports per-item acceptance status with evidence.
2. Reviewer subagent (fresh context, same model, read-only) reviews the resulting diff against these
   acceptance criteria and reports findings with file:line evidence and a merge verdict.
3. Supervisor (main session) synthesizes and reports to the user.
