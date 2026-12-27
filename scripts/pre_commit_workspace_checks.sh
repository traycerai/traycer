#!/usr/bin/env bash
# Project checks for pre-commit: lint, format, compile; CI also builds.
# Uses `nx affected` against a base ref for speed; falls back to full checks
# when no base ref exists (e.g. first commit). Tests run in their own workflow.
set -euo pipefail

# The merge modes are read and, under CI, left before anything runs: the
# `static` job runs every pre-commit-stage hook with `pre-commit run
# --all-files` and has no bun, so the merge hooks must call no program there,
# whether or not a MERGE_HEAD file exists.
merge_mode=""
case "${1-}" in
  "") ;;
  --merge-commit) merge_mode=commit ;;
  --auto-merge) merge_mode=auto ;;
  *) echo "Unknown argument: $1" >&2; exit 2 ;;
esac
if [ -n "${merge_mode}" ] && [ -n "${CI:-}" ] && [ -n "${GITHUB_ACTIONS:-}" ]; then
  exit 0
fi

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

# LOCAL runs differ from CI in three ways, all for memory. Agents commit from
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
#   3. No `build`: bundling verifies packaging, not types, and CI runs it.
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
  else
    bun run format
  fi
}

run_local_lint_checks() {
  bun scripts/lint-changed-files.mjs "$@"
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

# pre-commit narrows every hook to a merge's conflict files, so on a merge
# without conflicts `workspace-checks` is never launched. `merge-checks`
# (always_run) checks the merged tree instead: bound to `pre-commit` it
# finishes a merge made with `git commit` (MERGE_HEAD exists), bound to
# `pre-merge-commit` it checks a merge git commits by itself.
#
# The checked set is what the staged merge result changes against the base.
# nx is given a commit made from that staged tree with the base as its only
# parent (`--base`/`--head`), so it computes the set from that diff exactly
# as it does for an ordinary commit of the same change: a lone `--base` would
# add the merge base with HEAD and every uncommitted and untracked file, and
# a list of file names would make nx treat each file as wholly changed.
# Git records the incoming parents for a merge finished with git commit.
# The automatic hook runs earlier, so compare against HEAD.
resolve_merge_base() {
  local head_sha lines
  head_sha="$(git rev-parse HEAD)"
  merge_base="${head_sha}"
  merge_label="first parent"
  if [ "${merge_mode}" = commit ]; then
    lines="$(awk 'END { print NR }' "${merge_head_file}")"
    merge_parents=$((lines + 1))
    if [ "${lines}" -eq 1 ]; then
      merge_base="$(sed -n 1p "${merge_head_file}")"
      merge_label="MERGE_HEAD"
      merge_base_source="MERGE_HEAD"
    else
      merge_base_source="first parent: more than one merged-in commit"
    fi
    return 0
  fi

  merge_parents="unknown (not readable before the merge commit exists)"
  merge_base_source="first parent: Git has not recorded the incoming parents"
}

# Sets merge_tree and merge_commit: a commit of the staged tree whose only
# parent is the base. Fixed identity and dates make the same tree and base give
# the same object, so a repeated attempt writes nothing new; no ref, reflog
# entry or hook is involved. A failure refuses the merge: there is no second
# way to select projects.
make_comparison_commit() {
  local output
  if ! output="$(git write-tree 2>&1)"; then
    echo "merge-checks: cannot make the comparison commit: ${output}" >&2
    exit 1
  fi
  merge_tree="${output}"
  if ! output="$(GIT_AUTHOR_NAME=merge-checks GIT_AUTHOR_EMAIL=merge-checks@localhost \
    GIT_COMMITTER_NAME=merge-checks GIT_COMMITTER_EMAIL=merge-checks@localhost \
    GIT_AUTHOR_DATE=1970-01-01T00:00:00Z GIT_COMMITTER_DATE=1970-01-01T00:00:00Z \
    git commit-tree --no-gpg-sign "${merge_tree}" -p "${merge_base}" -m merge-checks 2>&1)"; then
    echo "merge-checks: cannot make the comparison commit: ${output}" >&2
    exit 1
  fi
  merge_commit="${output}"
}

run_merge_protocol_build() {
  local affected
  affected="$(bun x nx show projects --affected "${nx_range[@]}" \
    --projects=@traycer/protocol --json)"
  case "${affected}" in
    *'"@traycer/protocol"'*) bun x nx run @traycer/protocol:build --tui=false ;;
  esac
}

run_merge_checks() {
  local affected names count
  resolve_merge_base

  # shellcheck disable=SC1091
  . "${script_dir}/machine-slot.sh"
  machine_slot_acquire commit-checks auto

  make_comparison_commit
  nx_range=(--base="${merge_base}" --head="${merge_commit}")
  echo "merge-checks: parents=${merge_parents} base=${merge_base} (${merge_label}) tree=${merge_tree}"
  echo "merge-checks: base source: ${merge_base_source}"
  echo "merge-checks: changed files vs base: $(git diff --numstat --no-renames "${merge_base}" "${merge_commit}" | wc -l | tr -d ' ')"
  affected="$(bun x nx show projects --affected "${nx_range[@]}" --json)"
  if [ "${affected}" = "[]" ]; then
    echo "merge-checks: affected projects: 0 (nothing to check)"
    return 0
  fi
  names="$(printf '%s' "${affected}" | tr -d '[]"' | tr ',\n' '  ' | xargs)"
  count="$(printf '%s' "${names}" | wc -w | tr -d ' ')"
  echo "merge-checks: affected projects (${count}): ${names}"

  run_local_lint_checks "${merge_base}" --exact-base "${merge_commit}"
  run_format_checks
  # `tee` keeps nx's own task lines in the hook's output; they are the
  # per-project record of which compiles ran and which were replayed.
  compile_log=""
  trap 'rm -f "${compile_log}"' EXIT
  compile_log="$(mktemp)"
  run_compile_checks "${nx_range[@]}" --outputStyle=static-failures-only 2>&1 | tee "${compile_log}"
  # nx prints no per-task lines in some environments (an agent shell with a plain
  # `--tui=false`); a count of zero from nothing would be wrong, so say so.
  if grep -qE 'nx run [^ ]+:compile' "${compile_log}"; then
    echo "merge-checks: compile: ran $(grep -cE 'nx run [^ ]+:compile *$' "${compile_log}" || true), replayed $(grep -cE 'nx run [^ ]+:compile +\[(existing outputs match the cache, left as is|local cache)\]' "${compile_log}" || true)"
  else
    echo "merge-checks: compile: ran/replayed not determined (no per-task lines in nx output)"
  fi
  run_merge_protocol_build
}

merge_head_file=""
if ! is_ci; then merge_head_file="$(git rev-parse --git-path MERGE_HEAD)"; fi

if [ -n "${merge_mode}" ]; then
  if [ "${merge_mode}" = commit ] && [ ! -f "${merge_head_file}" ]; then exit 0; fi
  run_merge_checks
  exit 0
fi

if [ -f "${merge_head_file}" ]; then
  echo "workspace-checks: merge commit, handled by merge-checks"
  exit 0
fi

if is_ci && [ -n "${NX_BASE:-}" ] && [ -n "${NX_HEAD:-}" ]; then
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
