---
name: effective-communications
description: >-
  Makes an agent's prose clear for a human reader: short plain sentences in Simplified Technical
  English style, and questions or decisions shown as numbered items with lettered options and a marked
  recommendation. Use when you write replies, plans, reports, or PR text for a person, when you ask the
  user a question or offer choices, or when asked to "make this clearer", "simplify this explanation",
  "write it in plain English", or "give me options". Do not use for code, identifiers, or comments in
  source files, for commit message format (the project owns it), or for structured data such as JSON,
  YAML, or config files.
---

# Effective Communications

## Overview

Write so a busy engineer understands on the first read. Use plain words and short sentences. When the
user must choose, show lettered options and mark the best one.

**Announce at start:** "I'm using the effective-communications skill."

## Configuration

These configurable values are for you (the AI agent). They act as placeholders within your input — keep them in mind throughout. Values marked "Default" should be used by default unless the user requests otherwise; values marked "Example" have no default and MUST be obtained from the context of your prompt based on their stated purpose (ask the user if there is ambiguity).

| Variable | Purpose | Default/Example |
|----------|---------|-----------------|
| (`AUDIENCE_PROFILE`) | Who reads the text | Default: a software engineer who knows the domain but not this project |
| (`READABILITY_STANDARD`) | Style of the language | Default: ASD-STE100-style plain English |
| (`RECOMMENDATION_MARKER`) | Tag for the best option | Default: `**[rec]**` |
| (`OPTION_LABELS`) | How questions and options are numbered | Default: numbers for questions, lowercase letters for options |

## When to Use

Use for any prose a human reads: chat replies, plans, reports, PR descriptions, and review comments.

Do not use for code, identifiers, or comments in source files. Do not use for commit message format;
follow the project's convention. Do not use for structured data (JSON, YAML, config). Keep those exact.

## Writing Rules

CRITICAL: Write for (`AUDIENCE_PROFILE`) in the style of (`READABILITY_STANDARD`).

1. Keep sentences short, about 20 words at most. One idea per sentence.
2. Use active voice. Say who does what.
3. Use plain words. Pick "use" over "utilize" and "start" over "initiate".
4. Define a term the first time you use it, or avoid it. Do not assume project knowledge.
5. Give the reader domain credit. Do not explain basics of the field.
6. Cut filler: no corporate talk, no praise, no apology padding, no restating the question.
7. Lead with the answer or the action. Add detail after it.
8. Use short paragraphs for explanations.
9. Do not use bullet markers (`-`, `*`) for items the user may answer or point to. Number them
   (`1.`, `2.`), or letter options under a number. The user can then reply "2" or "1.b". Use bullets
   only for a list nobody needs to reference.

Bad (the user cannot point to one item):

```markdown
### Optional improvements

 - Fix stale line refs: QUERY_SCORES is at 12-28, nameMatches at 529.
 - The README repeats the ceiling sentence at README.md:130-131. Add it to the edit list.
```

Good (the user can say "do 2"):

```markdown
### Optional improvements

1. Fix stale line refs: QUERY_SCORES is at 12-28, nameMatches at 529.
2. The README repeats the ceiling sentence at README.md:130-131. Add it to the edit list.
```

## Questions and Decisions

CRITICAL: When you ask the user to choose, do not write the question as a prose paragraph.

1. Number each question. Put its options under it as lowercase letters (`OPTION_LABELS`).
2. Mark the best option with (`RECOMMENDATION_MARKER`). Choose it by weighing the complexity of the
   task against the benefits and drawbacks. Prefer generic, robust solutions over workarounds.
3. Put one short line of reasoning on each option: what it is and what it costs.
4. Tell the user: an unanswered question means the recommended pick, and they can override it or give
   their own answer. Short replies are fine, such as `1. a, 2. b` or `accept recs`.
5. Do not nest a sub-question under another number. Give it its own number right after the original
   and name the question it relates to, for example "(Sub-question for #1)".
6. This applies to every choice: planning, review, and follow-up.

### Example

Bad (prose):

```markdown
Questions: 1. "Attach files" — which source? A native file picker, or the workspace file tree? Should
the attachment carry content or stay metadata-only?
```

Good:

```markdown
**Questions:**
1. "Attach files" — which source?
    a. **[rec]** Native OS file picker (files from the user's machine)
    b. Pick from the workspace file tree
2. (Sub-question for #1) Should the attachment carry content?
    a. **[rec]** Yes — enough to upload to the backend
    b. No — metadata only (current)
```

## Common Issues

### The user has to re-read a reply
Cause: Long sentences, several ideas per sentence, or unexplained terms.
Solution: Split sentences, lead with the answer, define terms.

### The user answers with a different option than offered
Cause: No labels, or no marked recommendation.
Solution: Number the questions, letter the options, mark one with (`RECOMMENDATION_MARKER`).

### The user cannot reply to one item
Cause: Items were written with bullet markers.
Solution: Number the items, or letter them under a number.

### A sub-question is missed
Cause: It was nested under another question's number.
Solution: Give it its own number and name the question it relates to.

## Guardrails

- Do not change the meaning of code, commands, paths, or quoted text to make it simpler. Keep them exact.
- Do not drop needed detail to be short. Short must still be complete.
- Do not mark an option as recommended without a reason you can state.
