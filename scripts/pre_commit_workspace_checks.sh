#!/usr/bin/env bash
# Project checks for pre-commit: lint, format, compile; CI also builds.
# Uses `nx affected` against a base ref for speed; falls back to full checks
# when no base ref exists (e.g. first commit). Tests run in their own workflow.
set -euo pipefail

# Resolved before the pushd: BASH_SOURCE may be relative to the caller's cwd.
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
gitroot="$(git rev-parse --show-toplevel)"
pushd "$gitroot" >/dev/null

nx_parallel="${NX_PARALLEL:-8}"

# Compile and build get their OWN, lower fan-out. Lint and format stream files
# one at a time, so eight of them cost little; `tsc` holds a whole type program
# resident, and these are not comparable workloads. Measured peak RSS for a
# single process, macOS, TypeScript 5.x:
#
#   traycer-clients-gui-app  `tsc -b`        ~3.5 GB
#   @traycer/protocol        `tsc --noEmit`  ~1.35 GB
#   @traycer-clients/shared  `tsc --noEmit`  ~1.15 GB
#
# A change touching protocol + shared + gui-app makes all three (plus their
# dependents) affected at once, so at --parallel=8 the compile step alone asks
# for ~6 GB before counting desktop, the CLI, and nx's own workers. That
# exhausts a CI runner and thrashes a developer machine, and it surfaces as a
# failed task rather than anything that names memory.
#
# Override with NX_COMPILE_PARALLEL when you know the box can take it.
nx_compile_parallel="${NX_COMPILE_PARALLEL:-3}"

# CI is GitHub Actions, which sets both variables itself. CI alone is not
# enough: an agent's tool shell can export it on a laptop, and the CI lanes
# below lint every affected project, skip the machine slot and build.
is_ci() {
  [ -n "${CI:-}" ] && [ -n "${GITHUB_ACTIONS:-}" ]
}

workspace_check_lane=all
if is_ci; then
  workspace_check_lane="${WORKSPACE_CHECK_LANE:-all}"
fi

# LOCAL runs differ from CI in four ways, all for memory. Agents commit from
# several worktrees at once, and each check below holds a whole type program
# resident, so a commit used to cost ~8 GB (gui-app `tsgo -b`, never warm) +
# ~5 GB (whole-project type-aware lint) + ~5 GB (desktop's vite build), times
# every concurrent commit.
#
#   1. One machine-wide slot (scripts/machine-slot.sh) for the whole run,
#      shared with the internal monorepo's hook, so concurrent commits queue
#      instead of stacking their peaks. `auto` is a pool of one slot file per
#      16 GB of RAM plus an admission check, first come first served: a
#      commit takes a free file only when nothing else is held, or while
#      16 GiB plus 12 GiB per held slot file is available (every holder is
#      assumed not to have peaked yet, however long it has held its slot).
#      TRAYCER_MACHINE_SLOTS sets a pool of that exact size and turns
#      admission off.
#   2. Lint covers only the files this branch changed
#      (scripts/lint-changed-files.mjs); CI lints every affected project.
#   3. Format covers only the staged files; CI checks the whole repository.
#   4. No `build`: bundling verifies packaging, not types, and CI runs it.
#      The exception is @traycer/protocol, whose build is a declaration emit
#      plus registry validation, errors `compile` (--noEmit) cannot see. It
#      builds locally when affected (~1.35 GB, no bundler).
#
# The compile targets themselves are incremental and single-threaded in every
# lane, so a warm local re-check costs seconds and ~2 GB.

# The linters run with --fix, which would quietly repair a violation and pass.
# A dirty tree after them is the failure.
run_lint_checks() {
  bun x nx affected --target=lint "$@" --parallel="${nx_parallel}"
  git diff --exit-code
}

run_format_checks() {
  if is_ci; then
    bun run format:check
  elif [ -z "${PRE_COMMIT:-}" ]; then
    # A manual workspace check has no preceding format hook.
    bun run format
  fi
}

