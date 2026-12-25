# Plan: session-based claims and a separate verify step for ledger work

Date: 2026-12-24
Scope: `extensions/feature-ledger/`, `skills/feature-ledger/`, `configs/permissions.example.src.jsonc`,
`extensions/permission-mode-generator/` (sample files only), `CHANGELOG.md`.

## 1. Why we are doing this

Two problems with the worker tooling today:

1. **Claim tokens break.** `ledger_work` start returns a `claim_token` such as `claim-ab12cd`. The agent must
   keep it and send it back on submit. A PII masking tool in the harness often masks or changes the token, so
   the submit fails. The agent should not have to carry any identity value.
2. **Submit does too much in one call.** Workers often run the full test suite themselves, and then submit,
   which runs the validation scripts again. The submit call also carries the commit message, summary and
   limitations, so a failed validation wastes that text. We want two steps: first verify (run the
   validation scripts), then submit (commit, with the full context).

## 2. How it works today (for a reader new to this code)

All paths are under `extensions/feature-ledger/` unless stated.

1. `index.ts` registers the tools. `lifecycle.ts` holds the logic. `model.ts` holds the ledger types, the
   validation gate (`parseLedger`, `checkParsed`) and the serializer.
2. `ledger_work` has two actions:
   - `start` (`id`, `agent_id`, optional `path`). `claimStart` writes
     `assignment: { id, role, agent_id, claim_token }` on the item, sets status `in-progress`, and records
     `commits.start` and `commits.expected` (expected HEAD). `generateClaimToken()` makes the token.
   - `submit` (`id`, `agent_id`, `claim_token`, `commit_message`, `summary`, optional `limitations`,
     `empty_commit`, `path`). `submitWork` checks status, claim (`assertClaim`), branch and expected HEAD,
     requires real changes, runs the validation scripts (`runValidationScripts`), stages, commits, records
     `files.out`, `summary`, `commits`, clears the assignment, and sets status `review` or `done`.
3. `ledger_review` has `start` and `submit` with the same `agent_id` + `claim_token` identity check.
4. `ledger_release_claim` (`id`, `agent_id`, `claim_token`, optional `path`) clears a matching claim. The
   orchestrator uses it to recover a stopped run.
5. `assignment.id` is `<feature-id>-<failed-reviews>-<role>`. The gate in `model.ts` enforces that shape.
   This does not change.
6. `empty_commit: true` on submit is allowed only after a failed review (`failed_reviews > 0`). It exists
   for the case where a reviewer opens a finding and the worker finds that no code change is needed. The
   worker makes a commit with no file changes that records the explanation in the summary.

## 3. Decisions (all agreed with the user)

### 3.1 Identity comes from the session

1. The tools read the caller's session ID with `ctx.sessionManager.getSessionId()`. They do not read the
   `PI_SESSION_ID` environment variable. Reason: a foreground `pi-subagents` child runs inside the parent Pi
   process, so the environment variable can hold the parent's ID.
2. If the session ID is missing or blank, the tool refuses the call.
3. `assignment.agent_id` stores the session ID. There is no separate label field. (An `agent_label` idea was
   discussed and dropped.)
4. `claim_token` is removed. The tools do not generate it, the ledger does not store it, and the gate does
   not require it.
5. Workers and reviewers send no `agent_id` and no `claim_token`. The schemas do not list them, so a call
   that sends them is refused (the schemas already use `additionalProperties: false`).
6. Every claim check compares the stored `assignment.agent_id` with the caller's session ID and the role.
   It replaces the token check in `assertClaim`.
7. This applies to both roles: `ledger_work` and `ledger_review`. Today reviewers already get their own
   claim token from their own `ledger_review` start (the two roles share one `claimStart` path in
   `extensions/feature-ledger/lifecycle.ts`, lines 175 and 339). Reviewers keep their own identity in the new
   flow. Each role's start replaces the assignment on the item. A reviewer's submit is refused if the caller's
   session ID is not the reviewer that started it. The worker's session ID is never involved.

