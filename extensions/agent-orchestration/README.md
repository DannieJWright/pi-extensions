# Agent orchestration

Resolves which provider, model id, thinking level, and parallel ceiling a subagent should use, from a
user-authored YAML config. Three tools answer with values. They resolve only: nothing here dispatches work,
tracks live children, or enforces a cap at runtime. Dispatch mechanics stay with whatever subagent skill the
working project has, so this extension owns selection only.

The agent workflow lives in [SKILL.md](../../skills/agent-orchestration/SKILL.md) and its resources. The
logic is split by responsibility into modules that are testable without a Pi session:
`constants.ts` (vocabulary and built-in scoring numbers), `load.ts` (read the config roots),
`merge.ts` (combine the roots), `validate.ts` (the shared gate), `terms.ts` and `score.ts` (term matching
and scoring), `resolve.ts` (fill a result row), `results.ts` (the query tools' response shape) and
`check-report.ts` (the check response). `index.ts` registers the three tools and `check.ts` is the CLI
behind the check action.

## Commands

```sh
just agent-orchestration check                        # validate the worked example bundled with the skill
just agent-orchestration check path/to/config.yaml    # validate a named file through the same gate
just agent-orchestration test                         # run the agent-orchestration tests
```

Both recipes are groups of `just test`, so they run under the suite isolation guard. Skill-side checks
(`skills/agent-orchestration/skill.test.mjs`) run through the skills group.

The CLI validates one file through the same gate the three tools use. A file named on the command line is read
as the whole config and no root is consulted, so the CLI cannot decide differently about a file than a tool
would. Its default target is `skills/agent-orchestration/resources/example.yaml`.

Keep the tool contract and the CLI output apart. As a tool, `orchestrate_check` reports problems as data (see
Tool contracts). The script prints the same result by outcome only: a passing file writes the JSON response to
stdout and exits 0; a failing file writes the checked path and then each problem line, indented, to stderr and
exits 1, leaving nothing parseable on stdout. A caller that needs machine-readable output for a failing config
must call the tool, not the recipe.

## Single sources

This README states commands, contracts, roots, and safety notes. It does not carry the schema or the scoring
rules: top-level keys, precedence, merge behaviour, quoting caveats, and the thinking vocabulary live once in
[Config format](../../skills/agent-orchestration/resources/config-format.md), and term definition, weights,
threshold, cap, tie reporting, and the nothing-passed case live once in
[Query rules](../../skills/agent-orchestration/resources/query-rules.md). Those two files are the single
source rather than a copy because a test asserts that the numbers written there equal the constants exported
by `constants.ts`. Read them before calling a query tool or authoring a config. A provider named in an
`orchestrate_providers` query limits which rows can answer. The threshold is absolute: a row below it is never returned, and a named group where nothing passes gives the nothing-passed state, not its defaults. The filter rule is in
[Provider filter](../../skills/agent-orchestration/resources/query-rules.md#a-named-provider-filters-the-providers-tool).

## Config roots

Priority order, highest first — `.yaml` and `.yml` accepted at every root, and where both exist at one root
the `.yaml` wins:

1. `.agents/agent-orchestration.yaml` in the current working directory (workspace)
2. `~/.pi/agent/agent-orchestration.yaml` (Pi root)
3. `~/.agents/configs/agent-orchestration.yaml` (agent root)

Relative paths resolve from the current working directory of the process running the tool. When
`PI_AGENT_ORCHESTRATION_PATH` names a file, that single file is the whole config and none of the three roots
is read. A file the variable itself names is judged differently from a root: failing to read it is a
problem, while a root with no such file is only a report entry for `orchestrate_check`, with reason `file
not present`, and a root file that exists but cannot be read keeps its reason as `could not be read` and
adds a warning naming the file, without becoming a problem. Failing to parse any file is a problem wherever
it comes from. An empty value counts as unset. No tool takes a path argument, so all three read the same
resolved config and cannot disagree about which file is in force. The loader takes an injected `{ cwd, home,
env }` rather than reading the real home, because two roots sit under `~`; tests point `HOME` at a temporary
directory, clear both Pi path variables, and never read live state.

## Shared gate and refusal

One entry point serves every action: resolve the path, read once, check parsed values. Problem lines name
the file and the dotted field path (parse errors give a line number), and they match across the tools and
the CLI for the same file. The two query tools refuse with the problem list unchanged (`isError` set);
`orchestrate_check` reports the same lines as data, because it is the diagnostic tool and scores nothing. A
query call is also refused when a label is empty after trimming or two queries in one call share a label —
labels decide which row belongs to which role, so they must be distinguishable.

## Tool contracts

### `orchestrate_providers`

Input: `{ queries: [{ label, provider?, model?, tags?, thinking?, parallel? }] }`. Only `queries` and each
query's `label` are required; `tags` must be an array. An omitted `thinking` or `parallel` leaves the value
to the fill order. Use it when the user names a provider or a model.

Reported shape per call: `queries`, the echo entries in request order with positional ids `q1`, `q2`, …;
`effective_config`, the threshold and cap as they actually resolve; and `results`, rows keyed by `queryId`.
Per-query status sits on the echo entry, not at the top level, because one call can carry several queries:
each echo entry carries `best_score`, `tie`, and `notes`. Every row carries `label`, the resolved `provider`
and `model`, `thinking`, `parallel`, `score`, `truncated`, `source_layer`, and `field_layers`. Rows below the
threshold are dropped, so `results` can be empty for a query whose echo entry still reports how close the
closest candidate came. A scored unit is a model row: its own signals first, then its parent provider only for
terms the model entry does not carry.

### `orchestrate_complexities`

Input: `{ queries: [{ label, role, complexity?, tags?, thinking?, parallel? }] }`. `label` and `role` are
required. Use it when the user describes the character of the work, or specifies nothing at all — a query with
no signal answers through the default chain and reports the effective threshold as its score.

The response has the same three parts. Rows add `role` (echoed from the query) and `complexity` (the matched
entry). `role` is the subagent role name the caller will launch a child as; it never scores. It selects which
entry inside the matched complexity supplies the values: `agents.<role>` first, otherwise that complexity's
defaults. A role that does not exist there is not an error — `source_layer` names the defaults rather than
inventing a role. Role lookup normalises both sides like a term (trimmed, lowercased, one trailing `s`
removed), so keep role keys lowercase.

Both query tools report null plus an unresolved note for a field no layer defines, and never invent a value.
Attributes fill from the first layer that defines them: the query override, then the role entry, the
complexity defaults, the model entry, the provider defaults, the top-level defaults. Query ids are scoped to
one call, so a mixed request that needs both tools produces two calls where `q1` can appear in both; correlate
rows by the label, which is echoed unchanged.

### `orchestrate_check`

Takes no arguments, and none accepted — not even an optional path or detail level, because it reads the same
resolved config the other two would. Input `{}`. Reports `ok`, `sources` — every root in priority order with
whether it was read, its `status` (`read`, `absent`, `unreadable` or `unparseable`) and why not, except when `PI_AGENT_ORCHESTRATION_PATH` names a file, where the list holds
exactly one entry naming the variable instead of a root — `effective_config` as it resolves including
top-level defaults, the sorted unique
inventory of providers with their models, complexity names, role entries, and tags, plus `problems`. Nothing
here is scored, so inventory arrays are ordered by name. It is the only tool that reports filesystem findings,
and the only one that turns validation failure into data instead of a refusal. Call it before building a query
when roles, tags, or available names are unknown, so the inventory comes from the config rather than being
guessed.

## Safety notes

- Read-only. No tool writes the config, the ledger, or any file; nothing here changes a session setting.
- Resolves only. The tools answer what a query maps to; they do not dispatch, run children, or track live
  concurrency, and a cap is applied by the orchestrator at dispatch time, not enforced here.
- Values are reported as they resolve. An unset default stays null, a field no layer defines is reported as
  unresolved, and ties are surfaced rather than broken silently so the user resolves the choice.
- `parallel` is a ceiling for the scope it is written on, not a requested count; `-1` means unlimited. Each result
  row reports the ceiling for its own request item. A row's value applies to that row only; never carry it to
  another row.
- Tests author fixtures in temporary directories and inject the context, so a passing suite does not depend on
  a real `~/.pi` or `~/.agents`. Live-session behaviour is verified manually and is out of scope for
  repository checks.