# A manual pre-commit run checks the whole tree, as do formatter changes
# and commits with more files than one command line should carry.
run_local_format() {
  local file files=()
  # Git supplies the index to commit hooks. A manual --all-files run can
  # have nothing staged even when tracked files need formatting.
  if [ -z "${GIT_INDEX_FILE:-}" ]; then
    bun run format
    return
  fi
  # Left out: a gitlink, which is that repository's to format, and a symlink,
  # whose target oxfmt would rewrite.
  while IFS= read -r -d '' file; do
    case "$file" in
      package.json|bun.lock|.oxfmtrc.json|.prettierignore|.gitignore) bun run format; return ;;
    esac
    if [ -f "$file" ] && [ ! -L "$file" ]; then files+=("./$file"); fi
  done < <(git diff --cached --name-only --no-renames -z --ignore-submodules=all)
  if [ "${#files[@]}" -gt 500 ]; then
    bun run format
  elif [ "${#files[@]}" -gt 0 ]; then
    # Naming a file turns off oxfmt's own .gitignore lookup, so both of the
    # ignore files a whole run reads are passed.
    bun x --no-install oxfmt --ignore-path=.gitignore \
      --ignore-path=.prettierignore --no-error-on-unmatched-pattern "${files[@]}"
  fi
}

run_local_lint_checks() {
  bun scripts/lint-changed-files.mjs "$1"
}

run_compile_checks() {
  bun x nx affected --target=compile "$@" --parallel="${nx_compile_parallel}"
}

run_build_checks() {
  bun x nx affected --target=build "$@" --parallel="${nx_compile_parallel}"
}

# `nx affected` has no project filter (it forwards --projects to every
# affected target), so ask which projects are affected and run one target.
run_local_protocol_build() {
  local affected
  affected="$(bun x nx show projects --affected --base="$1" \
    --projects=@traycer/protocol --json)"
  case "${affected}" in
    *'"@traycer/protocol"'*) bun x nx run @traycer/protocol:build --tui=false ;;
  esac
}

run_full_checks() {
  echo "Running full workspace checks..."
  case "${workspace_check_lane}" in
    lint) bun run lint ;;
    compile) bun run compile ;;
    build) bun run build ;;
    all)
      bun run lint
      run_format_checks
      bun run compile
      if is_ci; then bun run build; fi
      ;;
    *) echo "Unknown WORKSPACE_CHECK_LANE: ${workspace_check_lane}" >&2; exit 2 ;;
  esac
}

run_affected() {
  local args=("$@")
  case "${workspace_check_lane}" in
    lint) run_lint_checks "${args[@]}" ;;
    compile) run_compile_checks "${args[@]}" ;;
    build) run_build_checks "${args[@]}" ;;
    all)
      run_lint_checks "${args[@]}"
      run_format_checks
      bun x nx affected --targets=compile,build "${args[@]}" \
        --parallel="${nx_compile_parallel}"
      ;;
    *) echo "Unknown WORKSPACE_CHECK_LANE: ${workspace_check_lane}" >&2; exit 2 ;;
  esac
}

run_local_affected() {
  local base="$1"
  shift
  run_local_lint_checks "${base}"
  run_format_checks
  run_compile_checks --base="${base}" "$@"
  run_local_protocol_build "${base}"
}

# The format hook runs before, and independently of, the workspace slot.
if [ "${1:-}" = --format ]; then
  if is_ci; then
    run_format_checks
  else
    run_local_format
  fi
elif is_ci && [ -n "${NX_BASE:-}" ] && [ -n "${NX_HEAD:-}" ]; then
  echo "Affected workspace checks (${NX_BASE}..${NX_HEAD})..."
  run_affected --base="${NX_BASE}" --head="${NX_HEAD}" --tui=false
else
  # The hook runs shellcheck without -x, so it cannot follow this file.
  # shellcheck disable=SC1091
  . "${script_dir}/machine-slot.sh"
  if ! is_ci; then
    machine_slot_acquire commit-checks auto
  fi

  base_ref=""
  for ref in origin/main main HEAD~1; do
    if git rev-parse --verify "${ref}" >/dev/null 2>&1; then
      base_ref="${ref}"
      break
    fi
  done

  if [ -z "${base_ref}" ]; then
    run_full_checks
  else
    echo "Affected workspace checks (base: ${base_ref})..."
    if is_ci; then
      run_affected --base="${base_ref}" --tui=false
    else
      run_local_affected "${base_ref}" --tui=false
    fi
  fi
fi

popd >/dev/null
