# Authoring a config file

## Overview

This guide turns a conversation with the user into a consumer config file. It owns the stage order only.
The normative rules belong to their sources: accepted keys, types, ranges, roots, merge behaviour, and
quoting caveats live in `resources/config-format.md`; weights, threshold, cap, and the decision rule live in
`resources/query-rules.md`.

CRITICAL: Point at those files instead of restating them, and never copy their values into this guide or
into the example below.

Work through the stages in order unless the user asks for one stage. Stop when the user says they are done.

## Tag suggestions

Tags help shape which model is chosen. They can signal **capability** (what the model can do) and
**what level of difficulty they are meant for**. Below are some known tag conventions; they are
suggestions only and are not applied automatically.

When it comes time for the user to select tags for the providers, models, and complexities, then you
should provide these suggestions. It is also helpful to provide the user with the tables to know 
common tags.

### Provider-level tags by tier

| Type | Known providers | Suggested tags |
|---|---|---|
| Remote | github-copilot, anthropic | remote, paid, cost, vision, parallel, image |
| Local | ollama, llama.cpp, llama, mlx, strata, polystrata | local, free, cheap, sequential |

### Complexity-level tags by model tier

| Model tier | Suggested tags |
|---|---|---|
| High | high, smart, complex, difficult |
| Mid | medium, mid, mid-tier, average, normal, default |
| Low | low, dumb, simple, basic, easy |

## Instructions

A preview of the process. Each line is one stage; follow the link to work through it. 

Note: Show the stage summary to the user at the start of the process so they have an idea of how it will work. Make the links absolute file paths to this file so the user can click them in the agent harness and navigate to this file. Offer to start at stage 1 for setup, or stage 5 for an explanation of how resolution works; alternatively the user can request to start at other stages if you are editing an existing config file.

