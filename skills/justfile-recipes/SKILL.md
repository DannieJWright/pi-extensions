---
name: justfile-recipes
description: >
  Writes or changes a project's justfile recipes in the user's preferred style. Use when you add or change
  justfile recipes, fold several similar single-action recipes into one recipe with an action argument,
  review a justfile diff, or fix how flags and pass-through arguments behave. Triggers: "add a just
  recipe", "change the test recipe", "combine the unit, integration and service test recipes", "make
  --force work as a flag", "why do my pytest flags not reach pytest", "review my justfile". Do not use
  for running commands through existing recipes, for shell scripts or Makefiles, or for a project whose
  justfile follows different conventions.
---

# Justfile Recipes

## Overview

One recipe per group of related operations, chosen by an action argument, with validated actions, long-option flags that have defaults, pass-through arguments after `--`, a group, and a one-line doc comment so `just --list` explains the recipe. Where the user states a different preference, the user's preference wins.

**Announce at start:** "I'm using the justfile-recipes skill."

Every recipe name used below is an example of a recipe in the project being worked on. That project defines its own recipe names, tool names, and environment variables; substitute them. Nothing here tells you to run a recipe owned by the repository that ships this skill.

## Resources (paths relative to this skill root)

| Path | Read when |
|---|---|
| `resources/example-justfile.md` | A full worked recipe showing the rules together. Load it when writing a recipe from scratch or comparing against an example; do not preload it. |
| `resources/writing-flow.md` | Detailed instructions for writing, editing, and working with justfile recipes. Load when working on justfile recipes. |

## When to Use

Use this skill when a project uses a justfile and you are adding, changing, or reviewing its recipes — including folding several similar single-action recipes into one, fixing a flag that does not reach the command it guards, or making a recipe read correctly in `just --list`.

Do not use it to run commands through recipes that already exist, for shell scripts or Makefiles, or for a project whose justfile follows a different house style. In that project, follow its conventions.

