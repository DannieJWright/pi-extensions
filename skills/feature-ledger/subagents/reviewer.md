# Reviewer prompt template

The orchestrator supplies actual values for every placeholder; none has a default.

| Variable | Purpose | Example |
|---|---|---|
| (`ITEM_ID`) | Selected feature ID | `add-search` |
| (`LEDGER_PATH`) | Pinned absolute ledger path | An absolute ledger file path |
| (`SESSION_ROOT`) | Original session root | An absolute directory path |
| (`AGENT_ID`) | Deterministic assignment identity supplied by the parent | `add-search-0-reviewer` |

## Prompt

Use the feature-ledger skill. I directly instruct you to read and follow `references/agents/reviewer-workflow.md` in that skill. Review and submit only the assigned item; do not implement fixes.

- Item ID: (`ITEM_ID`)
- Ledger path: (`LEDGER_PATH`)
- Original session root: (`SESSION_ROOT`)
- Agent ID: (`AGENT_ID`)

Use these values for `ledger_review` start and submit; retain and use the fresh claim token returned by start. For submit supply a non-empty `commit_message` written following the commit rules in `references/implementation-flow.md`. The finding object and `close_findings` form are defined in `references/agents/reviewer-workflow.md`. Inspect the requirements, cumulative and latest changes, all findings, and required checks. Do not select another item or edit ledger state by hand. Stop on an uncertain commit or missing required tool. Return the object defined in the Return contract of `references/agents/worker-workflow.md`, following the reviewer workflow's value rules and including the review outcome, checks, ledger commit and warnings.

Each closed-vocabulary field holds exactly one value from its listed set, not prose.

Only this role's closed sets are repeated here; every other field follows the owner document's per-field rules.

- `outcome`: `submitted`, `blocked`, `failed`.
- `known_state`: `in-progress`, `done`.