1. [Stage 1: Where the config goes](#stage-1-where-the-config-goes) — agree on which root the config belongs to, and check whether a config already exists there to edit instead of starting fresh.
2. [Stage 2: Providers and models](#stage-2-providers-and-models) — find what the harness actually offers, then narrow down with the user provider by provider.
3. [Stage 3: Top-level defaults](#stage-3-top-level-defaults) — set the fallback values that answer when nothing more specific matches.
4. [Stage 4: Complexities and roles](#stage-4-complexities-and-roles) — define each complexity, its tags and defaults, then its roles until the user stops adding.
5. [Stage 5: How the config resolves requests](#stage-5-how-the-config-resolves-requests) — give the user a short picture of scoring, resolution, default fallbacks, and how to invoke the tools.
6. [Stage 6: Scoring overrides](#stage-6-scoring-overrides) — offer optional weight, threshold, and cap changes only if the built-in behaviour does not fit.

Work through the stages one at a time. Be clear about the current stage, what options are being worked on, and 
provide easy to select numbered options.
Showing a sample config at the start can help users get a better grasp of the options available to them; offer to 
Show an example (in which case you should show the user `resources/example.yaml`). Also offer to explain how model
selection occurs in the tooling (explained in `Stage 5` by default).

## Stage 1: Where the config goes

Ask the user where the config should live before writing anything. The roots and their priority order are in
the Roots section of `resources/config-format.md`; do not restate them here, point the user at that section and pick a
root together.

Check first whether a config file already exists at any acceptable location. To see which config files
the current configuration actually contains, call `orchestrate_check` — it takes no arguments and reports the
sources and their status without reading them; use its output (and the absent/present status) to pick a root.
An existing file can be read as reference, edited in place, or overridden by a higher-priority workspace file —
ask the user which they want.
If `PI_AGENT_ORCHESTRATION_PATH` names a file, that single file is the whole config, so confirm the variable
before choosing a root.

## Stage 2: Providers and models

First look at what the agent harness itself has configured. Check the harness's own configuration files for
its providers and models — this applies to any harness, not only Pi. Use what you find as the candidate list;
if the harness exposes nothing, ask the user to name providers and model ids directly.

Then narrow the candidates down with the user, one provider at a time:

1. Ask which providers to include in the config. Do not carry over every provider the harness reports; let
   the user select.
2. For one selected provider, list its models — no more than 20 offered at a time. If it has more, present
   the first batch, ask which to include, then continue with the next batch on request. For each included
   model, ask for its thinking level, parallel value, and tags.
3. Set the provider's `parallel` based on its provider type: `local` providers (llama, mlx, strata) should use `1`
   for sequential execution; `remote` providers (github-copilot, anthropic) should use `-1` for unrestrained
   parallel execution.
4. Choose the provider's defaults from the models included, and configure the provider's tags. A
   provider default must name a model that is present under that provider.
5. Move to the next provider and repeat.

Names become config entries exactly as written; remember the quoting caveats in `resources/config-format.md` when a name
could read as something other than text.

## Stage 3: Top-level defaults

Ask the user what top-level defaults they want. These are the values a result falls back through when nothing
more specific matches, so explain plainly what each field means before asking for it:

- `model` — the provider and model id used when a query carries no signals.
- `thinking` — the thinking level applied when no lower layer defines one.
- `parallel` — the ceiling on simultaneous children; minus one means unlimited.
- `complexity` — the complexity entry used when no term matches one.

Provider and complexity defaults override these per layer; role entries sit inside a complexity. The accepted
keys per level are in the key table of `resources/config-format.md`.

## Stage 4: Complexities and roles

Start by explaining what a complexity is, the role it plays in resolution, and how these map to subagent types.
- These are meant to match up with how difficult the work is; how complex the work is.
- They decide what models to assign to the different subagent roles (such as `worker`, `reviewer`, `scout`, etc).
- Complexity defaults will be used if there are no roles for configured for the requested subagent.
- Complexities are good for distinguishing between providers, but allow for cross provider definitions.

For each complexity the user wants, prompt for three things:

1. **Name** — the word a query term can match.
2. **Tags** — terms that should point at this complexity. Tags carry no built-in meaning; ask the user what
   each tag is meant to signal.
3. **Defaults** — the values supplied when the complexity matches but no role does. Spell out what each
   default entails: `model`, `thinking`, and `parallel` work as described in Stage 3.

Provide the user with the common pick-list tags from the Tag suggestions section above so they can easily select
from them.

Then ask whether the user wants roles for this complexity. For each role, take its name and its configuration
(`model`, `thinking`, or `parallel`). Explain how roles behave: a role never scores — matching happens by exact
name after normalisation, and role presence only selects which entry inside the matched complexity supplies the
values. Keep adding roles until the user moves on, and keep adding complexities until the user stops.

Provide recommended complexities like grouping subagents by how much effort needs to be put into the work (such 
as low, medium, high) with splits between local and remote providers. 

Examples for when the user has a remote provider in their selection:
| Complexity Name | Use Case | Tag Suggestions | Worker | Reviewer | Scout | Researcher |
|---|---|---|---|---|---|---|
| remote-high | Difficult work | high, difficult, complex, large, expensive, remote | high tier model | high tier model | low tier model | medium tier model |
| remote-medium | Medium/average difficulty work | medium, average, normal, default, remote | medium tier model | medium tier model | low tier model | medium tier model |
| remote-low | Simple or mechanical work such as formatting, small edits, quick checks | low, simple, basic, easy, remote | low tier model | low tier model | low tier model | low tier model |

Examples for when the user has a local provider in their selection:
| Complexity Name | Use Case | Tag Suggestions | Worker | Reviewer | Scout | Researcher |
|---|---|---|---|---|---|---|
| local-high | Hard work that must run locally, for privacy, cost, or offline use | high, difficult, complex, large, local | best local model | best local model | small/fast local model | mid-tier local model |
| local-medium | Average difficulty work on local hardware | medium, average, normal, default, local | mid-tier local model | mid-tier local model | small/fast local model | mid-tier local model |
| local-low | Simple work on local hardware | low, simple, basic, easy, local | small/fast local model | small/fast local model | small/fast local model | small/fast local model |

The `local` and `remote` tags are routing aids. They let a query term naming the provider type reach these rows
through tags instead of relying on the name prefix. They repeat the provider-level tags on purpose.

Explain that you can customize the subagent selection for each complexity and provide suggestions for model selections
for some common subagent types like:

1. worker - suggest a medium tier model (for medium and high efforts), and the lowest tier for low effort.
2. reviewer - match or exceed the worker's tier; review quality depends on reasoning depth.
3. scout - always the cheapest tier regardless of complexity; scouting is shallow exploration.
4. researcher - medium tier; raise it only when deep synthesis is expected.

The tables follow one pattern: start from the complexity's own tier, then adjust per role nature. Match thinking to
the complexity level — high thinking for high complexities, medium for mid, low for low.

## Stage 5: How the config resolves requests

Give the user a short explanation, pointing at `resources/query-rules.md` rather than repeating its rules:

- Scoring turns request prose into terms, awards points against names and tags, drops rows below the
  threshold, and returns up to the cap ordered by score with ties reported.
- Defaults serve as fallbacks: a row fills its fields from the layers beneath it, so an undefined role takes
  the complexity default, then the provider default, then the top-level default. When nothing in any layer
  defines a field, the agent uses the harness's own default.
- A request with no information at all — a blank providers-tool query — keeps the default-chain result, so
  agents use the configured default model and provider when they give no signals.
- To use the config, an agent with access to the tools calls `orchestrate_providers` when the request names a
  provider or model, and `orchestrate_complexities` when it describes the character of the work or a role.

Keep this stage explanatory; the decision rule for acting on results belongs to `resources/query-rules.md`.

## Stage 6: Scoring overrides

Ask whether the user wants to change any scoring settings. Only offer this when the built-in behaviour does
not fit their usage; every value is optional and anything left out takes the default stated in
`resources/query-rules.md`. Show the format using `resources/example.yaml`: its `scoring` block carries the
accepted shape — `threshold`, `result_cap`, and `weights` as groups mapping award names to numbers, with the
effect of each part commented on its line. 

Remind the user that changing values changes which award wins, because each term earns the highest-value
award it qualifies for; see the One award per term section of `resources/query-rules.md`. Ranges for each
value are in `resources/config-format.md`, and the accepted shape for the whole `scoring` block, groups
included, is in its Types section.

## Common issues

### A value is refused as the wrong type
Cause: A mapping position received a scalar, list, or empty value, or a thinking string outside the
vocabulary. The problem names the file and the dotted field path.
Solution: Fix the field named by the problem. Compare against the Types section of
`resources/config-format.md`.

### A tag reads as a number, not text
Cause: The whole scalar was numeric on its own, so the parser read it as a number.
Solution: Quote the tag when you mean the text. See Quoting caveats in `resources/config-format.md`.

### A role model does not resolve
Cause: A role entry names a provider or model id that is not present under `providers`, so the
cross-reference check on the merged result fails.
Solution: Add that model under `providers`, or point the role at an entry that exists.

### A duplicate key is reported
Cause: Duplicate keys are a parse error, and only a parse error carries a line number.
Solution: Remove the duplicate key. Entry names are always read as text, so quote a name such as `5` if you
meant the string rather than the number.