### 3.2 Release stays with the orchestrator only

1. `ledger_release_claim` takes `id` and optional `path`. It has no `agent_id` or `claim_token`, and it does
   no identity check. It clears the item's assignment (and with it any verify pass), and changes nothing else.
2. It refuses an item that has no assignment, as today.
3. Only the orchestrator (the main session) may have this tool. No subagent gets it by default. The
   permission example is changed so the subagent fragment no longer lists it (see 3.5).
4. The "never release a live run" rule stays a procedure in the orchestrator workflow. Before release the
   orchestrator establishes that the run stopped. It can read the stored session ID with
   `ledger_get_feature` and compare it with the child's session ID that `pi-subagents` status reports.

### 3.3 New `verify` action on `ledger_work`

`ledger_work` now has three actions: `start`, `verify`, `submit`. There is no new tool.

**`verify`** takes `id` and optional `path`. In order it:

1. Checks status `in-progress`, a worker claim held by this session, branch, and expected HEAD.
2. Applies the real-changes rule early. If the working tree has no implementation changes and
   `failed_reviews` is 0, it refuses (as submit does today). If `failed_reviews > 0`, it continues, because
   the later submit may legally use `empty_commit: true`.
3. Runs the effective validation scripts in order from the workspace, stopping at the first failure. If the
   item has no validation scripts, verify passes with an empty script list.
4. Checks again that HEAD and the branch did not move while the scripts ran (moved from submit today).
5. On **pass**: computes a fingerprint of the working tree (see 3.4) after the scripts ran, saves the pass
   in the assignment, writes the ledger, and returns: the scripts that ran, the HEAD it is for, and the path
   of a log file with the full output of all scripts.
6. On **fail**: clears any earlier pass, writes the ledger, keeps the claim, and returns an error result
   with the script, exit code, log path and last 20 lines of output (the same shape submit returns today).

**`submit`** takes `id`, `commit_message`, `summary`, optional `limitations`, `empty_commit`, `path`. It:

1. Checks status, a worker claim held by this session, branch and expected HEAD, as today.
2. Refuses if the assignment has no verify pass.
3. Refuses if the saved pass is stale: the current HEAD differs from the saved HEAD, or the recomputed
   fingerprint differs from the saved one. The message tells the agent to run `verify` again.
4. Keeps the real-changes rule and the `empty_commit` rule (`empty_commit` only when `failed_reviews > 0`).
5. Does **not** run the validation scripts.
6. Stages, commits and records the submission as today. Clearing the assignment also clears the pass.

### 3.4 The verify pass and the fingerprint

1. The pass is stored inside the item's `assignment`, so it is cleared with the claim on submit, release,
   and a fresh start. Shape in the ledger:

   ```yaml
   assignment:
     id: alpha-0-worker
     role: worker
     agent_id: <session id>
     verified:
       head: <commit sha>
       fingerprint: <sha256 hex>
   ```

2. The fingerprint covers every working-tree change that a submit could commit, and excludes the ledger
   file. It must change when any of these change: a modified, added, deleted or untracked file, or the
   content of such a file. Suggested method: take the same porcelain status list `readWorkPaths` uses
   (ledger path excluded), sort it by path, and hash each entry's status code, path and current file content
   (a fixed marker for a deleted file). Hash HEAD into it too. The implementer may choose another method if
   it meets the rule above.
3. It is computed after the scripts run, so files the scripts change (for example a formatter) are part of
   what passed.
4. The model gate accepts `verified` only on a `worker` assignment, and requires `head` and `fingerprint` to
   be non-empty strings.
5. Read views (`ledger_get_feature`, `ledger_orchestrate` list and next, and the start results) show
   whether a pass exists and its `head`. They do not show the fingerprint.

### 3.5 Permission example

1. In `configs/permissions.example.src.jsonc`, remove `ledger_release_claim` from the `ledgerTools`
   fragment's `tools+` and `mutationTools+`, and fix the comment above it. No subagent gets release.
