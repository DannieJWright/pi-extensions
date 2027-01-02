# Agent profiles

Loads agent profiles from YAML files and answers them through four JSON tools:
`agent_profile_get`, `agent_profile_list`, `agent_profile_search`, and
`agent_profile_validate`. One `agent_profile_get` call returns the full profile plus the full text
of its custom skills, replacing the multi-step `agent-profiles` skill flow that required reading a
routing table, a Markdown profile, and loading each assigned skill with separate calls.

The extension owns profile lookup and rendering only. It does not dispatch work or launch
subagents. Profiles are paired with subagent types but are not subagent types themselves.

Logic is split by responsibility into modules that are testable without a Pi session: `index.ts`
registers the four tools; `schema.ts` holds the profile types and field validation; `load.ts` finds
the profile directories, reads YAML with the `yaml` package, and applies deep-merge overrides; `merge.ts`
owns the field table and merge logic; `render.ts` builds the Markdown output; `search.ts` scores
keyword matches; `validate.ts` turns validation rules into a problem list. Sample profiles for Elma,
Holly, and Ryan ship in `profiles/`.

## Profile schema

One file holds one profile. The file name should match `name`, but this is not required.

```yaml
name: elma                          # required, string, unique among loaded profiles (case-insensitive)
role: Skill & Agent Authoring Specialist   # required, string
risk:                               # required, object with value and reason
  value: critical                   # one of: none, safe, critical, offensive
  reason: derived from highest-ranked skill: writing-skills = critical
persona: >-                         # required, string
  You are a skill and agent authoring specialist. ...
core_mission: >-                    # required, string
  Author, audit, and validate agent skills and profiles ...
when_to_use: >-                     # optional, string, one line for the orchestrator
  Creating, editing, or auditing skills and agent profiles.
subagent_types: [worker, reviewer]  # required, non-empty list of strings
skills:                             # required, non-empty list
  - aas: prompt-engineering         # catalog skill: AAS id
    description: Design and debug prompts for consistency and cost
  - path: ~/.pi/agent/git/github.com/DannieJWright/pi-extensions/skills/creating-skills/SKILL.md
    description: The authoring workflow this profile follows   # custom skill: full path
boundary_rules:                     # required, list of strings
  - Does NOT write application or frontend code -> hand off to `nathan`
output_standards:                   # optional, list of strings
  - Findings are severity-ordered with evidence paths (file + line).
expectations:                       # required, list of strings (rendered as a numbered list)
  - Use creating-skills as the primary skill for creating or editing any agent skill.
expertise_keywords:                 # optional, list of strings
  - Skill authoring
self_verification_checklist:        # optional, list of strings (rendered as "- [ ]")
  - Pre-deploy checklist run against any modified skill
content: |                          # optional, free-form Markdown appended to the profile
  ## Roster Knowledge
  | Profile | Strengths | Boundaries |
  ...
```

Rules for skill entries:

1. Each entry has exactly one of `aas` or `path`.
2. `description` is optional on both kinds.
3. A `path` must be absolute (starts with `/`) or start with `~/`.

### Override merge rules

Consumer profile files that share a `name` with an already-loaded profile deep merge into it. The
field table below defines the allowed operations per field. Suffixes on a key change the operation:

- Plain key (`key`): replace the value.
- Suffix `+` (`key+`): append to the value.
- Suffix `-` (`key-`): remove items from the value (lists only).

Within one override file, plain keys apply first, then `key+`, then `key-`. A `key+` or `key-`
without a plain `key` starts from the current value.

| Field | Type | `key` | `key+` | `key-` |
| --- | --- | --- | --- | --- |
| `name` | string | must match base (identity); `null` refused | refused | refused |
| `role` | string | replace or clear | refused | refused |
| `persona` | string | replace or clear | append | refused |
| `core_mission` | string | replace or clear | append | refused |
| `when_to_use` | string | replace or clear | append | refused |
| `content` | string | replace or clear | append | refused |
| `risk` | mapping | deep merge or clear | refused | refused |
| `subagent_types` | list of strings | replace or clear | append | remove |
| `skills` | list of skill entries | replace or clear | append | remove |
| `boundary_rules` | list of strings | replace or clear | append | remove |
| `expectations` | list of strings | replace or clear | append | remove |
| `output_standards` | list of strings | replace or clear | append | remove |
| `expertise_keywords` | list of strings | replace or clear | append | remove |
| `self_verification_checklist` | list of strings | replace or clear | append | remove |

