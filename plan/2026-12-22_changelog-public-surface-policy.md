# Changelog public-surface policy: rewrite the rule, then prune the CHANGELOG

## Purpose

The CHANGELOG currently documents a lot of internal detail that no consumer of this package can act
on: function and module renames, this repository's own just recipes, and exact error-message wording.
This plan restates the changelog rule in plain terms, records the decisions already made, and lists
exactly which existing entries to keep, trim, or remove so a fresh reviewer can validate the result
against checkable criteria.

Two files state the changelog policy today and must change:

- `AGENTS.md`, section `## Changelog` (lines 99-104).
- `CHANGELOG.md`, the header paragraph (lines 1-6) plus every entry below it.

No other project doc states the policy. `extensions/provider-rules/README.md:33` only notes that the
CHANGELOG records a removal; that sentence stays accurate and is not touched.

## The rule (confirmed by the user)

The changelog is read by someone who **consumes** this package's public surfaces, not by someone who
imports our code. Nothing here is imported by users.

**Goes IN the changelog (public-facing changes):**

- Agent tool definition changes — **a new agent tool must be included in the changelog**, together with
  its observable behaviour. Tools whose accepted/refused actions change, and tool parameters, also belong.
  Examples: the `agent-orchestration` tools (new in this version), the `ledger_release_claim` addition,
  and `ledger_orchestrate` becoming read-only.
- Agent tool output-location changes. Example: a ui-capture output change.
- Consumer config file changes and renames. Examples: `provider-prompt-rules.jsonc` →
  `provider-rules.jsonc`; the permissions example tool-name changes; ledger and capture-spec validation.
- New error surfaces or changed error codes — a new way a consumer's file, call, or exit code is
  refused. The *fact* of the new refusal is documented; the literal message string is not.

**Stays OUT of the changelog:**

- Private information: internal imports, function renames, module moves, internal refactors.
  Examples: `parseConfig` → `parseProviderRules`/`parseRecipeFilter`, `defaultPaths` becoming a
  function, the `settings-lock.ts` move, `lib/agent-dir.ts`, `errorCode`, `toolSchema<Params>`,
  `checkParsed`, cause-plumbing on internal errors.
- Anything to do with this project's own just recipes. Examples: `just test`, `just typecheck`,
  `just agent-orchestration`, the `just-tools` recipe change, the single-action call-form change.
- Error message text — the exact wording of a message. The change is described; the string is quoted
  nowhere. (No dependency version numbers either, per the earlier rule.)

## Fact resolved: `controlSupervisor`

The user asked whether `controlSupervisor` was renamed or is a subagent config field. Verified against
the code, git history, and configs:

- **Not renamed.** It is still a function named `controlSupervisor`, exported from
  `extensions/ui-capture/server/server-control.ts:51`. Git history shows only file-level changes around
  it: the file moved `server-control.ts` → `server/server-control.ts` (commit `56456ed`), and a
  neighbouring fixture was renamed `server-supervisor.mjs` → `fixtures/legacy-supervisor.mjs`
  (commit `45afcd4`). The function name never changed.
- **Not a subagent config field.** No config schema declares a `supervisor` field. The only "supervisor"
  string in `configs/permissions.example.src.jsonc` is `contact_supervisor` (lines 300, 314, 319), a
  pi-subagents tool for messaging a parent session, unrelated to ui-capture.

Conclusion: `controlSupervisor` is an internal ui-capture function slated for sunset. It is private
information and comes **out** of the changelog.

## Resolved judgment calls