2. The main-session modes keep it: Plan denies it, Build allows it. `ledger_work` keeps its per-mode entries,
   which now also cover `verify`.
3. Update the generator sample to match: `extensions/permission-mode-generator/sample.expected.json`,
   `sample-integration.test.ts` (the `ledgerTools` and `ledgerWriters` lists), `README.md` (lines near 130),
   and `test-fixtures/detached-hook-probe.ts` if its tool list asserts subagent access.

### 3.6 Skill and documentation text

1. Workers do not run the full test suite before submitting. `verify` runs the validation scripts. Workers
   may still run targeted tests to debug their work or a failing test.
2. Worker flow becomes: `start` → implement → `verify` → (on failure: read the log, fix, `verify` again) →
   `submit` with commit message, summary and limitations.
3. The worker's `tests` report field takes the verify result (scripts and log path) plus any targeted tests
   and finding checks it ran.
4. The orchestrator does not run validation or any verification itself. The tooling runs validation
   automatically through `verify`. The orchestrator accepts test results only from `verify` and from the
   delegate's report.
5. No skill file tells an agent to keep, send or match a token or an agent ID.
6. The `AGENT_ID` placeholder is removed from `subagents/worker.md`, `subagents/ui-worker.md` and
   `subagents/reviewer.md`. The orchestrator no longer builds `<feature-id>-<failed-reviews>-<role>` names to
   pass to delegates; routing by `route` (UI or normal worker, reviewer) stays.
7. Follow the repository's AGENTS.md: skill files name tools only, never `just` recipes or scripts from this
   repository.

## 4. Files to change

Code (`extensions/feature-ledger/`):

1. `index.ts`: schemas and types for `ledger_work` (`start`, `verify`, `submit`), `ledger_review`, and
   `ledger_release_claim` without `agent_id` / `claim_token`. Read the session ID from `ctx` and pass it to
   the lifecycle functions. Format the verify result. Update tool descriptions.
2. `lifecycle.ts`: remove `generateClaimToken` and `newClaimToken`. Change `assertClaim` to compare the
   session ID. Add `verifyWork`. Move the script run and the moved-HEAD/branch checks from `submitWork` to
   `verifyWork`. Add the fingerprint function. Make `submitWork` require a fresh pass. Make `releaseClaim`
   take only the item. Hide the fingerprint in read views.
3. `model.ts`: `Assignment` type (drop `claim_token`, add optional `verified`), gate rules for `verified`,
   drop `claim_token` from the required assignment keys.
4. `test-harness.ts`: `FakeContext` gets a `sessionManager.getSessionId()`. Tests can set the session ID per
   call, so "another session" can be simulated. No real session state is read.
5. `README.md`: tool list, Safety section (no tokens), the permission note on release.

Skill (`skills/feature-ledger/`):

1. `SKILL.md`: the Safety paragraph and the release sentence.
2. `references/implementation-flow.md`: tool contract, work order steps 1, 3, 4, 5, Common issues.
3. `references/agents/worker-workflow.md`: start/verify/submit flow, no token, no agent ID, testing guidance.
4. `references/agents/reviewer-workflow.md`: steps 1 and 3, and the example call (drop `agent_id` and
   `claim_token`).
5. `references/agents/orchestrator-workflow.md`: opening paragraph (verification is automatic), routing step
   2 (no agent ID names), recovery section (release by `id`).
6. `references/writing-flow.md`: the `assignment` field description.
7. `references/ledger.yaml`: only if it shows an assignment.
8. `subagents/worker.md`, `subagents/ui-worker.md`, `subagents/reviewer.md`: remove `AGENT_ID` and token text.

Other:

1. `configs/permissions.example.src.jsonc` and the generator sample files (see 3.5).
2. `CHANGELOG.md` (see section 6).
3. `AGENTS.md` lists tool names only; no change expected.

## 5. Constraints

1. KISS. No compatibility path for claims written by the old code. No ledger will have an open old-style
   claim when this ships.
2. Tests must not read real sessions, HOME, ledgers or settings. Use the fake context and temp repositories,
   as the existing harness does.
