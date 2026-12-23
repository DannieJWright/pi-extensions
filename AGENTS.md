# AGENTS.md

Rules for agents working in this repository.

## Skill files describe agents in other projects

A file under `skills/` is read by an agent working in another project. That agent does not have this
repository's justfile, scripts, or tools. So a skill file must not tell it to run a command from this
repository.

- Name the extension's tools as the path an agent uses: `ledger_check`, `ledger_get_feature`,
  `ledger_orchestrate`, `ledger_release_claim`, `ledger_work`, `ledger_review`.
- Do not write `just <recipe>` in a skill file for a recipe defined here. The justfile serves humans and CI.
- Put a CLI command in `extensions/*/README.md`, the human and CI reference, not in a skill file.
- Do not add a fallback that names a script or recipe in this repository. If a tool is not available, say
  what the agent must do instead with the tools it has.
- A field that names a command the working project defines, such as `validation_scripts`, may show an example
  like `just_test`. State clearly that it comes from the project being worked on, not from this one.

## Merge keywords and agent inheritance

Merge-keyword semantics and agent-to-agent inheritance are documented once, in
[Merge rules](extensions/permission-mode-generator/README.md#merge-rules) and
[Shared agent base](extensions/permission-mode-generator/README.md#shared-agent-base). Those sections are
the single source for those rules.

A skill file must not restate them. Its reader is an agent working in another project, and that agent
does not have this repository's files, so a copy there would be a second version that can drift apart
from the generator README.

## Feature-ledger boundaries

Direct ledger operations access their ledger and workspace paths without ordinary file-tool path gating.
`ledger_work` intentionally runs ledger validation outside the Bash sandbox. These are accepted
features, not defects solely on that basis; remain alert to other security issues and use trusted
ledger paths, workspaces, and validation scripts.

## Commit messages

Write commit messages in Conventional Commits syntax: `<type>(<scope>): <description>`.

- Allowed types: feat, fix, docs, refactor, test, chore, build, ci, revert. Mark a breaking change with `!`
  after the type or scope.
- Use a scope when the change is confined to one extension or skill, lowercase, matching its directory name
  (`feat(feature-ledger):`, `fix(cwd-guard):`). Omit it for cross-cutting changes.
- Write the description in imperative mood, lowercase, without a trailing period, within 72 characters.
- Add a body only where the reason is not clear from the subject; wrap it near 100 characters. Put issue
  references in the footer, not the subject. Do not author PR numbers; GitHub adds them on merge.

## Content taken from other repositories

When code, prompt text, or any other content comes from another repository, add or update its entry in
the root `NOTICE` before using it, and honor that source's license terms. An entry records the source
repository URL, license, copyright holder, the version observed, where the content is used in this
repository, what was changed, and that source's copyright and permission notice.

`NOTICE` is the single record of third-party content. `LICENSE` covers only original work authored here
and points to `NOTICE`; the README links to it without naming sources, and no skill file, extension
README, or doc restates an entry. A license, copyright holder, or version that cannot be established
from evidence available in this repository is recorded as unknown with the evidence held, never guessed.
Do not commit a third-party prompt body: reference the source by path instead.
## Pi extension information

Search for installed Pi extension documentation and examples under `~/.pi/agent/install/releases/`,
not broadly under `~/.pi/agent/`.

## Test isolation

Tests must never read, change, or depend on a user's real state. Do not access personal configuration,
settings, agents, skills, sessions, ledgers, credentials, accounts, services, or repositories from a test. Use
repository fixtures and isolated temporary data instead. Control inherited paths and environment variables,
including `HOME` and `PI_LEDGER_PATH`, so they cannot redirect tests to personal files. Use fake services or
mocks where needed.

Add regression coverage for isolation and run it as part of routine validation. A passing test suite must
not depend on the presence, contents, or absence of a user's personal setup.

Do not write a literal personal path, a home directory of a real user such as `/home/<name>`, in source, tests,
docs, or fixtures. Derive paths from a temporary directory or use a placeholder in angle brackets.

## Checks

Run `just feature-ledger check` and `just test` through the just tools exposed to you. These are your own
commands in this repository; the rule above is about what a skill file tells another agent to run.

Plan files under `plan/` may be committed during development. They must be removed before the branch is
merged into main, keeping the ledger file. That removal is a manual step the user takes, and code review
raises it; no automated check enforces it. This reminder lives here only: do not repeat it in skill files. A
committed plan file is reviewed like any other file. `ledger_check` does not check the other files in
`plan/`.

## Changelog

Every public-facing change gets an entry in `CHANGELOG.md` under Unreleased, in the same branch as the
change. The changelog is read by someone who consumes this package's public surfaces, so it records
changes that reader can act on.

These go in:

- Agent tool definition changes: a new tool, a changed parameter, or changed accepted or refused
  actions. A new agent tool must be included, together with its observable behaviour.
- Agent tool output-location changes.
- Consumer config file changes and renames.
- New error surfaces or changed error codes: a new way a consumer's file, call, or exit code is
  refused.

These stay out:

- Private information: internal imports, function renames, module moves, internal refactors.
- Anything about this repository's own just recipes.
- Error message text: describe the fact that something is refused, without quoting the literal
  message string. Do not record dependency version numbers either.