| # | Item | Decision |
|---|------|----------|
| 1 | Error-formatting entries (tool-name failure prefix, `Error: ` prefix removal, `bad line N:` prefix, internal cause-plumbing) | **Remove.** These are error message text, not new surfaces or codes. |
| 2 | `controlSupervisor` sunset | **Remove.** Internal function, no one imports it (fact above). Keep only the `provider-rules.jsonc` rename half of Upgrading #8. |
| 3 | Top-level-list ledger refusal | **Keep, remove the quoted wording.** A consumer ledger that is a top-level list is now refused — a consumer-config validation change. State the fact; drop `no ledger block`, `top level must be a mapping, found a list on line N`, `could not be parsed`, and the `parseYaml` type/return framing. |
| 4 | CLI exit codes (the "command line checks run only when started directly" entry) | **Keep trimmed.** Exit codes 0/1/2 are error codes and stay; drop the `lib/main-module.ts` / `isMainModule` internal naming and the "started for any file ending in check.ts" mechanism. |
| 5 | Shipped skills (`justfile-recipes`, `agent-orchestration`, `creating-skills` entries) | **Keep trimmed.** These are public artifacts this package ships, not this repo's just recipes. Keep what the skill does for its reader; drop internal repo mechanics and quoted error strings. |
| 6 | Peer dependencies (was open call A) | **Keep Upgrading #7** as a consumer-facing packaging fact (no version numbers). **Remove** the Changed entry's internal "because `lib/` and the extensions import it" rationale; the consumer-facing fact lives in Upgrading #7. |
| 7 | No-signal `agent-orchestration` score entry (was open call B) | **Keep, trim.** A new agent tool belongs in the changelog, so record its observable behaviour in one plain sentence; drop the quoted note string. |
| 8 | `creating-skills` quoting note + agent-orchestration frontmatter fix (was open call C) | Frontmatter fix: **keep one trimmed sentence** (a shipped skill that did not load now loads), no quoted string. `creating-skills` quoting-rule note: **remove** (a docs tweak). |

## Entry-by-entry disposition

Label: **KEEP** (as-is or trimmed), **REMOVE** (delete the entry), **REWRITE** (restate the public fact
without internal/quoted detail). Upgrading entries are summaries; matching Changed/Fixed entries are the
detail. Both copies of a kept change must stay consistent.

### Header (lines 1-6)

- **REWRITE.** Drop "Each entry names an observable behaviour, because problem wording is part of that
  behaviour: consumers match these lines against their own parsing, so they stay stable." Replace with a
  pointer to the rule: this file records public-facing changes only (tool definitions, output locations,
  consumer config changes, new error surfaces/codes); internal renames, this repo's just recipes, and
  error message text are not recorded.

### Upgrading

1. `ledger_orchestrate` no longer releases claims → **KEEP, trim.** Tool-definition change. Keep the fact
   (orchestrate is read-only, `list | next`; release is now `ledger_release_claim` with its parameters).
   Drop the quoted refusal string `ledger_orchestrate: action must be list, next`.
2. `git_r_*` refuses a `dir` outside the session working directory → **KEEP, trim.** Tool behaviour
   change. Keep the fact (`dir` must resolve inside the session working directory). Drop the quoted
   refusal string.