3. Skill files must not name this repository's just recipes or scripts.
4. Commit messages use Conventional Commits, scope `feature-ledger` where the change is confined to it.
5. The changelog does not quote error message text and does not name internal functions.
6. The existing tests that pin claim error wording (`error-shapes.test.ts`, `skill.test.ts`,
   `skills/feature-ledger/orchestrator.test.mjs`) change on purpose. Update them to the new wording; do not
   delete the coverage.
7. Plan files under `plan/` must be removed before merge to main (manual step by the user).

## 6. Changelog entries (under Unreleased)

The current Unreleased section already describes `ledger_release_claim` with `agent_id` and `claim_token`
(Upgrading item 1 and the entries near lines 67 and 74). Nothing has been released, so edit those entries to
the final shape instead of adding contradicting ones. Then add, marked **Breaking** where they break a setup:

1. `ledger_work` and `ledger_review` no longer accept `agent_id` or `claim_token`. The claim is tied to the
   calling session. Start results no longer contain a token.
2. `ledger_work` has a new `verify` action. `submit` no longer runs the validation scripts and is refused
   without a current verify pass, or when the pass is stale.
3. `ledger_release_claim` takes `id` and optional `path` only, with no identity match.
4. The permission example no longer gives `ledger_release_claim` to subagents.
5. New refusals: a call with no session ID, submit without a verify pass, submit with a stale pass.

## 7. How we verify

Automated tests (all in temp repositories with the fake context):

1. Start stores the caller's session ID as `assignment.agent_id`; no `claim_token` is written.
2. Start and submit schemas refuse `agent_id` and `claim_token` arguments.
3. A call with a missing or blank session ID is refused.
4. Verify and submit from a different session ID are refused; the same session succeeds.
5. Verify is refused without a claim, or on an item that is not `in-progress`.
6. Verify with no changes and `failed_reviews` 0 is refused before scripts run.
7. A passing verify saves `verified.head` and `verified.fingerprint`, and returns the scripts and log path.
8. A failing verify keeps the claim, clears an earlier pass, and returns the log path and last output.
9. Submit without a pass is refused and makes no commit.
10. Submit after a file edit, a new untracked file, a deleted file, or a new commit after verify is refused
    as stale and makes no commit.
11. Submit with a fresh pass commits without running the scripts (use a script that writes a marker file
    and assert it ran once, during verify).
12. The `empty_commit` review-fix path works through verify then submit.
13. Release takes only `id`, clears the assignment and the pass, and keeps status.
14. A fresh start after release has no pass.
15. Reviewer start and submit work by session ID, and refuse another session.
16. The gate accepts a worker assignment with `verified`, and refuses `verified` on a reviewer assignment or
    with a blank `head` or `fingerprint`.
17. Read views show the pass and HEAD but not the fingerprint.
18. Skill tests: no skill file mentions `claim_token`, a claim token, or `AGENT_ID`; the worker workflow names
    `verify`; the orchestrator workflow states it does not run validation.
19. Permission sample tests: subagent fragments do not contain `ledger_release_claim`.

Commands, through the just tools:

1. `just_feature_ledger` with `test`, and with `check`.
2. `just_typecheck`.
3. `just_test` (all groups, including the permission generator and skill tests).

Live check, after implementation and after the user manually loads the new extension build:

1. In a scratch git repository with a scratch ledger of two items, start two `haiku` subagents. Each calls
   `ledger_work` start on its own item.
2. Read both items with `ledger_get_feature`. Pass when the two `agent_id` values differ from each other and
   from the parent session ID.
3. Have one subagent run `verify` then `submit`, and confirm the item moves to `review` or `done`.
4. Confirm that a `submit` for item A from the session that holds item B is refused.

## 8. Out of scope

1. Concurrent writers and locking. Claims still fence stale sequential runs only.
2. A two-step flow for reviewers. Only reviewer identity changes.
3. Giving the bundled `pi-subagents` reviewer its ledger tools (an existing external dependency).
