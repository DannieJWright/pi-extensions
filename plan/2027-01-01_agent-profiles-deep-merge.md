# Agent-profiles: deep merge of consumer overrides

Extension: `extensions/agent-profiles/` in this repository.

## Goal

A consumer profile file that has the same `name` as an already loaded profile must **deep merge** into
it, not replace it. The core of each profile stays in this repository. Consumers add to it (for
example, extra skills) or remove parts of it with suffixed keys.

## Current state

1. `load.ts` loads the bundled `profiles/` directory first. Then it loads each `profile_dirs` entry
   from `~/.pi/agent/agent-profiles.yaml`, in order.
2. `loadProfiles` keys profiles by lowercase `name`. A later file with the same name **replaces** the
   earlier profile (`profilesBy.set(...)`).
3. `loadProfileFile` runs the full `validateProfile` on every file. An override file must therefore
   repeat every required field today.
4. The README ("Loading and overrides", item 3) says a later profile replaces an earlier one. The
   README intro says `load.ts` "merges overrides", which the code does not do.

## Decisions

These come from the planning discussion with the user.

1. **Override detection.** A file is an override when its `name` matches (case-insensitive) a
   profile loaded from an earlier directory. Otherwise it is a new profile and must be a complete,
   valid profile, as today.
2. **Layering.** Directories still load in order: bundled, then each `profile_dirs` entry. Each
   override merges into the result so far. A second override of the same profile merges on top of
   the first.
3. **Key suffixes.** A field key can carry a suffix:
    a. `key` — replace the value.
    b. `key+` — append to the value.
    c. `key-` — remove items from the value (lists only).
4. **Apply order in one file:** `key` first, then `key+`, then `key-`. A `key+` or `key-` without
   `key` starts from the current value.
5. **Default for lists is replace.** A plain `key:` replaces the whole list.
6. **Append does not deduplicate.** `key+` appends items as given. KISS; duplicates are the
   consumer's choice.
7. **Backward compatible.** A full-copy override file only uses plain keys, so it still gives the
   same result as a full replacement. No consumer action is needed.
8. **`null` clears a value.** A plain `key: null` removes the field from the merged profile. This
   works for strings, lists, and the `risk` mapping, and for the fields inside `risk`. See
   "Clearing with `null`" below.

## Clearing with `null`

1. YAML writes null as `null`, `~`, or an empty value (`key:`). All three parse to `null` and clear
   the field.
2. YAML has no `undefined` value. The text `undefined` is an ordinary string and is **not** a
   sentinel, so real text can never clear a field by accident.
3. Only the plain key clears. `key+: null` and `key-: null` are refused by the partial check.
4. Clearing follows the apply order: `key: null` runs first, then `key+` and `key-` run on the
   cleared (empty) value. So `skills: null` plus `skills+: [...]` gives only the new skills.
5. Clearing inside `risk` works the same: `risk: { reason: null }` clears only `reason`;
   `risk: null` clears the whole mapping.
6. Clearing an optional field (`when_to_use`, `content`, `output_standards`, `expertise_keywords`,
   `self_verification_checklist`) removes it. The rendered profile then leaves out that section.
7. Clearing a required field fails the merged-result validation, so the override file is skipped
   (see Validation). Required fields are `name`, `role`, `persona`, `core_mission`, `skills`,
   `boundary_rules`, `expectations`, `risk` with both inner fields, and `subagent_types`.
8. `name: null` is refused: `name` is the identity of the override.

Example:

```yaml
# consumer override: drop the bundled checklist and all bundled skills, then add one skill
name: elma
self_verification_checklist: ~
skills: null
skills+:
  - aas: typescript-pro
```
## Merge rules per field

| Field | Type | `key` | `key+` | `key-` |
| --- | --- | --- | --- | --- |
| `name` | string | must match base (identity); `null` refused | refused | refused |
| `role` | string | replace or clear | refused | refused |
| `persona` | string | replace or clear | append | refused |
| `core_mission` | string | replace or clear | append | refused |
| `when_to_use` | string | replace or clear | append | refused |
| `content` | string | replace or clear | append | refused |
| `risk` | mapping | deep merge or clear (see below) | refused | refused |
| `subagent_types` | list of strings | replace or clear | append | remove |
| `skills` | list of skill entries | replace or clear | append | remove |
| `boundary_rules` | list of strings | replace or clear | append | remove |
| `expectations` | list of strings | replace or clear | append | remove |
| `output_standards` | list of strings | replace or clear | append | remove |
| `expertise_keywords` | list of strings | replace or clear | append | remove |
| `self_verification_checklist` | list of strings | replace or clear | append | remove |

### Strings

1. `key+` joins the base text and the new text with one blank line (`"\n\n"`). This keeps Markdown
   paragraphs and sections apart in `content` and reads as a new paragraph in `persona`.
2. If the base value is absent (an optional field such as `when_to_use` or `content`), `key+` sets the
   value.
3. `key-` on a string is refused. The user asked for replace and append only on strings.

### `risk`

`risk` is a mapping with two string fields: `value` (one of `none`, `safe`, `critical`, `offensive`)
and `reason`. It deep merges:

1. A `risk` mapping in the override merges into the base `risk` field by field. A field the override
   leaves out keeps its base value.
2. Inside `risk`, `value` and `reason` follow the string rules: `reason: x` replaces,
   `reason+: x` appends.
3. No special case for `value+`. Appending to `value` produces a value outside the allowed set, and
   the merged-result validation refuses it.

Example:

```yaml
# consumer override
name: elma
risk:
  reason+: "Consumer note: used only on internal repositories."
```

### Lists

1. Plain strings are removed by exact match.
2. Skill entries are removed by identity: an entry with `aas: <id>` removes the base entry with the
   same `aas`, and an entry with `path: <p>` removes the base entry with the same `path`. The
   `description` is ignored when matching.