**Strings:** `key+` joins the base text and the new text with one blank line (`"\n\n"`). If the base
value is absent, `key+` sets the value. `key-` on a string is refused.

**`risk`:** deep merges field by field. Omitted inner fields keep their base value. Inside `risk`,
`value` and `reason` follow the string rules (`reason: x` replaces, `reason+: x` appends). No special
case for `value+`; appending to `value` yields a value outside the allowed set and the merged-result
check refuses it.

**Lists:** plain strings are removed by exact match. Skill entries are removed by identity: an entry
with `aas: <id>` removes the base entry with the same `aas`, and an entry with `path: <p>` removes
the base entry with the same `path`. The `description` is ignored when matching. A `key-` item that
matches nothing is ignored.

**Clearing with `null`:** YAML writes null as `null`, `~`, or an empty value (`key:`). All three
parse to null and clear the field. Only the plain key clears; `key+: null` and `key-: null` are
refused by the partial check. Clearing follows the apply order: `key: null` runs first, then `key+`
and `key-` run on the cleared (empty) value. Clearing inside `risk` works the same: `risk: { reason:
null }` clears only `reason`; `risk: null` clears the whole mapping. Clearing an optional field
removes it from the rendered profile. Clearing a required field fails the merged-result validation,
so the override file is skipped.

## Loading and overrides

1. The bundled directory is `extensions/agent-profiles/profiles/`, resolved relative to the module
   file.
2. An optional config file at `~/.pi/agent/agent-profiles.yaml` can add more directories:

   ```yaml
   profile_dirs:
     - ~/my-profiles
   ```

   `~/` is expanded in these directory paths to read them.
3. Directories load in order: bundled first, then each `profile_dirs` entry. A later profile with
   the same `name` (case-insensitive) as a profile loaded from an earlier directory deep merges into
   it instead of replacing it. The merge rules are in [merge.ts](merge.ts) and summarized below.
4. The extension reads `*.yaml` and `*.yml` files. It does not search subdirectories.
5. Profiles load fresh on each tool call. The data is small, and fresh loads mean edits appear
   without a restart.
6. Loading and `agent_profile_get` skip invalid files, but `agent_profile_list` and
   `agent_profile_search` mention the skipped files at the end of their output. `agent_profile_validate`
   gives the details.

## Tool contracts

All tools return JSON output. Errors are tool errors with a clear message, not thrown stack traces.

### `agent_profile_get`

Input: `{ name?, role?, includeContent? }`. `name` and `role` are strings; `includeContent` is a
boolean defaulting to `true`. Exactly one of `name` or `role` must be given; otherwise the call is a
tool error. The match is exact, case-insensitive, and whitespace-insensitive. A role that matches more than one profile is an
error that lists the matching names. If nothing matches, the error lists the available names.

Reported shape per call:

- `name`, `role`, `risk` (object with `value` and `reason`), and `subagent_types` (array) as
  top-level fields.
- `content`: a single Markdown string containing all profile sections except the Skills section —
  the "How to use this profile" preamble, Persona, Core Mission, When to Use, Subagent Types,
  Boundary Rules, Output Standards, Expectations (numbered), Expertise Keywords, Self-Verification
  Checklist, and the profile's `content` field inserted as written. Empty optional sections are left
  out. The preamble tells the agent to speak in the first person, follow the persona, follow the
  boundary rules, and load each AAS skill as instructed in `lazySkills`.
- `skills`: an array of strings. Each string is the full Markdown content of one loaded custom
  skill when `includeContent` is `true` (`~/` expanded to the home directory to read the file). If a
  custom skill file cannot be read, a warning string such as
  `"⚠️ Could not read <path>: <reason>"` is included in the array and the call continues; the whole
  call does not fail.
