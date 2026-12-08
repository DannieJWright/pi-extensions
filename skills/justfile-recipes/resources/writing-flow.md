# Writing justfile recipes

Read this when writing, editing, or reviewing a justfile recipe. Paths to bundled resources are relative to the skill root.

## Rules

These are the rules for writing and editing justfile recipes.

### 1. One recipe per group of related operations

- **recipe**: the meta action that wraps related functionality. Example: a `docker` recipe for all `docker compose` operations in the working project.
- **action**: one operation of that meta action. Examples: `up`, `down`, `status`, `logs`.
- **flags**: optional, opt-in, or opt-out behaviour. Examples: `--force`, `--detached`.
- **pass-through arguments**: what the guarded command can accept beyond the recipe's own arguments. Example: a test recipe accepting test file paths and runner flags.

Do not make a separate top-level recipe for each action (`docker-up`, `docker-down`). Use one recipe with an `action` argument when it serves several actions, and call it as `just <recipe> <action> ...`.

**A recipe with exactly one action takes no `action` argument**, and is called as `just <recipe> ...`. The argument exists only to combine several similar single-action recipes: `just unit-test` + `just service-test` + `just integration-test` become `just test <unit|service|integration|unit+integration>`.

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

State the `--` rule in the recipe doc comment. A flag declared with `value='true'` does not accept `=`: `--flag=true` errors with `error: recipe \`p\` flag \`--flag\` does not take value`, so its value comes only from the presence of `--flag`. A bareword written where such a flag would take a value is not read as the flag's value; it reaches the recipe as an extra entry.

### 4. Group and one-line doc comment

Every recipe gets a suitable `[group(...)]` and a one-line `#` comment directly above its attributes, so the text shows in `just --list`. Write the `[arg]` attributes above the `[group]` attribute, which is the order `just --fmt --check --unstable` keeps. When the default recipe from rule 5 is present, running `just` runs `just --list`, so that doc line is where a reader sees what a recipe does — name the action options for a multi-action recipe, and include defaults, flags, and the `--` rule. A single-action recipe names no action options because it has none; state what it runs instead.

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

The justfile default recipe must list the recipes. Add it if it does not exist. It follows rule 4 like any other recipe: a group and a one-line doc comment, with `[default]` above the `[group]` attribute, which is the order `just --fmt --check --unstable` produces.

```just
# List all recipes and their groups. Running `just` with no recipe runs this one.
[default]
[group('meta')]
_list-recipes:
    just --list
```

Use a lowercase single-word group name matching the file's existing groups. `just --list` lists public recipes only, so a recipe whose name starts with `_` never appears in its own listing; its doc comment still serves someone reading the file.

### 6. Pass-through arguments only where they earn their place

Add a variadic `*args=""` only when pass-through gives meaningful lift, such as accepting test paths or filtering flags. Do not add it unnecessarily: unnecessary pass-through invites command injection and ambiguity about what the arguments mean. If the guarded command takes nothing beyond the recipe's own parameters, declare no variadic argument.

### 7. Pass-through mechanics in shebang recipes

