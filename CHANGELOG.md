# Changelog

All notable changes to this project are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). No release tags exist yet, so entries
accumulate under Unreleased. Each entry names an observable behaviour, because problem wording is part
of that behaviour: consumers match these lines against their own parsing, so they stay stable.

## [Unreleased]

### Added

- The `effective-communications` skill. It sets plain-language writing rules for text a person reads,
  and a format for questions and decisions: numbered questions, lettered options, and a marked
  recommendation.

- The `justfile-recipes` skill. It states the recipe style used in this repository: one recipe
  per group of related operations with a validated action argument, long-option flags with
  defaults, pass-through arguments after `--`, groups with one-line doc comments, and a default
  recipe that lists all recipes. A full worked recipe sits in
  `skills/justfile-recipes/resources/example-justfile.md`.
- The `agent-orchestration` extension. Three read-only tools resolve which provider, model id, thinking
  level and parallel ceiling a subagent should use from a user-authored YAML config:
  `orchestrate_providers`, `orchestrate_complexities` and `orchestrate_check`. They score query terms,
  report ties and the nothing-passed case, and never dispatch. The config is read from three roots
  (workspace, Pi root, agent root) and merged field by field. A named provider limits which rows can answer
  an `orchestrate_providers` query; rows outside the matched group are left out and the result carries the
  note `<label>: rows outside the matched provider group were left out`. The threshold is absolute: when nothing in the matched group passes, the query returns no row and the nothing-passed note, and the group's defaults do not answer. Every position of the config is
  checked against its expected type, and a refusal names the file and the dotted field path, for example
  `<file>: providers.acme.models.m must be a mapping of tags, thinking and parallel`. A root file that exists but
  cannot be read adds a warning naming it, so a partial merge is not silent. Human and CI reference:
  `extensions/agent-orchestration/README.md`.
- The `agent-orchestration` skill, which tells an agent in another project when to call these tools, how to
  build queries and how to report results. Its resources hold the single source for scoring, config shape
  and workflow order.
- The `resources/authoring-guide.md` resource for the `agent-orchestration` skill. It gives the ordered stages
  for writing or editing a consumer config file with the user: choosing a root and checking for an existing
  config, narrowing providers and models from what the harness reports (models offered one provider at a time,
  capped at 20 per offer), top-level defaults, complexities and roles, a short explanation of resolution and
  default fallbacks including the blank-query case, and optional scoring overrides shown as a commented format
  example without restating values owned by `query-rules.md`. The skill description now also triggers when the
  user asks to write or edit the config, and the Resources table routes the guide.
- The recipe `just agent-orchestration` with actions `check` and `test`, and two groups in `just test`,
  `agent-orchestration check` and `agent-orchestration test`, so the suite summary now has two more lines.

### Changed

- **A no-signal `agent-orchestration` query reports the effective threshold as its score.** A query with
  no tags and no name answers through the default chain; the agent is explicitly requesting the default,
  so its row `score` and the query's `best_score` equal the effective `threshold` (0.3 built in, or the
  configured value) instead of 0, and never read as below it. The note now reads
  `q1: the query has no signal, so the default chain supplies this result at the threshold score 0.3 through defaults`
  (before: `... at score 0 regardless of the threshold ...`). Scored rows are unchanged: the threshold stays absolute.

- **The shared YAML parser keeps the line number for a quoted value that reads like a line reference.**
  A parse error is reported as `bad line N: <detail>`; only a duplicate key inside a flow map, which
  already names its line, is passed through as it was. Before, any inner message containing `line <digits>`
  skipped the prefix, so `second: {"see line 3"}` was reported as `bad flow map entry: "see line 3"` with no
  line. It now reads `bad line 2: bad flow map entry: "see line 3"`. This applies to `feature-ledger`,
  `agent-orchestration` and `ui-capture`.

Behaviour changes to the feature-ledger validation gate. One shared gate serves every action and runs
before any work, reads included, so a file with problems is refused by every tool and by the CLI. A
consuming project's existing ledger can newly fail here: a file accepted before these rules landed now
reports problems for the same content.

