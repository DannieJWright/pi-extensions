---
name: agent-orchestration
description: "Resolves which provider, model id, thinking level, and parallel ceiling a subagent should use from a user-authored YAML config through three read-only tools that score terms and report ties; they resolve values and never dispatch. Use when the user asks which model a subagent should use, asks to write or edit the YAML config, names a provider to use, or describes the character of the work for roles such as worker or reviewer - cost, size, thinking depth, local or remote - including a mixed request needing both query tools, such as a cheap remote worker with high-thinking local reviewers. Typical phrasings: \"which model should this subagent use\", \"use the local strata provider\". Not used for plain delegation when the user already named the model, and not used for task lists unrelated to subagent selection. Key capabilities: term scoring against the config, threshold and result cap, tie reporting, and the parallel ceiling duty."
---

# Agent Orchestration

Resolves which provider, model id, thinking level, and parallel ceiling a subagent should use, from a
user-authored YAML config. The three tools only resolve values; nothing here dispatches. This skill owns
that selection — subagent roles and dispatch mechanics stay with whatever subagent skill the working
project has, so it does not restate them.

## Resources (paths relative to this skill root)

| Path | Read when |
|---|---|
| `resources/orchestrator-workflow.md` | The ordered steps for one run. Read before calling any tool. |
| `resources/query-rules.md` | Term definition, weights, threshold, cap, tie reporting, nothing-passing, what to do with results, and the branch view of what each tool returns. Single source for scoring. |
| `resources/config-format.md` | Config shape, roots, precedence, merge rules, quoting caveats, thinking vocabulary. Single source for those. |
| `resources/authoring-guide.md` | Writing or editing a consumer config file with the user. The ordered stages; normative rules stay with `resources/config-format.md` and `resources/query-rules.md`. |
| `resources/example.yaml` | A worked example in the documented shapes. Load only when comparing a config against an example. |

Read resources as needed.

## Which tool to call

- Names a provider or model → `orchestrate_providers`.
- Describes the character of the work (cost, size, thinking depth, local or remote) → `orchestrate_complexities`.
- Nothing specified → `orchestrate_complexities` with just the role; the result lands on the default chain.
- Roles, tags, or available names are unknown → `orchestrate_check` first. It takes no arguments and is the
  only tool that reports what exists and which files were read.

A request whose signals need both kinds of answer produces two calls. Apply the labeling and row-correlation
rule stated once in `resources/orchestrator-workflow.md`.

**Critical:** Only include high, complex, difficult, or related tags upon request. Prefer medium, average, or standard
tier for work unless the user identifies the work requires more effort.

## Ambiguity and ties

Apply the decision rule stated once in `resources/query-rules.md`. Read it for when to answer silently, when
to ask, how to report a tie, and what to do when nothing passes; do not restate it here or copy it into your
reply. The same file carries the branch view of what each tool returns for every case; read it when you need to know
why a result came back the way it did.

## Parallel ceiling

The value a row reports for `parallel` is a ceiling, not a requested count: the maximum number of children
allowed at the same time for the scope it was written on. One effective value per result row, taken from the
first layer that defines it; minus one means unlimited, and there is no second cap to combine. Each result row reports
the ceiling for its own request item. A row's value applies to that row only; never carry it to another row. When more children are needed than the ceiling
allows, run them in waves of the ceiling size and say that queueing happened; ask only when the user explicitly
wanted every child at once. Tags carry no built-in meaning — a tag such as `sequential` means whatever the
config author intended.

Follow `resources/orchestrator-workflow.md` for the order these steps go in.