- Add `set positional-arguments` at the top of the justfile.
- Use a variadic parameter last: `*args=""`.
- Read named parameters from `$1`, `$2`, ..., then `shift` once for each named parameter. With `set positional-arguments`, `"$@"` carries one entry per declared parameter in the order they appear in the recipe signature — its supplied value or its default — followed by the pass-through entries, so after the shifts `"$@"` holds those entries only. The signature decides which slot is which, and it can differ from the order `just --fmt` puts the `[arg]` lines in, so read parameters in the order the recipe lists them.
- A token that begins with `-` or `--` is read as an option wherever it appears, including where a parameter value would go, so it never becomes a pass-through entry unless it follows `--`. A parameter value must therefore be a plain word (`just perm gen false extra`), and a flag entry holds what its own option position resolves to (`just perm gen --force extra`) or its default when the flag is not given.
- A recipe that declares a long option attribute consumes the `--`: for such a recipe, `p --flag -- -x` leaves `-x` after its own parameter entry. A recipe with no long-option attribute keeps the literal `--` as an entry: `p -- -x` leaves `--` and `-x`. The trigger is specifically a `long` option attribute, not any `[arg]`.
- With `set positional-arguments` and `*args=""`, `just` supplies one empty entry when nothing follows `--`. Drop empty entries and any literal `--` before building a command array, otherwise the guarded command receives a blank argument.
- Use `set -euo pipefail`.
- Use one form everywhere: every array expansion, including the line that runs the guarded command, sits behind an array-length check and is fully quoted — `if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi`, then `if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi`. Do not mix bare expansions with the `${arr[@]+...}` form in one file.
- Keep the whole expansion quoted. Outside quotes an array expansion goes through word splitting and pathname globbing, so a pass-through value containing spaces becomes several arguments and a value such as `tests/*` can be replaced by matching file names. Quoting keeps each element one argument; the length check only decides whether anything is expanded at all.
- The length check is what makes an empty array safe: expanding an empty array fails under `set -u` on bash before 4.4 (macOS ships 3.2), while `${#arr[@]}` reads the count without expanding, so it works on every version. On bash 4.4 and later a quoted expansion of an empty array does not fail, but the length check stays the form this house style uses.
- Use `{{ }}` interpolation for justfile variables and for flag values in expressions, for example `{{ if no_report == 'true' { '' } else { '--junitxml=' + REPORT_PATH } }}`. Every name inside `{{ }}` must be defined: a file-level variable or a recipe parameter. An undefined name fails at parse time.
- Put spaces inside the braces in every form, conditionals such as `{{ if x == 'true' { '' } else { y } }}` and plain variable references such as `source "{{ VAR }}"` alike. That spacing is what `just --fmt --check --unstable` produces; without it the check reports a difference.
- Do not write the two braces literally in a recipe comment, including a comment explaining interpolation. Comment lines inside a recipe body are parsed as code, so an empty expression there fails to parse (`error: expected backtick, '!', '[', identifier, '(', '/', or string, but found '}}'`). Keep literal braces out of any comment.

## Completion Checklist

Before you finish, check:

- [ ] Related actions share one recipe with an `action` argument; a recipe with exactly one action has none and is called as `just <recipe>`.
- [ ] Each action argument has `pattern` and `help`, with regex characters escaped.
- [ ] Each flag uses `long` + `value` and has a default, and no call passes `=` to a flag declared with `value='true'`.
- [ ] Pass-through exists only where it earns its place; where it does, it uses `*args=""` and `set positional-arguments` is set, and every array expansion in the recipe body — appends and the line that runs the guarded command alike — is behind an array-length check and fully quoted, with no `${arr[@]+...}` form mixed in.
- [ ] Before building the guarded command, drop both the empty entry `just` supplies for an empty variadic default and any literal `--` entry left in `"$@"`.
- [ ] Every recipe has a `[group(...)]`, a one-line doc comment, and its `[arg]` attributes above that attribute; the doc comment names the available action options for a multi-action recipe so `just --list` shows them.
- [ ] The doc comment tells the user to give pass-through flags after `--` when the recipe has flags.
- [ ] With more than one `[arg]` attribute, their order is the order `just --fmt --check --unstable` produced, not an assumed one, and the recipe reads them in its own signature order, which can differ from that line order.
- [ ] Interpolation braces have spaces inside them, in conditionals and plain variable references alike.
- [ ] No recipe comment contains literal `{{ }}`.
- [ ] The `[default]` recipe runs `just --list`.
- [ ] `just --list` shows the recipe, `just --fmt --check --unstable` passes on the finished justfile, and a dry run with `just -n <recipe> ...` shows the intended command with no blank argument reaching the guarded command.

Compare against `resources/example-justfile.md` when writing a recipe from scratch; load it only for that comparison.
