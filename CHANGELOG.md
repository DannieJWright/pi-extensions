# Changelog

All notable changes to this project are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). No release tags exist yet, so entries
accumulate under Unreleased. This file records public-facing changes only: agent tool definitions and
their observable behaviour, agent tool output locations, consumer config file changes and renames, and
new error surfaces or changed error codes. Internal imports, function renames, module moves and
internal refactors, this repository's own just recipes, and error message text are not recorded.

## [Unreleased]

### Upgrading

These changes can break an existing setup. Each item says what changed and what to do. The matching
entries below are marked **Breaking**.

1. **`ledger_orchestrate` no longer releases claims.** Before: `ledger_orchestrate` with
   `action: release`. Now: `ledger_orchestrate` is read-only and refuses the release action. Do this:
   call `ledger_release_claim` with `id` and an optional `path`. Update any
   prompt, skill copy or script that releases through `ledger_orchestrate`.
2. **`git_r_*` refuses a `dir` outside the session working directory.** Before: `dir` accepted any
   readable directory. Now: `dir` must resolve to the session working directory or a directory below
   it. Do this: run the Git inspection from a session whose working directory contains the
   repository, or open a session in that repository.
3. **Your own permissions file needs new tool names.** Before: the example named `ledger_list` and `ledger_next`.
   Now: it names `ledger_check`, `ledger_get_feature`, `ledger_orchestrate`, `ledger_work`, `ledger_review` and
   `ledger_release_claim`, and classifies `capture_*` and `orchestrate_*`. The example is not copied into your
   file for you. Do this: compare your permissions source with `configs/permissions.example.src.jsonc` and
   add the missing tools, then regenerate. A tool with no entry falls to your `"*"` rule, which is `ask` in
   the example.
4. **A ledger file whose top level is a list is now refused.** Do this: fix the ledger so its top
   level is a mapping.
5. **New peer dependencies.** `@earendil-works/pi-coding-agent`, `typebox` and `@earendil-works/pi-ai` are
   declared as peerDependencies. Do this: make sure the host provides them.
6. **Scheduled for removal at the next minor release.** The legacy config name
   `provider-prompt-rules.jsonc`. Do this: rename it to `provider-rules.jsonc`.
7. **The `capture_*` and `ledger_*` tools are now deferred.** Before: these tools were declared to the
   model at session start and available for direct use. Now: they use `exposure: "deferred"`, so they
   are not declared unless explicitly activated. Do this: add the required tool names to your
   permissions config (e.g., `capture_server`, `capture_run`, `capture_check`, `ledger_get_feature`,
   etc.) and ensure `tool_search` is enabled, or activate them in `defaultTools`. The example
   permissions file at `configs/permissions.example.src.jsonc` now classifies these tools for deferred
   availability.

### Added

- The `effective-communications` skill. It sets plain-language writing rules for text a person reads,
  and a format for questions and decisions: numbered questions, lettered options, and a marked
  recommendation.
- The `justfile-recipes` skill. It guides an agent in another project to write a justfile's recipes in
  one consistent shape: one recipe per group of related operations with a validated action argument,
  long-option flags with defaults, pass-through arguments after `--`, groups with one-line doc
  comments, and a default recipe that lists all recipes.
- The `agent-orchestration` extension. Three read-only tools resolve which provider, model id,
  thinking level and parallel ceiling a subagent should use from a user-authored YAML config:
  `orchestrate_providers`, `orchestrate_complexities` and `orchestrate_check`. They never dispatch.
  Human and CI reference: `extensions/agent-orchestration/README.md`.
- The `agent-orchestration` skill. It tells an agent in another project when to call these tools, how
  to build queries and how to report results. Its resources include an authoring guide that walks the
  user through writing or editing a consumer config file in ordered stages.
- The `verify` action on `ledger_work`. It runs the item's effective validation scripts for a claimed
  in-progress item and, on a pass, records the pass in the assignment; on a failure it clears any
  earlier pass, keeps the claim, and reports the failing script, exit code and log path. The tool
  description now explains the worker flow: start, then verify, then submit.
