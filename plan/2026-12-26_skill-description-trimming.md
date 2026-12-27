# Skill and Tool Description Trimming

## Goal

Update skill and tool descriptions to be concise and consistent. Each description should have three one-sentence parts: what it does, when to invoke it, and when NOT to invoke it. This preserves context space while maintaining clear trigger conditions.

## Changes

### 1. Update creating-skills skill

**Files:** `skills/creating-skills/resources/authoring-guide.md`, `skills/creating-skills/SKILL.md`

**authoring-guide.md section 1:**
- Replace `[What it does] + [When to use it] + [Key capabilities]` with `[What it does] + [When to invoke it] + [When NOT to invoke it]`
- Update YAML example to show the three-part structure
- Update description requirements:
  - MUST contain THREE parts: what it does (high level, one sentence), when to invoke it (phrases and conditions), when NOT to invoke it (specific topics that might trigger but shouldn't apply)
  - Keep 1024 character limit, add guidance: "Aim for concise — one sentence per component"

**SKILL.md guardrails:**
- Update guardrail to require all three parts: "what it does, when to invoke it, and when NOT to invoke it (each as one concise sentence)"

### 2. Review existing skills and tool descriptions

**Strategy:** Use subagents to gather current descriptions from:
- All skills in `skills/*/SKILL.md` (frontmatter `description` field)
- All tool definitions in `extensions/*/index.ts` (tool `description` fields)

**Subagent task:** For each skill/tool, extract the current description and compare it against the new three-part structure. Identify:
- Missing "when NOT to invoke" section
- Overly long descriptions (more than one sentence per part)
- Descriptions that don't match the new structure

**Output:** A table listing each skill/tool with:
- Current description (truncated if needed)
- Issues found (missing parts, too long, wrong structure)
- Suggested rewrite following the three-part format

### 3. Present findings to user for review

Show the user the table of current descriptions with suggested changes. Let them approve, reject, or modify each suggestion before we proceed to implementation.

**Findings from subagents:**

**Skills (8 total):**
- **agent-orchestration**: Has extra "Key capabilities" section; description is very long. Suggested: Remove "Key capabilities" section, keep concise three-part structure.
- **before-after-capture**: Missing "when NOT to invoke" section. Suggested: Add "Do not use for non-UI changes, backend-only work, or when screenshots are not needed."
- **creating-skills**: Missing "when NOT to invoke" section. Suggested: Add "Do not use for simple file creation tasks, editing non-skill code files, or running validation without creating a skill." (Note: We DO want to use creating-skills for editing existing skills too, so that should NOT be in the "when NOT to invoke" section.)
- **effective-communications**: ✓ Good structure. No changes needed.
- **feature-ledger**: ✓ Good structure. No changes needed.
- **justfile-recipes**: ✓ Good structure (though "when to invoke" is long with many triggers). No changes needed.
- **model-organization**: ✓ Good structure. No changes needed.
- **testing**: ✓ Good structure. No changes needed.

**Tools (16 total across 4 extensions):**
All tools need updates to follow the three-part structure with clear trigger conditions:
- **agent-orchestration** (3 tools): orchestrate_providers, orchestrate_complexities, orchestrate_check — Missing clear "when to invoke" and "when NOT to invoke" sections.
- **feature-ledger** (6 tools): ledger_get_feature, ledger_orchestrate, ledger_release_claim, ledger_check, ledger_work, ledger_review — Missing clear "when to invoke" and "when NOT to invoke" sections. All descriptions are very long with path resolution details.
- **git-tools** (4 tools): git_r_diff, git_r_status, git_r_log, git_r_show — Missing "when to invoke" and "when NOT to invoke". Descriptions are terse but lack trigger conditions.
- **ui-capture** (3 tools): capture_server, capture_run, capture_check — Missing "when to invoke" and "when NOT to invoke" sections.

### 4. Update approved skills and tools

Once the user approves the suggested changes:
- Update each skill's SKILL.md frontmatter description
- Update each tool's description in extensions/*/index.ts
- Verify all descriptions follow the three-part structure and are concise

## Execution order

1. Update creating-skills skill (authoring-guide.md + SKILL.md) — this defines the rules
2. Launch subagents to gather and analyze current descriptions
3. Present findings table to user for review
4. Apply approved changes to skills and tools

## Notes

- The creating-skills update should happen first so the rules are clear before we review existing descriptions
- Subagents can work in parallel on different skill/tool groups
- User review is required before applying changes to existing skills/tools