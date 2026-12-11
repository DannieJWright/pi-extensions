# Config format

The single source for the config shape and layer precedence. Read this when authoring or editing a consumer config file. Scoring values live in `resources/query-rules.md`; point there instead of copying numbers here.

## Top-level keys

Accepted top-level keys are `scoring`, `defaults`, `providers`, and `complexities`. Unknown top-level keys and unknown keys inside those blocks are refused after merging, on the merged result, with a problem naming the file and the dotted field path.

Roles may appear only under `complexities.<name>.agents`. Models may appear only under `providers.<name>.models`. No other block accepts a role entry or a model id.

Every field under `scoring` is optional, including `threshold`, `result_cap`, and `weights`; a missing key takes the value stated in `resources/query-rules.md`, and `weights` deep-merges over the built-in set. A worked example of every shape here, including a full `scoring` block, is in `resources/example.yaml`. The keys each level accepts:

| Level | Keys |
|---|---|
| top level | `scoring`, `defaults`, `providers`, `complexities` |
| `scoring` | `threshold`, `result_cap`, `weights` |
| top-level `defaults` | `model`, `thinking`, `parallel`, `complexity` |
| provider `defaults` and complexity `defaults` | `model`, `thinking`, `parallel` (no `complexity`) |
| provider entry | `tags`, `defaults`, `models` |
| model entry | `tags`, `thinking`, `parallel` |
| complexity entry | `tags`, `defaults`, `agents` |
| role entry | `model`, `thinking`, `parallel` |
| model reference | `provider`, `id` |

An unknown key at any level is refused. Range checks apply to what is written: weights above zero and at most one, threshold above zero and below one, cap a whole number at least one, `parallel` a whole number where minus one means unlimited. An invalid value is refused.

## Types

The config has a known structure and nothing is accepted quietly: a value of the wrong shape or type is refused, and the problem names the file and the dotted field path (`providers.acme.models.m`). Only a parse error carries a line number.

- Mapping positions refuse a number, a string, a list, or an empty value: every top-level block, each provider, model, complexity and role entry, each `defaults` block, the `models` and `agents` blocks, `scoring.weights`, and each weight group under it.
- `tags` is a list of strings. A single value is refused, and so is a list element that is not a string.
- `thinking` is one string from the vocabulary in `resources/query-rules.md`. A list, such as `[high]`, and a number are refused.
- `defaults.complexity`, in the top-level `defaults` block only, is one string naming a complexity.
- Weights, `threshold`, `result_cap`, and `parallel` are numbers within the ranges above.
- A model reference is a mapping with `provider` and `id` everywhere. The one string form is `providers.<name>.defaults.model: <id>`, which names a model id under that provider. Any other string in a model position is refused.
- Entry names are always read as text, so a key such as `5` is the name `5`; the parser does not record whether a key was quoted.

## Roots and priority order

Priority order, highest first. Both `.yaml` and `.yml` are accepted at every root; when both exist at the same root, `.yaml` wins and the other file is ignored with a note naming it. Relative paths resolve from the current working directory of the process running the tool.

1. `./.agents/agent-orchestration.yaml` — workspace, highest
2. `~/.pi/agent/agent-orchestration.yaml` — Pi root
3. `~/.agents/configs/agent-orchestration.yaml` — agent root, lowest

When `PI_AGENT_ORCHESTRATION_PATH` names a file, that single file is the whole config and none of the three roots is read. A file named by that variable which cannot be read is a problem; a root file that is simply absent is not a finding, it appears in the sources `orchestrate_check` reports with reason `file not present`. A root file that exists but cannot be read keeps reason `could not be read` and adds a warning naming the file; it is not a problem.

## Merge rule

All three roots merge field by field. A value in a higher-priority file replaces the same field in a lower-priority file, so a workspace file can override one line without copying the whole config. Objects merge recursively. An array is replaced, not concatenated. The `model` object is atomic: provider and id are required together, both or neither, and an unset model default stays null rather than being invented. Shorthand normalisation happens before the merge: `defaults.model: <id>` is allowed only where the provider is already known, and it is rewritten into the full provider-and-id form before anything is compared. A file that fails to parse is refused with a problem naming the file and line, and a merged result reports the file each value came from.

Cross-reference checks run on the merged result: `defaults.complexity` must name a complexity that exists, a role entry's model must point at a provider and model id present under `providers`, and a shorthand default must resolve to an id present under that provider.

## Quoting caveats

The shared YAML subset reads some scalars as something other than a string, so quote them when you mean the text:

- a scalar becomes a number only when the whole value is numeric on its own, so quote a tag such as `5` when you mean the text; an id whose letters sit around the dots — every model id in `resources/example.yaml` — is not numeric and stays a string unquoted;
- `true`, `false`, `null`, and `~` become booleans or null, not strings;
- keys containing `/` or `:` need quoting;
- duplicate keys are a parse error.

## Thinking vocabulary

The thinking vocabulary is exactly: off, minimal, low, medium, high, xhigh, max.

Validation rejects any value outside this set, and nothing here adds a level to it. Spell a level exactly as written above; the values are matched as strings.