- The `agent-profiles` extension. Four read-only tools resolve agent profiles from YAML files:
  `agent_profile_get` returns a full profile with its custom skill content; `agent_profile_list`
  lists all profiles with roles and when-to-use hints; `agent_profile_search` returns ranked keyword
  matches with scores; `agent_profile_validate` reports parse and schema problems for profile files.
  All are read-only and never dispatch work. Human and CI reference:
  `extensions/agent-profiles/README.md`.

### Changed

- **Breaking:** **The `capture_*` and `ledger_*` tools are now deferred.** Before: these tools were
  declared to the model at session start and available for direct use. Now: they use `exposure:
  "deferred"`, so they are not declared unless explicitly activated by `tool_search` or configured in
  `defaultTools`. Consumers relying on direct availability should add the required tool names to their
  permissions config (e.g., `capture_server`, `capture_run`, `capture_check`, `ledger_get_feature`,
  etc.) and ensure `tool_search` is enabled. The example permissions file at
  `configs/permissions.example.src.jsonc` now classifies these tools for deferred availability.
- **The permission examples classify the `capture_*` and `orchestrate_*` tools.** The common fragment
  allows the three `orchestrate_*` tools in every mode, because they only read a config. The `capture_*`
  tools launch a browser and write capture evidence, so Plan (and Plan (local)) denies them, Build (and
  its local and yolo variants) allows them, and Default still asks through the `"*": "ask"` entry.
- **Breaking:** **The `git_r_*` tools refuse a `dir` outside the session working directory.** `dir` used
  to accept any readable directory, which let a mode whose `external_directory` is `deny` still inspect
  other repositories. `dir` now has to resolve, as a real path, to the session working directory or a
  directory below it. A symlink or `..` segment that leaves it is refused too.
- **Breaking:** **Claims are tied to the calling session.** `ledger_work` and `ledger_review` no longer
  accept `agent_id` or `claim_token`: the claim is tied to the calling session, whose ID the tools read
  from the call context, and start results no longer carry a token. A call with no session ID is
  refused.
- **Breaking:** **Releasing a claim is its own tool, so `ledger_orchestrate` is read-only.**
  `ledger_orchestrate` previously wrote the ledger through `action: release`. Its actions are now
  `list | next`. The new `ledger_release_claim` tool takes `id` and an optional `path`, runs the same
  shared validation gate as the other ledger tools, and clears the item's claim with no identity match.
  It is for the orchestrator only. The permission examples treat it as a writer: Plan denies it, Build
  allows it, and no subagent fragment grants it; `ledger_orchestrate` stays allowed in every mode.
- **Breaking:** **The permission examples name the feature-ledger tools as the extension registers them
  today.** The common fragment now allows `ledger_check`, `ledger_get_feature` and `ledger_orchestrate`;
  Plan denies `ledger_work` and `ledger_review` while keeping the read-only tools allowed, and Build
  allows both. The subagents fragments list those five names but not `ledger_release_claim`, which
  stays with the main session, so `tools+` and `mutationTools+` no longer carry `ledger_list`,
  `ledger_next` or `ledger_release_claim`.
- **Breaking:** **The `ledger_work` submit action requires a fresh verify pass and does not run validation scripts.**
  Submit now checks that the assignment holds a verified pass whose HEAD and working-tree fingerprint
  match the current state. If the verify pass is missing or stale (HEAD or fingerprint mismatch), submit
  refuses with a message telling the worker to run verify again. The submit action no longer runs the
  item's validation scripts; those run only during verify. This separates the validation step from the
  commit step and makes the worker flow explicit: start, verify, submit.
- **A no-signal `agent-orchestration` query reports the effective threshold as its score.** A query
  with no tags and no name answers through the default chain, and its reported score now equals the
  effective threshold instead of 0, so the result never reads as below the threshold. Scored rows are
  unchanged: the threshold stays absolute.
