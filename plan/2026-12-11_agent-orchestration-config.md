# Project-local agent orchestration config

Target file: `.agents/agent-orchestration.yaml` in this worktree (workspace root, highest priority).
No config exists at any root today, so this starts fresh. Plan mode cannot write YAML, so this is a draft
for approval; writing needs Build mode or your go-ahead.

## Decisions taken during planning

1. Providers included: strata, mini-llama, micro-llama, github-copilot. local-llama excluded. Strata runs
   locally even though its cost block estimates cloud prices.
2. Copilot models limited to three: `claude-opus-5.5`, `claude-sonnet-5.5`, `claude-haiku-5.5`. A small set
   keeps scores clean instead of splitting them across near-duplicate names.
3. Thinking levels: all copilot models `high`, strata `high`, mini/micro `medium`. Top-level default `high`.
4. Parallel ceilings: `-1` for copilot, `1` for every local box (one job per GPU at a time).
5. Provider defaults: copilot -> sonnet-5.5; the single-model providers point at their only model.
6. Top-level default model: strata qwen (`default` tag), because it is free and always available.
7. Roles follow the authoring guide's subagent types: `worker`, `reviewer`, `scout`, `researcher`. Roles never
   score; they pick which entry inside a matched complexity supplies values. Role entries here name only the
   model, so thinking and parallel come from the model layer you set in Stage 2.
8. Complexities follow the guide's recommended shape: three difficulty tiers split by access path
   (`remote-high|medium|low`, `local-high|medium|low`). The `local`/`remote` tags repeat the provider-level
   routing tags on purpose, so a request naming the provider type can reach these rows through tags.

## Draft config

```yaml
# Project-local agent orchestration config. Read-only resolution: these tools never dispatch children.

defaults:
  # Used when a request carries no matching signal. Free local model, average work.
  model: { provider: strata, id: qwen3.8-flash-next-iq2_xs }
  thinking: high
  parallel: -1
  complexity: local-medium

providers:
  strata:
    tags: [local, free, vision, strata, sequential]
    defaults:
      model: { provider: strata, id: qwen3.8-flash-next-iq2_xs }
      thinking: high
      parallel: 1
    models:
      qwen3.8-flash-next-iq2_xs:
        tags: [medium, mid, mid-tier, average, normal, default, vision]
        thinking: high
        parallel: 1

  mini-llama:
    tags: [local, free, llama, mini, sequential]
    defaults:
      model: { provider: mini-llama, id: mini-15B }
      thinking: medium
      parallel: 1
    models:
      mini-15B:
        tags: [low, dumb, simple, basic, easy]
        thinking: medium
        parallel: 1

  micro-llama:
    tags: [local, free, llama, micro, sequential]
    defaults:
      model: { provider: micro-llama, id: micro-15B }
      thinking: medium
      parallel: 1
    models:
      micro-15B:
        tags: [low, dumb, simple, basic, easy]
        thinking: medium
        parallel: 1

  github-copilot:
    tags: [remote, paid, cost, vision, github, copilot, parallel]
    defaults:
      model: { provider: github-copilot, id: claude-sonnet-5.5 }
      thinking: high
      parallel: -1
    models:
      claude-opus-5.5:
        tags: [expensive, high, smart, complex, difficult]
        thinking: high
        parallel: -1
      claude-sonnet-5.5:
        tags: [medium, mid, mid-tier, average, normal, default]
        thinking: high
        parallel: -1
      claude-haiku-5.5:
        tags: [low, dumb, simple, basic, easy]
        thinking: high
        parallel: -1

complexities:
  remote-high:
    tags: [high, difficult, complex, large, expensive, remote]
    agents:
      worker: { model: { provider: github-copilot, id: claude-opus-5.5 } }
      reviewer: { model: { provider: github-copilot, id: claude-opus-5.5 } }
      scout: { model: { provider: github-copilot, id: claude-haiku-5.5 } }
      researcher: { model: { provider: github-copilot, id: claude-sonnet-5.5 } }

  remote-medium:
    tags: [medium, average, normal, default, remote]
    agents:
      worker: { model: { provider: github-copilot, id: claude-sonnet-5.5 } }
      reviewer: { model: { provider: github-copilot, id: claude-sonnet-5.5 } }
      scout: { model: { provider: github-copilot, id: claude-haiku-5.5 } }
      researcher: { model: { provider: github-copilot, id: claude-sonnet-5.5 } }

  remote-low:
    tags: [low, simple, basic, easy, remote]
    agents:
      worker: { model: { provider: github-copilot, id: claude-haiku-5.5 } }
      reviewer: { model: { provider: github-copilot, id: claude-haiku-5.5 } }
      scout: { model: { provider: github-copilot, id: claude-haiku-5.5 } }
      researcher: { model: { provider: github-copilot, id: claude-haiku-5.5 } }

  local-high:
    tags: [high, difficult, complex, large, local]
    agents:
      worker: { model: { provider: strata, id: qwen3.8-flash-next-iq2_xs } }
      reviewer: { model: { provider: strata, id: qwen3.8-flash-next-iq2_xs } }
      scout: { model: { provider: mini-llama, id: mini-15B } }
      researcher: { model: { provider: strata, id: qwen3.8-flash-next-iq2_xs } }

  local-medium:
    # Also the fallback entry for a request that matches no complexity term.
    tags: [medium, mid, mid-tier, average, normal, default, local]
    agents:
      worker: { model: { provider: strata, id: qwen3.8-flash-next-iq2_xs } }
      reviewer: { model: { provider: strata, id: qwen3.8-flash-next-iq2_xs } }
      scout: { model: { provider: mini-llama, id: mini-15B } }
      researcher: { model: { provider: strata, id: qwen3.8-flash-next-iq2_xs } }

  local-low:
    tags: [low, dumb, simple, basic, easy, cheap, free, local]
    agents:
      worker: { model: { provider: mini-llama, id: mini-15B } }
      reviewer: { model: { provider: mini-llama, id: mini-15B } }
      scout: { model: { provider: micro-llama, id: micro-15B } }
      researcher: { model: { provider: mini-llama, id: mini-15B } }
```

No `scoring` block is written: every scoring value keeps its built-in default (threshold 0.3, cap 3, the
standard weights), which fits this shape. Add overrides only if you want different behaviour later.

## Open points

1. Thinking level source. Role entries name only models, so each result takes the level you set on that model
   in Stage 2 (copilot high, locals medium). The guide's alternative is per-complexity levels (high tiers ->
   high, mid -> medium, low -> low), which would override your Stage 2 values.
2. Local tiers collapse. There is no local model above strata qwen, so `local-high` and `local-medium` select
   the same model. Only `local-low` differs. This is a fact of the hardware list, not a mistake in the config.