3. `git_r_*` failures start with the tool name → **REMOVE.** Error message text (call #1).
4. Permissions file needs new tool names (six ledger tools + `capture_*`/`orchestrate_*`) → **KEEP.**
   Consumer config change. No error text. Keep the six names and the regenerate step.
5. Wrapped error text lost its `Error: ` prefix → **REMOVE.** Error message text (call #1).
6. Top-level-list ledger fails with a new line → **KEEP, trim** (call #3). Consumer-config validation
   change. Keep the fact (a ledger whose top level is a list is now refused); drop both quoted strings.
7. New peer dependencies → **KEEP** (call #6). Consumer-facing packaging fact; no version numbers.
8. Scheduled for removal: `provider-prompt-rules.jsonc` rename **and** `controlSupervisor` → **REWRITE.**
   Keep the `provider-prompt-rules.jsonc` → `provider-rules.jsonc` rename (consumer config rename).
   Remove the `controlSupervisor` half (call #2, internal).
9. Moved or renamed code, for code that imports it → **REMOVE.** Internal imports and function renames
   (the canonical exclusion).

### Added

- The `justfile-recipes` skill → **KEEP, trim** (call #5). Public shipped skill. Keep what it gives a
  reader; drop "the recipe style used in this repository" internal framing and the resource path detail if
  it is only internal.
- The `agent-orchestration` extension (three read-only tools) → **KEEP, trim.** Tool-definition change
  (new public tools `orchestrate_providers`, `orchestrate_complexities`, `orchestrate_check`). Keep what
  they resolve and that they are read-only and never dispatch. Drop the example refusal string
  `<file>: providers.acme.models.m must be a mapping…` and deep scoring/merge mechanics.
- The `agent-orchestration` skill → **KEEP, trim** (call #5). Public shipped skill.
- The `resources/authoring-guide.md` resource for the agent-orchestration skill → **FOLD into the skill
  entry above.** It ships as part of the new public skill, so the skill entry's one clause covers it; do
  not give it a separate entry and drop the stage-by-stage authoring internals.
- The recipe `just agent-orchestration` with actions `check`/`test`, two groups in `just test` →
  **REMOVE.** This repo's own just recipes.
- A strict typecheck gate in the suite (`tsconfig.json`, `just typecheck`, `just test`) → **REMOVE.**
  This repo's own just recipes and internal test setup.
- Tool arguments reach their handlers typed (`toolSchema<Params>`, `lib/schema.ts`, cwd-guard tests) →
  **REMOVE.** Internal imports/refactor.
- A test-group coverage check (`tests/test-group-coverage.test.ts`, justfile) → **REMOVE.** Internal test
  infrastructure and this repo's just recipes.

### Changed

- **Breaking:** Wrapped errors no longer carry an `Error: ` prefix → **REMOVE.** Error message text (call #1).
- Shared helpers in `lib/` (`errorCode`, `lib/agent-dir.ts`) → **REMOVE.** Internal imports/refactor.
- The permission examples classify the `capture_*` and `orchestrate_*` tools → **KEEP, trim.** Consumer
  config change. Keep the classification fact (which modes allow/deny capture writers). Drop the internal
  guard file names (`extensions/ui-capture/tool-names.test.ts`) and `sample.expected.json` mechanics.
- `@earendil-works/pi-ai` also a peerDependency because `lib/` and the extensions import it → **REMOVE**
  (call #6: the internal "because … import it" rationale is private; the consumer-facing packaging fact
  is kept in Upgrading #7).
- The legacy `ui-capture` supervisor client has a sunset (`controlSupervisor`) → **REMOVE** (call #2, internal).
- **Breaking:** `git_r_*` refuse a `dir` outside the session working directory → **KEEP, trim.** Detail
  for Upgrading #2. Keep the behaviour fact and the symlink/`..` refusal; drop the quoted refusal string
  and the worktree-guidance-note sentence.
- **Breaking:** A `git_r_*` failure now names the tool → **REMOVE.** Error message text (call #1).
- **Breaking:** Releasing a claim is its own tool (`ledger_orchestrate` read-only, `ledger_release_claim`)
  → **KEEP, trim.** Detail for Upgrading #1. Tool-definition change. Keep the action sets and the new
  tool's parameters; drop the quoted refusal strings.
- The permissions generator resolves default file locations when it runs (`defaultPaths` now a function) →
  **REMOVE.** Internal function rename.
- **Breaking:** The permission examples name the feature-ledger tools → **KEEP, trim.** Consumer config
  change. Keep the fact (examples now name the six ledger tools; `tools+`/`mutationTools+` no longer carry
  `ledger_list`/`ledger_next`). Drop the internal guard file name and the generated-output/sample-baseline/
  fixture/probe mechanics.
- A no-signal `agent-orchestration` query reports the threshold as its score → **KEEP, trim** (call #7).
  A new agent tool belongs in the changelog, so record the behaviour in one plain sentence; drop the
  quoted note string.
- **Breaking:** The shared YAML parser rejects a top-level-list document → **KEEP, trim** (call #3). Detail
  for Upgrading #6. Keep the consumer-facing fact (a list-shaped ledger/spec is now refused); drop the
  `parseYaml` type/return framing and all quoted strings.
- The shared YAML parser keeps the line number for a quoted value that reads like a line reference
  (`bad line N:`) → **REMOVE.** Error message text (call #1).
- A duplicate key inside a flow collection is refused → **KEEP, trim.** This is a new refusal of a
  consumer ledger/capture-spec (a new error surface). Keep the fact; drop the quoted wording
  `duplicate key a on line N`.
- A scalar or flow error carries a `bad line N:` prefix → **REMOVE.** Error message text (call #1).
- The `creating-skills` skill states the quoting rule → **REMOVE** (call #8: a docs tweak inside a
  shipped skill, not a public-surface change).
- The `just-tools` recipe runs only the just-tools tests → **REMOVE.** This repo's own just recipes.
- The root README lists `extensions/cwd-guard/` and the skills → **REMOVE.** Internal doc/README churn,
  not a public surface change.
- The two errors `just_tools` re-throws now carry their cause → **REMOVE.** Internal cause-plumbing (call #1).
- Wrapped feature-ledger errors now carry their cause → **REMOVE.** Internal cause-plumbing (call #1).
- The feature-ledger validation gate changes (whitespace-only values, unknown keys, commits must be a
  string) → **KEEP, trim.** Consumer-config validation / new error surfaces for ledger files. Keep the
  facts (a blank-only value, an unknown key, or a non-string commit value is now refused); drop the quoted
  problem-line strings.
- A recipe with exactly one action now takes no `action` argument → **REMOVE.** This repo's own just recipes.

### Fixed

- ui-capture rejects a non-mapping `server.ready` when the spec is parsed → **KEEP, trim.** Consumer
  capture-spec config validation / new refusal. Keep the fact; drop the quoted string `server.ready must
  be a mapping`.
- ui-capture no longer hides unexpected errors while it checks for a current pair → **KEEP, trim.** Tool
  behaviour change (a capture run now fails instead of silently skipping). Keep the fact; drop quoted strings.
- provider-rules drops the old rules when a re-read fails → **KEEP, trim.** Consumer config reload
  behaviour + new error notification surface. Keep the fact (a failed re-read no longer keeps stale rules
  active; an error is reported); drop the quoted notification string.
- `just provider-rules check` sets its exit code instead of exiting → **REMOVE.** This repo's own just
  recipe, and the entry itself says "Exit codes are unchanged" (no error-code change).
- The legacy config name has a removal condition (`provider-prompt-rules.jsonc` still read until next
  minor) → **KEEP, trim.** Consumer config rename/sunset. Keep the fact (the old name still works until
  the next minor, then is removed); drop the quoted report note.
- **Breaking:** The shared YAML parser rejects a top-level-list document → see Changed above (**KEEP, trim**).
- `checkParsed` no longer changes its input → **REMOVE.** Internal function behaviour.
- The command line checks run only when started directly → **KEEP, trim** (call #4). Keep the exit-code
  facts (0 success, 1 input has problems, 2 usage/unexpected failure); drop `lib/main-module.ts` /
  `isMainModule` naming and the mechanism.
- `ledger_check` no longer reports a path it could not examine as missing → **KEEP, trim.** New error
  surfaces for ledger workspace/file checks. Keep the fact (an unreadable path is reported as an error,
  not as missing); drop the quoted problem-line strings.
- The `agent-orchestration` skill's frontmatter parses → **KEEP one trimmed sentence** (call #8). A
  shipped skill that did not load now loads. Drop the quoted `Nested mappings are not allowed…` string and
  the test-file detail.
- A `commits` value that is not a mapping no longer reads as its characters → **KEEP, trim.** Consumer
  ledger validation behaviour. Keep the fact; drop quoted strings.

### AGENTS.md `## Changelog` (lines 99-104)

- **REWRITE.** Current text: "Every change that alters observable behaviour gets an entry in
  `CHANGELOG.md` under Unreleased, in the same branch as the change. Name the behaviour and use the exact
  problem or refusal wording from the tests, because consumers match that text." This states the opposite
  of the new rule. Replace with: every **public-facing** change gets an entry under Unreleased in the same
  branch; list the four IN categories and the three OUT categories; remove the "use the exact problem or
  refusal wording … consumers match that text" sentence. Keep the existing "same branch" requirement.

## Acceptance criteria (for a fresh reviewer)

A reviewer validates the final `CHANGELOG.md` and `AGENTS.md` against these. Each is checkable by reading
the files; none requires conversation context.

1. **Policy stated in AGENTS.md.** `AGENTS.md` §Changelog lists the four IN categories (tool definitions,
   output locations, consumer config changes/renames, new error surfaces or error-code changes), states
   explicitly that **a new agent tool must be included** in the changelog, and lists the three OUT
   categories (internal imports/renames, this repo's just recipes, error message text). The old
   "consumers match that text" / "exact problem or refusal wording" sentence is gone.
2. **Policy stated in CHANGELOG header.** The header no longer claims entries quote stable problem wording
   for consumers' parsers; it points to the public-surface rule. No dependency version numbers anywhere.
3. **No internal renames/imports remain.** No entry documents `parseConfig`, `parseProviderRules`,
   `parseRecipeFilter`, `defaultPaths`, `settings-lock.ts`, `lib/agent-dir.ts`, `errorCode`,
   `toolSchema<Params>`, `lib/schema.ts`, `lib/main-module.ts`, `isMainModule`, `checkParsed`, or
   cause-plumbing on internal errors. (Grep each token; expect zero hits in the pruned CHANGELOG except
   where a token is part of a kept public fact, which there should be none.)
4. **No this-repo just recipes remain.** No entry's subject is a just recipe of this repository: `just
   test`, `just typecheck`, `just agent-orchestration`, the `just-tools` recipe change, the single-action
   call-form change, `just provider-rules check`. (Consumer-facing `just` usage is not affected, but none
   should remain.)
5. **No error message text remains as a subject.** No entry is *about* message wording: the `Error: `
   prefix, the `bad line N:` prefix, the tool-name failure prefix, or cause-plumbing. Kept entries may
   name a refusal condition but must not quote the literal message string. (Grep for backtick-quoted error
   strings from the removed entries; expect none.)
6. **`controlSupervisor` removed.** No entry mentions `controlSupervisor`, `server-control.ts`'s function
   as a changelog subject, or `legacy-supervisor.mjs` as a sunset item. The `provider-rules.jsonc`
   rename (a consumer config rename) **is** kept.
7. **Top-level-list ledger kept without quotes.** An entry states that a ledger whose top level is a list
   is now refused (consumer-config validation), with no quoted `no ledger block` / `top level must be a
   mapping…` / `could not be parsed` strings and no `parseYaml` type framing.
8. **Public tool-definition changes kept.** The changelog still records: `ledger_orchestrate` read-only +
   new `ledger_release_claim` (with its parameters); `git_r_*` `dir` refusal; the three
   `agent-orchestration` tools **and the new tool's observable behaviour** (including what a no-signal
   query reports); the permissions-example tool-name changes and capture/orchestrate classification.
   Quoted refusal strings trimmed.
9. **Consumer config changes kept.** The changelog still records: the `provider-rules.jsonc` rename and its
   removal condition; the permissions-example changes; the feature-ledger validation-gate refusals
   (blank-only values, unknown keys, non-string commits, non-mapping commits); the ui-capture
   `server.ready` and current-pair refusals; the duplicate-flow-key refusal. Quoted strings trimmed.
10. **Exit codes kept, mechanism dropped.** The check-CLI entry states exit codes 0/1/2 without naming
    `isMainModule`/`lib/main-module.ts`.
11. **Shipped skills kept, trimmed.** Entries for `justfile-recipes`, `agent-orchestration` (extension and
    skill) remain, describing what they do for a reader, without internal repo mechanics or quoted error
    strings.
12. **Structure preserved.** Keep-a-Changelog sections remain (Unreleased; Added/Changed/Fixed/Upgrading).
    Upgrading is renumbered with no gaps. Every `**Breaking**` mark corresponds to a change that is still
    present, and no Upgrading item references a Removed Changed/Fixed entry.
13. **No unrelated churn.** Only `AGENTS.md` §Changelog and `CHANGELOG.md` changed. No code, test,
    config, or other doc was modified to accomplish this.

## Verification commands

Run from the repository root. Expected results are stated.

- `grep -nE "parseConfig|parseProviderRules|parseRecipeFilter|defaultPaths|settings-lock|agent-dir|errorCode|toolSchema|main-module|isMainModule|checkParsed" CHANGELOG.md`
  → no matches (criterion 3).
- `grep -nE "just (test|typecheck|agent-orchestration|just-tools|provider-rules)" CHANGELOG.md`
  → no matches (criterion 4). Note: a kept entry may legitimately mention a *consumer's* `just`, but none
  of this repo's recipe names should appear.
- `grep -n "controlSupervisor" CHANGELOG.md` → no matches (criterion 6).
- `grep -nE "no ledger block|top level must be a mapping|could not be parsed|duplicate key a on line|bad line [0-9]|Error: EISDIR" CHANGELOG.md`
  → no matches (criteria 5 and 7).
- `grep -nE "\^[0-9]" CHANGELOG.md` → no matches (no version numbers, criterion 2).
- `grep -n "provider-rules.jsonc" CHANGELOG.md` → at least one match (the rename is kept, criterion 6).
- `grep -n "ledger_release_claim" CHANGELOG.md` → at least one match (criterion 8).
- Read `AGENTS.md` §Changelog and confirm criteria 1. Read the `CHANGELOG.md` header and confirm criterion 2.
- Confirm criterion 13 with `git status` / `git diff --stat`: only `AGENTS.md` and `CHANGELOG.md` changed.

## Out of scope

- No code, test, or config behaviour changes. This is documentation-only.
- The `extensions/provider-rules/README.md:33` sentence stays as-is.
- Plan files under `plan/` are not validated by these criteria; this plan file is removed before merge per
  the repository rule (manual step).