---
name: justfile-recipes
description: >
  Writes or changes a project's justfile recipes in one consistent shape so `just --list` explains each
  recipe and pass-through arguments reach the command a recipe guards. Use when you add or change
  justfile recipes, combine several similar test recipes into one, review a justfile diff, or fix why
  flags and pass-through arguments do not arrive. Triggers: "add a just recipe", "change the test
  recipe", "combine the unit, integration and service test recipes", "make --force work as a flag",
  "why do my pytest flags not reach pytest", "review my justfile". Do not use for running commands
  through existing recipes, for shell scripts or Makefiles, or for a project whose justfile follows
  different conventions.
---

# Justfile Recipes

## Overview

Keep every recipe in a project's justfile in one shape, so `just --list` reads well and pass-through arguments reach the guarded command. The rules themselves live in `resources/writing-flow.md`; this file only decides what to read and when.

**Announce at start:** "I'm using the justfile-recipes skill."

Every recipe name used below is an example of a recipe in the project being worked on. That project defines its own recipe names, tool names, and environment variables; substitute them. Nothing here tells you to run a recipe owned by the repository that ships this skill.

## Resources (paths relative to this skill root)

| Path | Read when |
|---|---|
| `resources/writing-flow.md` | Writing, editing, or reviewing a recipe — it owns the rules, and its Completion Checklist is the gate before finishing. Load first. |
| `resources/example-justfile.md` | Writing a recipe from scratch or checking one against a complete worked example. Load only when `resources/writing-flow.md` directs you to compare; never preload it. |

## When to Use

Use this skill when a project uses a justfile and you are adding, changing, or reviewing its recipes — including folding several similar single-action recipes into one, fixing a flag that does not reach the command it guards, or making a recipe read correctly in `just --list`.

Do not use it to run commands through recipes that already exist, for shell scripts or Makefiles, or for a project whose justfile follows a different house style. In that project, follow its conventions.

## Workflow

1. Read `resources/writing-flow.md` before writing or changing a recipe.
2. Apply its rules using the working project's own recipe names, tool names, and environment variables.
3. Run the Completion Checklist in `resources/writing-flow.md` before finishing.

## Common Issues

### Pass-through flags are swallowed by the recipe
Cause: A recipe with a flag received pass-through flags before `--`, so `just` read them as its own.
Solution: Put pass-through flags after `--` and say so in the doc comment (rule 7). Re-run with `just -n` to see what the recipe receives.

### An action value is rejected or matches unexpectedly
Cause: An unescaped regex character in `pattern`, such as `unit+integration` read as a quantifier.
Solution: Escape it (`unit\+integration`) and keep `help` listing every option in the same words the pattern accepts (rule 2).

### A blank argument reaches the guarded command
Cause: `just` supplies one empty entry for an empty variadic default, and a recipe without a long-option attribute keeps the literal `--` as an entry too.
Solution: Drop empty entries and any literal `--` before building the command array (rule 7), then append and execute through a length-checked, fully quoted expansion.

### A multi-word pass-through value arrives as several arguments
Cause: The array expansion sat outside quotes, so word splitting broke the value apart and globbing could replace it with matching file names.
Solution: Quote the whole expansion (rule 7). Quoting keeps each element one argument; the length check only decides whether anything is expanded.

### An empty array fails under `set -u`
Cause: Bash before 4.4 treats an empty array as unset, so expanding it errors under `set -u` (macOS ships 3.2). Bash 4.4 and later expand an empty array without failing.
Solution: Put every array expansion behind an array-length check instead of expanding it (rule 7); `${#arr[@]}` reads the count without expanding, so it works on every version. Use that one form throughout the file.

## Guardrails

- Do not state a recipe rule from memory; `resources/writing-flow.md` owns them.
- Load one resource per step. The worked example stays out of context unless a comparison is called for.

