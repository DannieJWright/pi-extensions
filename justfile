set positional-arguments

# Repo root. Resolves correctly when run from this repo, or when imported from the ~/.pi/justfile wrapper.
REPO := justfile_directory()

# List all recipes and their groups. Running `just` with no recipe runs this one.
[default]
[group('meta')]
_list-recipes:
    just --list

# Type-check every extension source without writing files. Needs tsconfig.json at the repo root.
[group('test')]
typecheck *args="":
    #!/usr/bin/env bash
    set -euo pipefail

    # Drop the empty entry just supplies for an empty variadic default, and any literal --.
    forwarded=()
    for arg in "$@"; do
        if [ -n "${arg}" ] && [ "${arg}" != "--" ]; then forwarded+=("${arg}"); fi
    done

    cmd=(node "{{ REPO }}/node_modules/typescript/bin/tsc" --noEmit -p "{{ REPO }}")
    if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
    "${cmd[@]}"

# Run every check and test group under the isolation guard. Prints one line per group; exits non-zero on failure.
[group('test')]
test:
    #!/usr/bin/env bash
    set -euo pipefail

    justfile="{{ REPO }}/justfile"
    fixture_dir="{{ REPO }}/configs"
    test_dir="$(mktemp -d)"
    trap 'rm -rf "${test_dir}"' EXIT
    # Every child process inherits these, so any access to the live Pi home fails loudly in the group that touched it.
    guard_href="$(node -e 'process.stdout.write(new URL("file://" + process.argv[1]).href)' "{{ REPO }}/tests/suite-isolation-guard.mjs")"
    export ISOLATION_GUARD_HOME="${HOME}"
    export ISOLATION_GUARD_LOG="${test_dir}/violations.log"
    : > "${ISOLATION_GUARD_LOG}"
    export NODE_OPTIONS="--import=${guard_href}"
    summary=()
    overall=0

    run_group() {
        name="$1"
        shift

        status=0
        out="$("$@" 2>&1)" || status=$?

        # Keep the full output on stdout so the log file holds it as before.
        printf '%s\n' "$out"

        # The counts come from the Node test runner's summary lines, "ℹ pass" and "ℹ fail". If that
        # format changes, no line matches and the group falls back to one result by exit status, the
        # same way a check group is counted here.
        pass=""
        fail=""
        if line=$(printf '%s\n' "$out" | grep '^ℹ pass ' | head -1); then pass=${line#ℹ pass }; fi
        if line=$(printf '%s\n' "$out" | grep '^ℹ fail ' | head -1); then fail=${line#ℹ fail }; fi
        # A check group has no test counts: one run is one result.
        if [ -z "${pass}" ] && [ -z "${fail}" ]; then
            pass=0
            fail=0
            if [ "${status}" -eq 0 ]; then pass=1; else fail=1; fi
        fi

        if [ "${status}" -ne 0 ]; then overall=1; fi
        summary+=("${name} pass=${pass} fail=${fail}")
    }

    run_group "typecheck" just -f "${justfile}" typecheck
    gen_dir="{{ REPO }}/extensions/permission-mode-generator"
    # Generator tests author their own fixtures in temporary directories, so a failure there cannot come from a changed
    # configuration file. The sample comparison reads this repository's example configuration and its committed fixture,
    # so it is reported as a separate group. Running `just perm test` directly still runs every *.test.ts here at once.
    # Every other group takes all *.test.ts in its own directory, so a new test file is picked up without editing this
    # script. The permission-mode-generator directory is the exception: its tests are reported as three groups, so its
    # files are named here. tests/test-group-coverage.test.ts fails if any test file belongs to no group.
    run_group "perm generator test" node --test "${gen_dir}/generate.test.ts" "${gen_dir}/json-roundtrip.test.ts" "${gen_dir}/merge.test.ts" "${gen_dir}/migrate.test.ts"
    run_group "perm sample test" node --test "${gen_dir}/sample-integration.test.ts"
    run_group "subagent config test" node --test "{{ REPO }}/extensions/permission-mode-generator/config.test.ts"
    run_group "shared lib test" node --test "{{ REPO }}/lib/"*.test.ts
    run_group "just-tools test" just -f "${justfile}" just-tools
    run_group "git-tools test" just -f "${justfile}" git-tools
    run_group "cwd-guard test" just -f "${justfile}" cwd-guard test
    run_group "provider-rules check" node "{{ REPO }}/extensions/provider-rules/check.ts" --config "${fixture_dir}/provider-rules.example.jsonc"
    run_group "provider-rules test" just -f "${justfile}" provider-rules test
    run_group "feature-ledger check" just -f "${justfile}" feature-ledger check
    run_group "feature-ledger test" just -f "${justfile}" feature-ledger test
    run_group "agent-orchestration check" just -f "${justfile}" agent-orchestration check
    run_group "agent-orchestration test" just -f "${justfile}" agent-orchestration test
    run_group "ui-capture test" just -f "${justfile}" ui-capture
    run_group "skills test" just -f "${justfile}" skills
    run_group "agent-profiles test" just -f "${justfile}" agent-profiles
    run_group "test group coverage" node --test "{{ REPO }}/tests/test-group-coverage.test.ts"
    run_group "suite isolation" node --test "{{ REPO }}/tests/suite-isolation.test.ts"

    echo
    echo "summary:"
    if [ ${#summary[@]} -gt 0 ]; then
        for line in "${summary[@]}"; do echo "${line}"; done
    fi

    exit "${overall}"

# Run the tests for the just-tools extension. The permission-mode merge and generate tests belong to `just perm`, which owns them. Pass Node options after `--` (for example `just just-tools -- --test-name-pattern=grep`).
[group('test')]
just-tools *args="":
    #!/usr/bin/env bash
    set -euo pipefail

    # Drop the empty entry just supplies for an empty variadic default, and any literal --.
    forwarded=()
    for arg in "$@"; do
        if [ -n "${arg}" ] && [ "${arg}" != "--" ]; then forwarded+=("${arg}"); fi
    done

    cmd=(node --test "{{ REPO }}/extensions/just-tools/"*.test.ts)
    if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
    if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi

# Run the Git inspection tool tests. Pass Node options after `--` (for example `just git-tools -- --test-name-pattern=diff`).
[group('test')]
git-tools *args="":
    #!/usr/bin/env bash
    set -euo pipefail

    # Drop the empty entry just supplies for an empty variadic default, and any literal --.
    forwarded=()
    for arg in "$@"; do
        if [ -n "${arg}" ] && [ "${arg}" != "--" ]; then forwarded+=("${arg}"); fi
    done

    cmd=(node --test "{{ REPO }}/extensions/git-tools/"*.test.ts)
    if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
    if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi

# Test the cwd-guard extension. Actions: test, probe, or probe-jiti. All probe actions run the manual integration probe against a package root. PI_CWD_GUARD_PERMISSION_MODES_ROOT is optional for the guard but required for probe. Use probe-jiti, which loads through Pi's own loader (jiti's ESM register hook); plain probe needs a source checkout with its dependencies installed. See extensions/cwd-guard/README.md for the resolution order and the loader requirement. Pass Node options after `--` (for example `just cwd-guard test -- --test-name-pattern=resolveMode`).
[arg('action', pattern='test|probe|probe-jiti', help='test, probe, or probe-jiti')]
[group('test')]
cwd-guard action="test" *args="":
    #!/usr/bin/env bash
    set -euo pipefail

    ext_dir="{{ REPO }}/extensions/cwd-guard"
    action="$1"
    shift; # Shift for `action`

    # Drop the empty entry just supplies for an empty variadic default, and any literal --.
    forwarded=()
    for arg in "$@"; do
        if [ -n "${arg}" ] && [ "${arg}" != "--" ]; then forwarded+=("${arg}"); fi
    done

    case "${action}" in
        test)
            cmd=(node --test "${ext_dir}/rules.test.ts" "${ext_dir}/index.test.ts")
            if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
            if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi
            ;;
        probe)
            cmd=(node --test "${ext_dir}/probe.integration.test.ts")
            if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
            if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi
            ;;
        probe-jiti)
            # Same contract as runtime: Pi loads extensions through jiti, so the probe must use its loader.
            hook="$(node -e 'process.stdout.write(require.resolve("jiti/lib/jiti-register.mjs"))' 2>/dev/null || true)"
            if [ -z "${hook}" ]; then
                for candidate in "${HOME}/.pi/agent/install/releases/"*/node_modules/jiti/lib/jiti-register.mjs; do
                    if [ -f "${candidate}" ]; then hook="${candidate}"; break; fi
                done
            fi
            if [ -z "${hook}" ]; then
                echo "cannot resolve jiti's ESM register hook from this project or Pi's installed copy" >&2
                exit 2
            fi
            cmd=(node --import "file://${hook}" --test "${ext_dir}/probe.integration.test.ts")
            if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
            if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi
            ;;
        *)
            echo "unknown action: ${action}" >&2
            exit 2
            ;;
    esac