- `lazySkills`: an array of strings for skills that are not fully loaded. For each AAS skill:
  `"AAS/<id>: Load with mcp__aas_core__get_skill({ id: '<id>', includeContent: true })"`. For each
  custom skill when `includeContent` is `false`: a string with the path and description.

The `content` field always includes subagent types, so the short form (`includeContent: false`) also
includes them. With `includeContent: false`, `skills` is empty and custom skills appear only in
`lazySkills`.

### `agent_profile_list`

Input: `{}`. No parameters.

Reported shape per call: a `profiles` array. Each profile object has `name`, `role`, `when_to_use`,
and `subagent_types`. Sorted by name. If any profiles were skipped (invalid), a `skipped` array with
the file names and reasons is included.

### `agent_profile_search`

Input: `{ query, limit? }`. `query` is a required string; `limit` is a number defaulting to `5`.

The query is split into lowercase terms using whitespace and punctuation as separators. Each profile
is scored by summing the weights for each term found in each field, using a case-insensitive
substring match:

| Field                     | Weight |
| ------------------------- | ------ |
| name (exact term match)   | 10     |
| role                      | 6      |
| expertise_keywords        | 3      |
| when_to_use               | 2      |
| core_mission              | 1      |

Reported shape per call: a `results` array. Each result has `name`, `role`, `score`, and
`when_to_use`. Sorted by score (highest first, then by name), up to `limit`. If nothing scores, the
output carries a `message` field and a `names` array with all profile names.

### `agent_profile_validate`

Input: `{ path? }`. `path` is an optional string that validates one file or directory instead of all
loaded profiles.

Checks:

1. Each file parses with the `yaml` package. Parse errors are reported with the file name.
2. The top level is a mapping.
3. Required fields are present and are non-empty strings or lists: `name`, `role`, `persona`,
   `core_mission`, `skills`, `boundary_rules`, `expectations`. `risk` and `subagent_types` are also
   required (see items 4 and 5).
4. `risk` is an object with `value` (one of `none`, `safe`, `critical`, `offensive`) and `reason`
   (non-empty string).
5. `subagent_types` is a non-empty list of strings.
6. Each optional field, when present, has the right type: `when_to_use` and `content` are strings;
   `output_standards`, `expertise_keywords`, and `self_verification_checklist` are lists of strings.
7. Each skill entry has exactly one of `aas` or `path`.
8. An `aas` value matches `^[A-Za-z0-9][A-Za-z0-9._-]*$`. The extension does not look it up in the
   catalog.
9. A `path` value is absolute or starts with `~/`. The extension does not expand it or check that it
   exists.
10. Unknown top-level keys are warnings, not errors.

When `path` points to a file whose `name` matches a bundled profile, the file is checked as an
override against that bundled profile: a partial check (known fields, allowed suffixes, value types,
null rules) followed by a merged-result check (full `validateProfile` on the merged profile). When
the `name` does not match any bundled profile, the file is checked as a new profile, as before.

Not checked (by decision): that boundary handoff targets exist in the roster, the lowercase rule for
names, and that skill files exist.

Reported shape per call: a `valid` boolean, and if not valid, a `problems` array with objects having
`file`, `field`, and `message` fields, with errors first and then warnings.

## Orchestrator workflow

1. The orchestrator calls `agent_profile_list` or `agent_profile_search` to choose a profile.
2. It delegates the task with an explicit instruction: "Call `agent_profile_get` with name `<name>`,
   then do the task in that role."
3. The subagent gets its role, its rules, and the full custom-skill content in one call. It then
   loads the AAS skills as the output instructs.
4. The subagent raises blockers to the orchestrator. The orchestrator delegates follow-up work to the
   right profile.

## Known limitations

- `agent_profile_validate` currently accepts arbitrary paths without directory restriction.

## Notes

- Read-only. No tool writes the profiles, the config, or any file; nothing here changes a session
  setting.
- The extension reads YAML with the `yaml` npm package as a runtime dependency. It does not use
  `lib/yaml.ts`.
- Tests inject the home directory and the config path so they never read the real home directory.
- Deferred work (skill sets, migrating the other profiles, retiring the skill-based routing, inlining
  AAS content, validation extras) is listed in [docs/followups.md](docs/followups.md).