- **Emptiness is decided once, in the model module.** A value required non-empty (`id`, `short_goal`,
  `required_checks` entries, assignment fields, plain-value fields such as `workspace` and `branch`) is
  refused when it is blank in whole or part, so a whitespace-only value no longer passes. A blank entry
  inside a list is reported naming field and index — `features[0] (alpha): tests[1] must be a non-empty
  string`, and the same form for `acceptance_criteria`, `constraints`, `files.in` and `files.out`,
  `limitations`, `validation_scripts` and `commits.submissions`. Before, only an empty string was caught
  and `"   "` read as a usable value. Presence itself stays optional for what an author may leave empty on
  a new item (`goal`, `summary`, `limitations`): an absent value or an empty list is still accepted, so a
  new ledger is not affected. Tool arguments follow the same rule through their own wording —
  `ledger_get_feature: id: must be a non-empty string`, `ledger_work: limitations[0]: must be a
  non-empty string`; Pi's argument validator counts characters only, so a schema `minLength` accepts `" "`
  and remains a coarse guard rather than the authority. Effect on an existing ledger: a stray blank list
  entry or a whitespace-only `id` now fails every call instead of being read normally.

- **Unknown item-level and ledger-level keys are refused as problems**, checked against the key lists the
  serializer writes (`ITEM_KEYS`, `LEDGER_KEYS`). One line per key, in written order:
  `features[n] (id): unknown field X` and `ledger: unknown field X`. Keys inside sub-shapes such as
  `files`, `commits`, `findings` and `assignment` keep their own field rules and are not reported by this
  check. Nothing stores a key outside those lists, so writing the file back drops its value; that is why
  the gate refuses it instead of accepting it quietly. Effect on an existing ledger: a misspelled field
  such as `reveiw:` or `sumary:`, which previously produced no problem line at all and lost its content on
  the next write, now reports one before any tool works with the file.

- **A present commit value must be a string**, checked by type at the gate and reported as it was written:
  `features[n] (id): commits.start must be a string, got 6576964`, `... commits.end must be a string, got
  ["abc"]`, `... commits.start must be a string, got true`. Absent and null remain allowed, because a new
  item leaves `commits` empty, and no format pattern is applied, so nothing here depends on git. String
  values round-trip unchanged. Before, `String()` turned a YAML integer, boolean, or flow sequence into text
  that passed the gate and failed later inside a git call. Effect on an existing ledger: a hand-written
  numeric, boolean, or list-shaped commit value now fails every call naming the field, instead of reaching
  git as coerced text.

- **A recipe with exactly one action now takes no `action` argument**, so its call form changes:
  `just just-tools test` becomes `just just-tools`, and the same for `git-tools`, `ui-capture`, and
  `skills`. A recipe serving several actions keeps its validated action argument and its existing call
  form. Pass-through arguments after `--` reach the guarded command as before.

Behaviour changes to the shared YAML parser in `lib/yaml.ts`, used by `feature-ledger` and `ui-capture`.
Valid inputs parse as before; some input that was read quietly now fails.

- **A duplicate key inside a flow collection is refused.** `{a: 1, a: 2}` used to parse with the last value
  winning; it now fails with `duplicate key a on line N`, the same wording a block mapping already used.
  A ledger or capture spec that contains such a collection newly fails.
- **A scalar or flow error carries a `bad line N:` prefix.** The line number is the one-based source line, for
  example `bad line 3: <detail>`. An error that already names its line is left as it was. A consumer that
  matched the old unprefixed wording must match the prefixed form.
- **The `creating-skills` skill states the quoting rule for long values.** `resources/authoring-guide.md` now
  tells an author to write a value containing `": "` as a quoted string, because an unquoted one reads as a
  nested mapping and the whole frontmatter is refused, and the pre-deploy checklist in
  `resources/testing-validation.md` checks that no value is left bare.

### Fixed

- **The `agent-orchestration` skill's frontmatter parses.** Its `description` was one long unquoted value
  containing `": "`, which reads as a nested mapping and is refused with `Nested mappings are not allowed in
  compact mappings at line 2, column 14`, so the skill did not load. The description text itself is unchanged;
  it is now written as a double-quoted string. `skills/agent-orchestration/skill.test.mjs` checks that raw line
  shape, so adding a colon inside the description cannot make the file unreadable again.