- Behaviour changes to the feature-ledger validation gate. One shared gate serves every action and
  runs before any work, reads included, so a file with problems is refused by every tool and by the
  command line check. A consuming project's existing ledger can newly fail here.
  - A required non-empty value is refused when it is blank in whole or in part, so a whitespace-only
    value no longer passes as a usable one.
  - Unknown item-level and ledger-level keys are refused as problems, instead of being silently
    dropped the next time the file is written.
  - A present `commits` value must be a string; a numeric, boolean, or list-shaped commit value is
    refused instead of being coerced to text and failing later inside a git call.
- **Consumer profile files with the same name as a loaded profile now deep merge instead of replacing it.**
  Before: a later profile with the same name (case-insensitive) replaced the earlier profile entirely.
  Now: it deep merges into the profile loaded so far, allowing consumers to add skills, remove items,
  and clear fields without repeating the full profile. The merge rules are in
  `extensions/agent-profiles/merge.ts` and documented in the README. Full-copy overrides (plain keys
  only) still work and produce the same result as before. An override whose merged result fails
  validation is skipped and reported, matching today's handling of invalid files.
- **A profile without `risk` or `subagent_types` is now refused.** Before: these fields were optional
  in `validateProfile`, although the README listed both as required and the renderer read both. Now:
  both are required fields. All bundled profiles already have both fields. Consumer profiles missing
  either field will be rejected by `agent_profile_validate` and will not load.
- **A duplicate key inside a flow collection is refused.** A ledger or capture spec that contains such
  a collection newly fails.

### Fixed

- **ui-capture `check` refuses an answers file that is not valid JSON.** The command reports the error
  and exits with a non-zero code.

- **ui-capture rejects a non-mapping `server.ready` when the spec is parsed.** A spec whose
  `server.ready` is not a mapping now fails when the spec is parsed. The server manager and the driver
  read readiness through one shared reader, so neither treats it as empty.
- **ui-capture no longer hides unexpected errors while it checks for a current pair.** Only a pair that
  is genuinely not current makes a capture run skip the diff. Any other error while checking for a
  current pair now fails the run instead of silently skipping it.
- **provider-rules drops the old rules when a re-read fails.** When the config read fails for any
  reason other than a missing file, or the file is not valid JSONC, the previous rules no longer stay
  active under the new path. The extension now uses an empty config and reports the error as an
  `error` notification and under `problems:` in the `/provider-rules` report. A missing file is still
  silent. Without a UI, the same message goes to stderr.
- **The legacy config name has a removal condition.** `provider-prompt-rules.jsonc` is still read when
  `provider-rules.jsonc` does not exist. The fallback is removed at the next minor release; the removal
  will be recorded here.
- **Breaking:** **The shared YAML parser rejects a document whose top level is a list.** A ledger file
  whose top level is a list is now refused by the feature-ledger tools, and an `agent-orchestration`
  config or a `ui-capture` capture spec whose top level is a list is refused too.
- **The command line checks run only when started directly.** Exit codes: 0 success, 1 the checked
  input has problems, 2 a usage error or unexpected failure.
- **`ledger_check` no longer reports a path it could not examine as missing.** A permission or I/O
  failure while checking a workspace, a `files.in` entry, or a plan file was previously reported as if
  the path did not exist. Only a genuinely missing path is reported as missing now; any other failure
  is reported as an error on its own. After an unreadable workspace, the Git repository check for that
  item is skipped.
- **The `agent-orchestration` skill's frontmatter parses, so the skill now loads.**
- **A `commits` value that is not a mapping no longer reads as its characters.** It is now read as an
  empty mapping, like any other value that is not a mapping. Nothing that parses correctly changes.
- **The permission mode migration refuses a malformed settings file.** When the existing settings file is
  not valid JSON, the migration now stops with an error that names the file, instead of failing with an
  unnamed parse error.
