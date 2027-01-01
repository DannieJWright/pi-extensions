# Agent-profiles `get` output restructure

Extension: `~/.pi/agent/git/github.com/DannieJWright/pi-extensions/extensions/agent-profiles/`

## Goal

Split the `agent_profile_get` reply into separate content blocks and add `structuredContent` for codemode. Both modes carry the same information. Normal mode reads Markdown blocks. Codemode reads structured JSON.

## Current state

- `renderGetResponse()` in `index.ts` builds one object (`name`, `role`, `risk`, `subagent_types`, `content`, `skills`, `lazySkills`) and returns `toolReply(JSON.stringify(result, null, 2))`.
- The model gets one large JSON string. About 4.3% of it is JSON syntax and escape characters.
- Loaded skills are plain strings with no source information. Agents cannot find a skill's reference files.
- No `outputSchema` is declared, so codemode receives the stringified JSON.

## New output

### Content blocks (what the model sees)

| Block | Contents |
|---|---|
| `[0]` Profile details | The profile Markdown from `renderProfileMarkdown()` plus name, role, risk, subagent types. No skills at all. |
| `[1..N]` One per skill in `profile.skills` | A source header, then the skill Markdown (omitted when `includeContent: false`) |
| `[N+1]` Lazy skills | One block listing every lazy skill with its details and load instruction |

The source header goes at the top of each skill block so agents can resolve the skill's reference files:

```markdown
---
skill_source: path
skill_path: ~/.pi/agent/.../creating-skills/SKILL.md
skill_root: ~/.pi/agent/.../creating-skills/
skill_description: (if set in the profile)
---

<full SKILL.md content>
```

The header is YAML front matter so agents and codemode can parse it the same way they parse a skill file's own frontmatter.

- Neither skills nor lazy skills appear in block `[0]`. Every skill entry gets its own block; lazy skills share a single block.
- A skill that fails to load still gets its own block, with the source header and the warning text in place of the content.
- With `includeContent: false`, skill blocks keep the same shape and count as with `true`, minus the skill Markdown: source header only. The lazy skills block is unchanged.

### `structuredContent` (what codemode sees)

```ts
interface ProfileGetResult {
  profile: {
    name: string;
    role: string;
    risk: Risk;
    subagent_types: string[];
    content: string;        // same Markdown as content block [0]
    // persona, core_mission, when_to_use, boundary_rules,
    // expectations, expertise_keywords, output_standards,
    // self_verification_checklist, as optional fields
  };
  skills: LoadedSkill[];    // one entry per skill block, same order as blocks [1..N]
  lazySkills: LazySkill[];  // one entry per entry in the lazy skills block
}

interface SkillSource {
  source: "path" | "aas";   // how the skill was found
  path?: string;            // set for source "path"
  aasId?: string;           // set for source "aas"
  description?: string;
}

interface LoadedSkill extends SkillSource {
  root?: string;            // skill folder, for resolving reference files
  content?: string;         // the skill Markdown, without the source header; absent when includeContent is false
  warning?: string;         // set when the skill could not be read
}

interface LazySkill extends SkillSource {
  loadInstruction: string;  // how codemode/agents fetch it later
}
```

- Add these types to `schema.ts`, next to `Profile`, `SkillEntry`, and `Risk`.
- Declare a matching `outputSchema` on the `agent_profile_get` tool so codemode receives `structuredContent`.
- Today only path skills are loaded inline; AAS skills are always lazy. `source: "aas"` is kept in the type so inline AAS loading can be added later without a schema change.

## Steps

1. **Types** — add `ProfileGetResult`, `SkillSource`, `LoadedSkill`, and `LazySkill` to `schema.ts`.
2. **Build data first** — change `renderGetResponse()` to build a `ProfileGetResult`, then derive the content blocks from it. One source of truth, so the two modes cannot drift.
3. **Render** — in `render.ts`, add:
   - `renderProfileBlock(result)`: profile Markdown, no skills.
   - `renderSkillBlock(skill, includeContent)`: source header plus skill content (or warning); header only when `includeContent` is false.
   - `renderLazySkillsBlock(result)`: all lazy skills with details and load instructions.
4. **Reply** — return `{ content: [profileBlock, ...skillBlocks, lazySkillsBlock], structuredContent: result, details: {} }`.
5. **Schema** — add the `outputSchema` to the tool registration in `index.ts`.
6. **Persona text** — check that the wording in `render.ts` (lines 8–9, "Load each skill in the 'lazySkill' field…") still matches the new layout, and update it if not.
7. **Tests** — update `index.test.ts` and `render.test.ts`:
   - Content has 1 + N + 1 blocks; block `[0]` contains no skill text.
   - Each skill block starts with the source header and includes the path.
   - `structuredContent` matches the blocks: same skills, same order, same text, plus a `lazySkills` array.
   - A missing skill file produces a block with the warning and `warning` set in structured output.
   - `includeContent: false` keeps the same block count and shape, with skill blocks carrying only the source header.
8. **Verify** — run `just_test`.

## Out of scope

- The `list`, `search`, and `validate` tools keep their current JSON replies.
- No inline loading of AAS skill content.