3. A `key-` item that matches nothing is not an error. It is ignored.

Example from the user:

```yaml
# base
boundary_rules: [Foo, bar, baz]
# override
boundary_rules+: [bat]
boundary_rules-: [baz]
# result
boundary_rules: [Foo, bar, bat]
```

Skills example:

```yaml
# consumer override for the bundled elma profile
name: elma
skills+:
  - aas: typescript-pro
    description: project language
skills-:
  - aas: skill-security-audit
```

## Validation

1. **New profile files** (no name match) keep today's full `validateProfile` check. A suffixed key
   in a new profile file is refused as an unknown field.
2. **Override files** get a partial check before the merge:
    a. Each key is a known field, optionally with an allowed suffix from the table above.
    b. Each present value has the right type (string, list of strings, skill entries, or the `risk`
       mapping with allowed inner keys).
    c. Required fields may be absent.
    d. A plain key may be `null` (except `name`); `key+` and `key-` may not.
3. **Merged result.** After each merge, and before the next layer merges, run the full
   `validateProfile` on the result. Today `validateProfile` does not require `risk` or
   `subagent_types`, although the README lists both as required and the renderer reads both.
   Make both required in `validateProfile`, so clearing them with `null` is refused. All bundled
   profiles already have both fields.
4. **On failure** (partial check or merged result), skip the override file. Keep the profile as it
   was before that file, and add the file to `skipped` with the reasons. This matches today's
   handling of invalid files, so `agent_profile_list`, `agent_profile_search`, and
   `agent_profile_validate` report it without new output shapes.
5. **`agent_profile_validate` with `path`.** When a checked file's `name` matches a bundled profile,
   check it as an override against that bundled profile: partial check, then merged-result check.
   Otherwise check it as a new profile, as today.

## Code layout

1. **New module `merge.ts`.** It owns the suffix rules, the field table, and the merge:
    a. `mergeProfile(base: Profile, override: Record<string, unknown>): Profile`, a pure function.
    b. `validateOverride(filePath: string, override: unknown): ValidationResult` for the partial
       check.
    c. The field table lives here once. `validate.ts` and `load.ts` read it; they do not repeat the
       field lists for suffix handling.
2. **`load.ts`.** In `loadProfiles`, parse each file, then choose a path:
    a. Name matches an earlier profile: `validateOverride`, then `mergeProfile`, then
       `validateProfile` on the result.
    b. No match: today's path (`validateProfile`, then add).
    c. Keep the recorded `filePath` of the last file that changed the profile, and record every file
       that contributed (for example `sources: string[]` on `LoadedProfile`), so problems name the
       right file.
3. **`index.ts`.** Update the `path` branch of `agent_profile_validate` per Validation item 5. Tool
   parameters and output shapes do not change.

## Steps

1. Add `merge.ts` with the field table, `mergeProfile`, and `validateOverride`.
2. Change `loadProfiles` in `load.ts` to detect overrides and merge them as above.
3. Update the `path` branch of `agent_profile_validate` in `index.ts`.
4. Tests in a new `merge.test.ts`, plus updates to `load.test.ts` and `index.test.ts`. Use temporary
   directories and an injected `home` only; never read the real home directory:
    a. String replace, string append (with the `"\n\n"` join), append to an absent optional field.
    b. `name+`, `role+`, and `persona-` are refused.
    c. List replace, `+`, `-`, and all three in one file in the order replace, append, remove
       (the user's `[Foo, bar, baz]` example).
    d. Skill removal by `aas` and by `path`, ignoring `description`.
    e. A `-` item that matches nothing is ignored.
    f. `risk` deep merge: `reason+` appends, `value` replaces, omitted fields keep base values;
       `value+` is refused by the merged-result check.
    g. A partial override file (only `name` and `skills+`) loads and merges.
    h. A full-copy override gives the same result as before (backward compatibility).
    i. Two override directories layer in order.
    j. An invalid override is skipped, the base profile survives, and the file appears in
       `skipped`.
    k. A suffixed key in a new (non-matching) profile file is refused.
    l. `agent_profile_validate` with `path` on an override file checks it against the bundled
       profile.
    m. `null`, `~`, and an empty value each clear an optional string, an optional list, and a
       field inside `risk`.
    n. `skills: null` with `skills+` gives only the new skills.
    o. Clearing a required field (for example `persona: null`, `risk: null`, or
       `subagent_types: ~`) skips the override and keeps the base profile.
    p. `name: null`, `skills+: null`, and `skills-: null` are refused.
    q. The string `undefined` is kept as text, not treated as a sentinel.
    r. A new profile file without `risk` or `subagent_types` is now refused.
5. Update `extensions/agent-profiles/README.md`, "Loading and overrides": document override
   detection, the field table, the suffixes and their order, the string join, `risk` deep merge,
   clearing with `null`, skill identity for removal, and the validation and skip behaviour. Fix
   item 3, which says later profiles replace earlier ones.
6. Add a `CHANGELOG.md` entry under Unreleased, "Changed": consumer profile files with the same name
   as a loaded profile now deep merge instead of replacing it, support `key+` and `key-` suffixes,
   and clear a field with `null`. Note that full-copy overrides keep working, and that an override
   whose merged result is invalid is skipped and reported. Add a second entry: a profile without
   `risk` or `subagent_types` is now refused. Do not quote error message text.
7. Run `just test` and `just typecheck` through the just tools.

## Out of scope

1. No change to the four tools' parameters or output shapes.
2. No `key-` for strings and no suffixes for `name` or `role`.
3. No deduplication on append.
4. No new bundled profiles.
5. Skill sets (still deferred in `docs/followups.md`).
