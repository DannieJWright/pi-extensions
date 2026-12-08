## Rules

These are the rules for writing and editing justfile recipes.

### 1. Structure: `just <recipe> <action> ...`

- **recipe**: the meta action that wraps related functionality. Example: a `docker` recipe for all `docker compose` operations in the working project.
- **action**: one operation of that meta action. Examples: `up`, `down`, `status`, `logs`.
- **flags**: optional, opt-in, or opt-out behaviour. Examples: `--force`, `--detached`.
- **pass-through arguments**: what the guarded command can accept beyond the recipe's own arguments. Example: a test recipe accepting test file paths and runner flags.

Do not make a separate top-level recipe for each action (`docker-up`, `docker-down`). Use one recipe with an `action` argument.

**Do not add an `action` argument when the recipe has only one action.** The pattern exists to combine several similar single-action recipes: `just unit-test` + `just service-test` + `just integration-test` become `just test <unit|service|integration|unit+integration>`. A recipe with one action keeps its own name and takes no action argument.

### 2. Validate actions with `pattern` and `help`

Give each action argument an `[arg(...)]` attribute with a `pattern` and a `help` text, so invalid values stop before the recipe runs. Escape regex characters in values (for example `unit\+integration`).

```just
[arg('action', pattern='up|down|status', help='up, down, or status')]
docker action:
```

### 3. Flags use `long` + `value` with a default

Declare a flag as a long option with a `value`, and give the parameter a default. Then `--flag` sets the value and no flag keeps the default.

```just
[arg('debug', long='debug', value='true', help='Specify --debug to log all upstream API requests')]
run debug="false":
```

When a recipe has a flag, pass-through flags must come after `--`:

```shell
just test unit -- -x -vv tests/unit/example.py
```

State the `--` rule in the recipe doc comment.

### 4. Group and one-line doc comment naming the action options

Put each recipe in a suitable `[group(...)]` and put a one-line `#` comment directly above the recipe attributes, so the text shows in `just --list`. Write the `[arg]` attributes above the `[group]` attribute, which is the order `just --fmt --check --unstable` keeps. When the default recipe from rule 5 is present, running `just` runs `just --list`, so that doc line is where a reader sees which action options exist — name them, and include defaults, flags, and the `--` rule.

Run `just --fmt --check --unstable` on the finished justfile. With more than one `[arg]` attribute it reports a difference unless they appear in the order the formatter produces, and that order is not alphabetical by name, so do not assume one: accept whatever `--fmt` outputs.

Names below are examples of the working project's own recipes:

```just
# Run unit/integration/services tests. Actions: unit, integration, services, unit+integration. Accepts test paths; give runner flags after `--` (for example `just test unit -- -k login -x`). Report defaults to reports/junit.xml, use --no-report to skip writing it.
[arg('no_report', long='no-report', value='true', help='Specify --no-report to skip writing the JUnit XML report')]
[arg('action', pattern='unit\+integration|unit|integration|services', help='Use unit+integration, unit, integration, or services')]
[group('test')]
test action="unit+integration" no_report="false" *args="":
```

### 5. The `[default]` recipe lists the recipes

The justfile default recipe must list the recipes. Add it if it does not exist.

```just
[default]
_list-recipes:
    just --list
```

### 6. Pass-through arguments only where they earn their place

Add a variadic `*args=""` only when pass-through gives meaningful lift, such as accepting test paths or filtering flags. Do not add it unnecessarily: unnecessary pass-through invites command injection and ambiguity about what the arguments mean. If the guarded command takes nothing beyond the recipe's own parameters, declare no variadic argument.

### 7. Pass-through mechanics in shebang recipes

- Add `set positional-arguments` at the top of the justfile.
- Use a variadic parameter last: `*args=""`.
- In a bash shebang recipe, read named parameters from `$1`, `$2`, ..., then `shift` once for each named parameter. After that, `"$@"` holds only the pass-through arguments: `just` consumes the `--` when the recipe declares a `long` + `value` flag attribute, while a recipe with no long-option attribute keeps the literal `--` as an entry in `"$@"`.
- Use `set -euo pipefail`.
- Keep empty arrays safe under `set -u` on bash before 4.4 (macOS ships 3.2) with `${arr[@]+"${arr[@]}"}`.
- Drop empty entries that `just` passes for an empty variadic default before building a command array, otherwise the guarded command receives a blank argument.
- Use `{{ }}` interpolation for justfile variables and for flag values in expressions, for example `{{ if no_report == 'true' { '' } else { '--junitxml=' + REPORT_PATH } }}`. Every name inside `{{ }}` must be defined: a file-level variable or a recipe parameter. An undefined name fails at parse time.
- Put spaces inside the braces in every form, conditionals such as `{{ if x == 'true' { '' } else { y } }}` and plain variable references such as `source "{{ VAR }}"` alike. That spacing is what `just --fmt --check --unstable` produces; without it the check reports a difference.
- Do not write the two braces literally in a recipe comment, including a comment explaining interpolation. Comment lines inside a recipe body are parsed as code, so an empty expression there fails to parse (`error: expected backtick, '!', '[', identifier, '(', '/', or string, but found '}}'`). Keep literal braces out of any comment.

## Completion Checklist

Before you finish, check:

- [ ] Related operations share one recipe with an `action` argument, and a recipe with only one action has none.
- [ ] Each action argument has `pattern` and `help`, with regex characters escaped.
- [ ] Each flag uses `long` + `value` and has a default.
- [ ] Pass-through exists only where it earns its place; where it does, it uses `*args=""` and `set positional-arguments` is set.
- [ ] A recipe without a `long` + `value` attribute drops the literal `--` left in `"$@"` before building the guarded command.
- [ ] The doc comment names the available action options so `just --list` shows them.
- [ ] The doc comment tells the user to give pass-through flags after `--` when the recipe has flags.
- [ ] Each recipe has a `[group(...)]`, its `[arg]` attributes above that attribute, and a one-line doc comment.
- [ ] With more than one `[arg]` attribute, their order is the order `just --fmt --check --unstable` produced, not an assumed one.
- [ ] Interpolation braces have spaces inside them, in conditionals and plain variable references alike.
- [ ] No recipe comment contains literal `{{ }}`.
- [ ] The `[default]` recipe runs `just --list`.
- [ ] `just --list` shows the recipe, `just --fmt --check --unstable` passes on the finished justfile, and a dry run with `just -n <recipe> ...` shows the intended command with no blank argument reaching the guarded command.

## Common Issues

### Pass-through flags are swallowed by the recipe

Cause: A recipe with a flag received pass-through flags before `--`, so `just` read them as its own.
Solution: Put pass-through flags after `--`, and say so in the doc comment. Re-run with `just -n` to see what the recipe receives.

### An action value is rejected or matches unexpectedly

Cause: An unescaped regex character in `pattern`, such as `unit+integration` read as a quantifier.
Solution: Escape it (`unit\+integration`) and keep `help` listing every option in the same words the pattern accepts.

### An empty array fails under `set -u`

Cause: Bash before 4.4 expands an empty array as an unbound variable, and `just` supplies an empty entry for an empty variadic default.
Solution: Expand with `${arr[@]+"${arr[@]}"}`, and drop empty entries before forwarding them into a command array.