# Generate/check permissionModes and optional subagents outputs from ~/.pi/agent/permissions.src.jsonc; $file paths are source-relative. Migrate imports the old source and settings. Use --force with gen to overwrite drift; pass-through flags go after `--`.
[arg('force', long='force', value='true', help='Specify --force with gen to overwrite a drifted output')]
[arg('action', pattern='gen|check|migrate|test', help='gen, check, migrate, or test')]
[group('perm')]
perm action="gen" force="false" *args="":
    #!/usr/bin/env bash
    set -euo pipefail

    gen_dir="{{ REPO }}/extensions/permission-mode-generator"
    action="$1"
    force="$2"
    shift; # Shift for `action`
    shift; # Shift for `force`

    # Drop the empty entry just supplies for an empty variadic default, and any literal --.
    forwarded=()
    for arg in "$@"; do
        if [ -n "${arg}" ] && [ "${arg}" != "--" ]; then forwarded+=("${arg}"); fi
    done

    case "${action}" in
        gen)
            cmd=(node "${gen_dir}/generate.ts" gen)
            if [ "${force}" = "true" ]; then cmd+=("--force"); fi
            if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
            if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi
            ;;
        check)
            cmd=(node "${gen_dir}/generate.ts" check)
            if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
            if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi
            ;;
        migrate)
            cmd=(node "${gen_dir}/generate.ts" migrate)
            if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
            if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi
            ;;
        test)
            cmd=(node --test "${gen_dir}"/*.test.ts)
            if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
            if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi
            ;;
        *)
            echo "unknown action: ${action}" >&2
            exit 2
            ;;
    esac

# Check or test the provider rules config (prompt rules and truncation recovery). Actions: check, or test. Pass Node options after `--` (for example `just provider-rules test -- --test-name-pattern=resolve`).
[arg('action', pattern='check|test', help='check, or test')]
[group('test')]
provider-rules action="check" *args="":
    #!/usr/bin/env bash
    set -euo pipefail

    ext_dir="{{ REPO }}/extensions/provider-rules"
    action="$1"
    shift; # Shift for `action`

    # Drop the empty entry just supplies for an empty variadic default, and any literal --.
    forwarded=()
    for arg in "$@"; do
        if [ -n "${arg}" ] && [ "${arg}" != "--" ]; then forwarded+=("${arg}"); fi
    done

    case "${action}" in
        check)
            cmd=(node "${ext_dir}/check.ts")
            if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
            if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi
            ;;
        test)
            cmd=(node --test "${ext_dir}"/*.test.ts)
            if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
            if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi
            ;;
        *)
            echo "unknown action: ${action}" >&2
            exit 2
            ;;
    esac

# Check or test the feature-ledger extension. Actions: check, or test. Check defaults to the reference ledger and accepts a real-ledger path. Pass Node options after `--` (for example `just feature-ledger test -- --test-name-pattern=round-trip`).
[arg('action', pattern='check|test', help='check, or test')]
[group('test')]
feature-ledger action="check" *args="":
    #!/usr/bin/env bash
    set -euo pipefail

    ext_dir="{{ REPO }}/extensions/feature-ledger"
    action="$1"
    shift; # Shift for `action`

    # Drop the empty entry just supplies for an empty variadic default, and any literal --.
    forwarded=()
    for arg in "$@"; do
        if [ -n "${arg}" ] && [ "${arg}" != "--" ]; then forwarded+=("${arg}"); fi
    done

    case "${action}" in
        check)
            cmd=(node "${ext_dir}/check.ts")
            if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
            if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi
            ;;
        test)
            cmd=(node --test "${ext_dir}"/*.test.ts)
            if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
            if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi
            ;;
        *)
            echo "unknown action: ${action}" >&2
            exit 2
            ;;
    esac

# Check or test the agent-orchestration extension. Actions: check, or test. Pass Node options after `--` (for example `just agent-orchestration test -- --test-name-pattern=scoring`).
[arg('action', pattern='check|test', help='check, or test')]
[group('test')]
agent-orchestration action="check" *args="":
    #!/usr/bin/env bash
    set -euo pipefail

    ext_dir="{{ REPO }}/extensions/agent-orchestration"
    action="$1"
    shift; # Shift for `action`

    # Drop the empty entry just supplies for an empty variadic default, and any literal --.
    forwarded=()
    for arg in "$@"; do
        if [ -n "${arg}" ] && [ "${arg}" != "--" ]; then forwarded+=("${arg}"); fi
    done

    case "${action}" in
        check)
            cmd=(node "${ext_dir}/check.ts")
            if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
            if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi
            ;;
        test)
            cmd=(node --test "${ext_dir}"/*.test.ts)
            if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
            if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi
            ;;
        *)
            echo "unknown action: ${action}" >&2
            exit 2
            ;;
    esac

# Run deterministic UI capture core tests. Pass Node options after `--` (for example `just ui-capture -- --test-name-pattern=capture`).
[group('test')]
ui-capture *args="":
    #!/usr/bin/env bash
    set -euo pipefail

    # Drop the empty entry just supplies for an empty variadic default, and any literal --.
    forwarded=()
    for arg in "$@"; do
        if [ -n "${arg}" ] && [ "${arg}" != "--" ]; then forwarded+=("${arg}"); fi
    done

    cmd=(node --test "{{ REPO }}/extensions/ui-capture/"*.test.ts "{{ REPO }}/extensions/ui-capture/artifacts/"*.test.ts "{{ REPO }}/extensions/ui-capture/shared/"*.test.ts "{{ REPO }}/extensions/ui-capture/server/"*.test.ts)
    if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
    if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi

# Run the skill script tests. Use --skill <name> to limit the run to one skill. Pass Node options after `--` (for example `just skills -- --test-name-pattern=flow`).
[arg('skill', long='skill', value='', help='Specify --skill <name> to limit the run to one skill')]
[group('test')]
skills skill="" *args="":
    #!/usr/bin/env bash
    set -euo pipefail

    skill="$1"
    shift; # Shift for `skill`

    # Drop the empty entry just supplies for an empty variadic default, and any literal --.
    forwarded=()
    for arg in "$@"; do
        if [ -n "${arg}" ] && [ "${arg}" != "--" ]; then forwarded+=("${arg}"); fi
    done

    files=()
    for f in $(find "{{ REPO }}/skills${skill:+/${skill}}" -name '*.test.mjs'); do files+=("${f}"); done
    if [ ${#files[@]} -eq 0 ]; then
        echo "no skill test files found${skill:+ in skills/${skill}}" >&2
        exit 1
    fi
    cmd=(node --test)
    if [ ${#files[@]} -gt 0 ]; then cmd+=("${files[@]}"); fi
    if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
    if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi

# Run agent-profiles tests. Pass Node options after `--` (for example `just agent-profiles -- --test-name-pattern=search`).
[group('test')]
agent-profiles *args="":
    #!/usr/bin/env bash
    set -euo pipefail

    ext_dir="{{ REPO }}/extensions/agent-profiles"

    # Drop the empty entry just supplies for an empty variadic default, and any literal --.
    forwarded=()
    for arg in "$@"; do
        if [ -n "${arg}" ] && [ "${arg}" != "--" ]; then forwarded+=("${arg}"); fi
    done

    cmd=(node --test "${ext_dir}"/*.test.ts)
    if [ ${#forwarded[@]} -gt 0 ]; then cmd+=("${forwarded[@]}"); fi
    if [ ${#cmd[@]} -gt 0 ]; then "${cmd[@]}"; fi
