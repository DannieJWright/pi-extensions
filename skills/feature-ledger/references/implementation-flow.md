# Implementation flow

Read before working a feature, whether directly or under a parent. The tool names here are the agent interface; stop and report if any required tool is unavailable.

## Tool contract

All tools accept optional `path` with the resolution order in `SKILL.md`. Use a pinned path when one is assigned.

- `ledger_get_feature`: `id`, optional `path`. Read the full item, assignment, findings, commits, workspace and effective review configuration.
- `ledger_orchestrate`: `action: list` returns items in file order with assignments, config and cap; `action: next` selects the first unassigned `review`, then eligible `in-progress`, then `todo` only when no work is in flight. Its result includes assigned and capped items, and the selected `next` item carries a copy of its `acceptance_criteria` (list items do not). The orchestrator routes a `todo` or eligible `in-progress` item by the rule in `references/agents/orchestrator-workflow.md`.
- `ledger_release_claim`: `id`, optional `path`. Clears the item's assignment and any verify pass, and changes nothing else. It refuses an item that has no assignment. It writes the ledger, so only the orchestrator calls it, after it establishes that the run stopped.
- `ledger_check`: validate the model and filesystem-related constraints without writing; warnings are not problems.
- `ledger_work`: `action: start`, `id` claims an unassigned `todo` or eligible `in-progress` item, where eligibility means under the failed-review limit. `action: verify`, `id` checks status, claim, branch and expected HEAD, applies the real-changes rule, runs the effective validation scripts from the workspace, and on pass saves a verify pass. `action: submit`, `id`, `commit_message`, `summary` checks status, claim, branch and expected HEAD, requires a current verify pass, and creates one work commit. Optional arguments: `limitations` and `empty_commit` on submit, `path` on every action.
- `ledger_review`: `action: start`, `id` claims unassigned `review`. `action: submit`, `id`, `commit_message` records the review; optional `close_findings` and `new_findings` are defined in `references/agents/reviewer-workflow.md`. Unknown or duplicate closure IDs and invalid findings are rejected.

A `commit_message` you supply is recorded unchanged, so write it in the working project's commit conventions. When that project states none, use Conventional Commits syntax: `<type>(<scope>): <description>`. Describe what was done, not the item ID alone.

Both starts return the full item, effective config, pending findings, workspace, commits and cumulative/latest diff views. Each view separates implementation from ledger metadata, with file list, stat and patch. The four previews share one 4 KiB allowance for the response, not per view; a view larger than what remains writes its full patch to an artifact, and once the allowance is used up later results give files and stat plus a note naming the artifacts written for that response. Read a `full_patch_path` artifact for any truncated view. Each new start replaces the assignment. Claims fence stale sequential runs, not concurrent writers.

One shared gate serves every action: resolve the path, read once, run the model check (`checkParsed`). Every tool calls it before doing any work, reads included, so problem lines match for the same file across tools and the CLI. Invariant checking lives in the model module only, reached through that gate; no tool or write step checks again at write time, and effective configuration is resolved without re-validating what the gate already accepted. A refusal happens before anything is matched or written, so a live claim survives a refused file.

Emptiness is decided once, in the model module. A blank value is a problem wherever the model reads one: `id`, `short_goal`, `required_checks` entries and the tool argument fields name the field and its position, such as `features[0] (alpha): tests[1] must be a non-empty string`. Presence itself stays optional for `goal`, `summary` and `limitations` - an absent value or an empty list is accepted, because an author may leave them empty on a new item, while a blank entry inside one is refused. Pi's argument validator counts characters only, so a schema `minLength` accepts `" "`: the schema is a coarse guard and this shared rule decides.

## Work order

1. If assigned an ID, use it; otherwise select with `ledger_orchestrate` action `next` and do not claim a `review` item as a worker. If nothing is selectable, list and report complete, in-flight, capped or blocked state. For direct work call `ledger_work` start with the ID. Do not select another item once assigned.
2. Follow the returned goal, acceptance criteria, constraints, input paths and tests in the workspace; inspect pending findings and perform their required checks. For UI work capture a before frame using the before-after-capture skill.
3. Implement and test, narrow first. Do not make intermediate commits. Do not run the full test suite before submit; targeted tests for debugging are fine. Keep unrelated changes out of the work submission; it commits implementation changes in the workspace repository. For UI work capture and verify the after pair; otherwise record command output.
4. Call `ledger_work` verify with the ID. It runs the validation scripts. On failure it clears the pass and returns the log path and last output; read the log, fix the failure, and verify again.
5. Submit via `ledger_work` with the ID, `commit_message` and `summary`, plus any `limitations`. It checks status, claim, branch and expected HEAD, requires a current verify pass, and creates one work commit without running validation again. The failed-review limit governs start only, so a claim you already hold completes at the cap. An initial submission requires implementation changes, not ledger metadata alone. A review-fix iteration may request `empty_commit: true` for verification-only work and must explain it in the summary. An empty commit preserves unrelated staged work.
6. Successful work goes to `done` if review is off, otherwise `review`. Inspect warnings and compare intended changes with `files.out`; report omissions or uncertainty. If a commit or ledger write may have succeeded, stop and inspect HEAD, index and ledger state instead of retrying blindly.

Read live state via the tools, not by opening the entire ledger directly; the authoring flow is the exception. One agent works one item at a time. UI work is done only after the pair is verified; non-UI work needs recorded output as well as passing validation.

## Common issues

- **Claim already assigned:** another run owns it. Do not take it over. The orchestrator can recover only after establishing that the run stopped, then releasing the claim by ID with `ledger_release_claim`.
- **Submit refused without a verify pass:** call `ledger_work` verify first. A pass is saved only when all validation scripts pass.
- **Submit refused with a stale pass:** the working tree changed since the last verify, or HEAD moved. Call `ledger_work` verify again.
- **Verify or submit from a different session:** the claim is tied to the calling session. A session that did not start the work cannot verify or submit it.
- **Review cap reached:** report open findings, failed count and effective limit; only an authorized user may change the configuration or otherwise resolve it. The cap blocks starting another attempt, not a submission for a claim already held.
- **Missing tool or uncertain Git/write result:** stop and report the exact error and known state. Claims and history may require reconciliation, not a blind retry.
