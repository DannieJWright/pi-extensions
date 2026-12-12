# Orchestrator Workflow

The order of a run. Rules belong to their owners: routing and the parallel ceiling to `SKILL.md`, scoring to
`resources/query-rules.md`, config shape to `resources/config-format.md`. This file owns the order itself and
the labeling rule in step 5, and it does not restate the other rules.

1. Invoke any subagent skill available to you, so you know which roles and tools you actually have. This skill
   defines neither roles nor dispatch mechanics.
2. Read the resource files as `SKILL.md` directs: as needed.
3. Run `orchestrate_check` at the start of the process to learn what is available: names, tags, roles,
   effective defaults, and which roots were read. Never guess a role, tag, or name.
4. Extract signals per role from the user's phrasing as single-word terms, using the term definition in
   `resources/query-rules.md`, taken from the tag inventory reported in step 3 rather than invented. Put them
   in each query's `tags`; the label names the query and carries no signal. Keep signals separated by role —
   one query per role.
5. Build one call per tool needed, following the routing rule in `SKILL.md`. A mixed request needs both tools,
   so that is two calls. Give every query a unique label naming the role or purpose it serves, for example
   `worker` or `reviewer-security`, and use the same label in both tools for a mixed request. Match result
   rows back to roles by label, because positional ids are scoped to one call.
6. Read the results and apply the decision rule in `resources/query-rules.md`.
7. Apply the parallel ceiling stated in `SKILL.md`: run children in waves when more are needed than one row
   allows, and say where queueing happened.
8. Dispatch through the working project's subagent tooling, passing each role's resolved values forward with
   the work it leads - provider name, model id, thinking level, and any extra settings - matched to the role by
   its label, and say plainly when a value was not resolved.
