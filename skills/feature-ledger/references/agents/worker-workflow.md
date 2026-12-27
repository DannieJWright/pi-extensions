# Worker workflow

Read only when a parent directly instructs you to do so. The shared tool contract and evidence rules are in `references/implementation-flow.md`.

Require the assigned item ID, pinned ledger path and original session root. Work only that item; do not select another or edit live ledger state. Call `ledger_work` with `action: start`, the ID and path. If starting fails, stop and report the exact error.

Use the returned brief and pending findings. Implement in the workspace; verify all required finding checks as well as item tests and acceptance criteria. Follow the evidence and UI capture rules in `references/implementation-flow.md`. Do not run the full test suite before submit; targeted tests for debugging are fine. No intermediate commits. Keep unrelated work out of submission; if that is unsafe, stop.

When the work is ready, call `ledger_work` with `action: verify`, the same ID and path. It runs the ledger's validation scripts. On failure it clears the pass and returns the log path and the last output; read the log, fix the failure and verify again. Then submit with `action: submit`, the same ID, path, a commit message following the rules in `references/implementation-flow.md`, summary and any limitations. The tool creates the work commit. On an uncertain Git or ledger write, stop and report, not retry. Inspect successful output, warnings and `files.out` for omissions. Report any uncommitted or uncertain item changes. Do not work on another item.

## Return contract

Return exactly one JSON object with seven nonempty string fields: `item_id`, `outcome`, `known_state`, `tests`, `commit`, `warnings`, `blocker`. Use `none` where not applicable, `unknown` only when genuinely unknown.

Each closed-vocabulary field holds exactly one value from its listed set, not prose. Fields marked prose hold prose. These are the only two labels, because nothing checks a format pattern inside a prose field; a prose field that must carry one exact value rather than narrative says so on its own line below. State each value set once, here, and label every field with one of these two names wherever this contract is read.

Field form for the worker role:

- `item_id` (prose): must equal the assigned item ID exactly. Identity equality is stated separately from any value set.
- `outcome` (closed set): `submitted`, `blocked`, `failed`. Report submitted only after a successful submit.
- `known_state` (closed set): `review`, `done`, taken from the state the tool returned.
- `tests` (prose): recorded command output and actual results, including the verify result and required finding checks.
- `commit` (prose): one exact value - the commit identifier the tool recorded, or none when no commit was made.
- `warnings` (prose): limitations plus anything omitted compared with the file list the tool reported.
- `blocker` (prose): the precise error, or none on a successful submission.

The two sentinels, `none` and `unknown`, belong to no field's set. Read their meaning per field, never guess, and report what cannot be established as unknown instead of a likely value.

| Field | `none` means | `unknown` means |
| --- | --- | --- |
| `item_id` | nothing applies; the assignment always supplies an ID | no item ID was supplied |
| `outcome` | nothing applies; one outcome is always reportable | the submit result cannot be established |
| `known_state` | nothing applies; a state or unknown is always reportable | the state cannot be read after an uncertain write |
| `tests` | no check ran | results were reported but cannot be verified |
| `commit` | no commit was created | a commit may have succeeded before an error |
| `warnings` | no limitation or omission applies | a change cannot be confirmed committed or omitted |
| `blocker` | no blocker; use it on a successful submission | the failure cause cannot be stated precisely |
