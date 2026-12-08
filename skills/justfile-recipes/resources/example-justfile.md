# Worked Example

Recipe names, action names, tool names, and environment variable names here are examples of what the project being worked on defines. Substitute that project's own names; nothing below is a recipe owned by the repository that ships this skill. The runner shown is `pytest` only as an illustration.

```just
set positional-arguments

# Values the working project defines for its own paths.
REPORT_PATH := "reports/junit.xml"
VENV_ACTIVATE_PATH := ".venv/bin/activate"

# Repo root. Resolves correctly when run from this repo, or when imported from a wrapper justfile.
REPO := justfile_directory()
## Example override the imported REPO so recipes resolve against the repo when just runs from ~/.pi.
# set allow-duplicate-recipes
# set allow-duplicate-variables
# import "/path/to/repo/justfile"
# REPO := "/path/to/repo"

[default]
_list-recipes:
    just --list

# Run unit/integration/services tests. Actions: unit, integration, services, unit+integration. Accepts explicit test paths; give runner flags after `--` (for example `just test unit -- -k login -x`). Report defaults to reports/junit.xml, use --no-report to skip writing it.
[arg('no_report', long='no-report', value='true', help='Specify --no-report to skip writing the JUnit XML report')]
[arg('action', pattern='unit\+integration|unit|integration|services', help='Use unit+integration, unit, integration, or services')]
[group('test')]
test action="unit+integration" no_report="false" *args="":
    #!/usr/bin/env bash
    set -euo pipefail

    recipe_action="$1"
    shift; # Shift for `action`
    shift; # Shift for `no_report`

    # `just` passes an empty entry for an empty variadic default, so drop empty entries first.
    forwarded=()
    for arg in "$@"; do
        if [ -n "${arg}" ]; then forwarded+=("${arg}"); fi
    done

    case "${recipe_action}" in
        unit+integration) default_paths=(tests/unit tests/integration) ;;
        unit)             default_paths=(tests/unit) ;;
        integration)      default_paths=(tests/integration) ;;
        services)         default_paths=(tests/services) ;;
        *)
            echo "Unknown action '${recipe_action}'. Use unit+integration, unit, integration, or services." >&2
            exit 2
            ;;
    esac

    # If the caller gives explicit test paths, do not add the default folders.
    for arg in ${forwarded[@]+"${forwarded[@]}"}; do
        case "${arg}" in
            tests/*|./tests/*)
                default_paths=()
                break
                ;;
        esac
    done

    # A flag value inside an expression uses just interpolation. An empty expansion drops out of the array.
    junit_flag="{{ if no_report == 'true' { '' } else { '--junitxml=' + REPORT_PATH } }}"

    # The ${arr[@]+...} form keeps empty arrays safe under `set -u` on bash before 4.4 (macOS ships 3.2).
    test_cmd=(pytest ${default_paths[@]+"${default_paths[@]}"} ${junit_flag} ${forwarded[@]+"${forwarded[@]}"})

    source "{{ VENV_ACTIVATE_PATH }}"
    "${test_cmd[@]}"
```

## What each part demonstrates

- Multi-action recipe: one `test` recipe stands in for several single-action test recipes, so it needs the `action` argument. A recipe with one action would have none.
- Doc comment above the attributes: names every action option and states the `--` rule, so `just --list` shows both.
- `pattern` with `unit\+integration` escaped, plus `help`.
- Flag as `long` + `value` with a parameter default: no flag keeps `"false"`, `--no-report` sets `"true"`. The parameter name stays underscore-safe so the expression can read it, while `long` gives the hyphenated command-line form.
- Pass-through earns its place here: test paths and runner flags are meaningful input. A recipe that takes nothing extra declares no variadic argument.
- `shift` once per named parameter, after which `"$@"` holds only pass-through arguments.
- Explicit-path loop: caller-supplied paths replace the default folders instead of being appended to them.
- `${arr[@]+"${arr[@]}"}` expansion for an empty array under `set -u` on bash before 4.4, and `{{ }}` interpolation for a project variable and a flag value inside an expression. Spaces sit inside the braces in every form here — the conditional and the plain `source "{{ VENV_ACTIVATE_PATH }}"` reference alike — which is the form `just --fmt --check --unstable` produces.
- Attribute order is what `just --fmt --check --unstable` produced for this file: `[arg]` attributes above the `[group]` attribute, and the two `[arg]` lines in the order the formatter emitted them rather than an alphabetical or assumed order. This snippet passes that check as written.
- Empty pass-through entries are dropped before the command array is built, because `just` supplies one empty entry when no pass-through argument was given.
