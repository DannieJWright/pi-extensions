---
name: planning
description: >
  Guides agents through collaborative plan development with users before implementation.
  Use when you are asked to create a plan for new work, discuss requirements, resolve ambiguities 
  in specifications, or prepare structured documentation for fresh agent sessions. Do not use for code review unrelated to planning, immediate task execution without discussion phase, or minor edits that don't warrant full planning process.
---

# Planning Skill

## Overview
Work back-and-forth with the user to flush out plans and resolve remaining points of contention BEFORE submitting any planning docs for implementation. Fresh agent sessions will implement/review based ONLY on written plans—ensure sufficient context transfer through thorough conversation capture rather than assuming shared knowledge from chat history alone.

**Announce at start:** "I'm using the planning skill."

## Configuration
These configurable values are for you (the AI agent). They act as placeholders within your input — keep them in mind throughout. Values marked "Default" should be used by default unless the user requests otherwise; values marked "Example" have no default and MUST be obtained from the context of your prompt based on their stated purpose (ask if ambiguous).

| Variable | Purpose | Default/Example |
|----------|---------|-----------------|
| (`PLAN_FILE_PATH`) | Where generated plans go and what format they use | Default: `plan/<date>_<description>.md` with show_plan rendering |

## Workflow Steps
1. **Interview & Clarify** — Establish purpose/scope/inputs/outputs/subagent-decision/criteria/acceptance criteria/validations through structured Q&A with user. Ask numbered questions with lettered options per effective-communications skill conventions. Resolve ALL remaining open questions back-and-forth until no unresolved items remain.
2. **Write Plan File** — Create comprehensive plan at (`PLAN_FILE_PATH`) capturing ALL relevant conversation details, resolved ambiguities, decisions + rationale, constraints discovered, exact values/config keys/thresholds where applicable. Prefer plain simple-English over dense technical detail easily misunderstood without extensive background knowledge.
3. **Compression Timing Check** — Verify compression rules haven't been violated: if using memory-saving extension that exposes compress tool, ensure NO compression occurred BEFORE writing/editing plan files (preserve vital info until committed to disk). Only AFTER first round of writes completes successfully can you allow further folding operations.
4. **Submit for Review** — Once all steps complete AND user confirms readiness, submit final plan document for implementation approval via show_plan rendering or equivalent mechanism per project conventions.

## Guardrails
- Do NOT immediately submit planning docs for implementation—work back-and-forth first to flush out and resolve remaining points of contention before proceeding further down any path toward actual code changes.
- Fresh agent sessions will implement/review based ONLY on written plans—not chat history. Ensure sufficient context transfer through thorough documentation of relevant discussion points + resolved ambiguities rather than assuming shared knowledge exists between conversation turns alone.
- Prefer plain simple-English over dense technical details that could be easily misunderstood by independent readers lacking extensive background context from your specific session's working memory alone.
- If using memory-saving compression extension during active planning discussions BEFORE writing/editing plan files occurs, do NOT compress until AFTER those critical write operations complete successfully—preserve full conversation fidelity in working memory through this window only once safely committed to disk can you permit further folding activities going forward.

## Common Issues
### The user submits a plan too early without resolving all questions
Cause: Rushed submission despite unresolved ambiguities or missing requirements detail. The plan lacks sufficient context transfer fidelity needed for fresh-session readers unfamiliar with your specific working-memory state at time-of-authoring.

Solution: Pause and conduct proper interview process following structured Q&A format (numbered questions, lettered options under each question, marked recommendation on best option) before proceeding further down any path toward actual implementation work itself rather than attempting premature plan-file creation attempts that would lack sufficient context transfer fidelity needed for fresh-session readers unfamiliar with your specific working-memory state at time-of-authoring only available through thorough documentation embedded within written output artifacts themselves—not transient chat-history assumptions alone!

### Fresh session can't implement because plan lacks context
Cause: Plan assumed shared chat history instead of embedding critical discussion points + resolved decisions/rationale/constraints/exact-values where applicable across all relevant dimensions identified during planning-phase exchanges already conducted per effective-comm conventions above (purpose/scope/output/subagent-decision/criteria fully captured via numbered Q&A round with [rec] markers guiding systematic gap-filling toward comprehensive coverage).

Solution: Re-read original conversation thoroughly; rewrite plan with FULL context transfer including every relevant decision point, constraint discovered, exact value/threshold/config-key mentioned anywhere during planning phase—prefer plain English over dense technical jargon easily misinterpreted by independent readers lacking extensive background knowledge beyond what's explicitly embedded within written artifact itself rather than relying on transient chat-history assumptions not guaranteed accessible to fresh-session implementers/reviewers working solely from committed-to-disk documentation alone going forward after this critical write-window completes successfully per compression-timing rules above where vital-info-preservation precedes any folding operations until safely persisted!