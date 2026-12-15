// Tests for scripts/pre_commit_workspace_checks.sh, the OSS local pre-commit
// hook. Modeled on the internal monorepo's harness for its own hook test
// (scripts/__tests__/pre-commit-workspace-checks-cache.test.mjs): stub `bun`
// and `git` as shell functions inside the SAME bash process that sources the
// hook, and log every `bun`/`bun x` invocation's argv, NUL-delimited so an
// empty argument can't be lost, to a file the test reads back afterward.
//
// The hook iterates candidate base refs `origin/main main HEAD~1` (in that
// order) via `git rev-parse --verify`; the stub here verifies only
// `origin/main`, matching a normal clone with a remote.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(fileURLToPath(new URL("..", import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts", "pre_commit_workspace_checks.sh");

// Logs every `bun`/`bun x` call's argv. `git` is stubbed separately below so
// only `origin/main` verifies as a base ref, and everything else about git
// (rev-parse --show-toplevel) returns the fixture root.
//
// Unlike the internal hook, the OSS local lane also invokes bun DIRECTLY on
// a script path (`bun scripts/lint-changed-files.mjs <base>`), not only as
// `bun run ...` / `bun x ...`, so the stub accepts that shape too.
const BASH_PRELUDE = [
  "set -euo pipefail",
  "bun() {",
  '  case "${1-}" in run|x|*.mjs) ;; *) return 97 ;; esac',
  '  printf "%s\\0" "$#" >> "$WORKSPACE_CHECK_CALLS"',
  '  for argument do printf "%s\\0" "$argument" >> "$WORKSPACE_CHECK_CALLS"; done',
  // `nx show projects --affected` answers from WORKSPACE_CHECK_AFFECTED.
  '  if [ "${2-}" = "nx" ] && [ "${3-}" = "show" ]; then printf "%s" "${WORKSPACE_CHECK_AFFECTED:-[]}"; fi',
  // `nx affected --target=compile` prints WORKSPACE_CHECK_COMPILE_OUTPUT and
  // exits with WORKSPACE_CHECK_COMPILE_STATUS.
  '  if [ "${2-}" = "nx" ] && [ "${3-}" = "affected" ]; then',
  "    for argument do",
  '      if [ "$argument" = "--target=compile" ]; then',
  '        if [ -n "${WORKSPACE_CHECK_COMPILE_OUTPUT:-}" ]; then printf "%s\\n" "$WORKSPACE_CHECK_COMPILE_OUTPUT"; fi',
  '        return "${WORKSPACE_CHECK_COMPILE_STATUS:-0}"',
  "      fi",
  "    done",
  "  fi",
  "}",
  "git() {",
  '  if [ "$#" -eq 2 ] && [ "$1" = "rev-parse" ] && [ "$2" = "--show-toplevel" ]; then',
  '    printf "%s" "$WORKSPACE_CHECK_ROOT"',
  "    return 0",
  "  fi",
  '  if [ "$#" -eq 3 ] && [ "$1" = "rev-parse" ] && [ "$2" = "--verify" ] && [ "$3" = "origin/main" ]; then',
  '    printf "%s" "origin/main"',
  "    return 0",
  "  fi",
  // The comparison commit: its argv, and the identity and dates it was made
  // with.
  '  if [ "${1-}" = "commit-tree" ]; then',
  '    printf "%s\\n" "$*" >> "$WORKSPACE_CHECK_GIT_LOG"',
  '    printf "%s\\n" "${GIT_AUTHOR_NAME-unset}" "${GIT_AUTHOR_EMAIL-unset}" "${GIT_AUTHOR_DATE-unset}" "${GIT_COMMITTER_NAME-unset}" "${GIT_COMMITTER_EMAIL-unset}" "${GIT_COMMITTER_DATE-unset}" >> "$WORKSPACE_CHECK_IDENTITY"',
  '    if [ -n "${WORKSPACE_CHECK_COMMIT_TREE_ERROR:-}" ]; then',
  '      echo "$WORKSPACE_CHECK_COMMIT_TREE_ERROR" >&2',
  "      return 128",
  "    fi",
  '    printf "%s\\n" "$WORKSPACE_CHECK_COMPARISON"',
  "    return 0",
  "  fi",
  // One numstat line per file the comparison commit changes against the base.
  '  if [ "${1-}" = "diff" ] && [ "${2-}" = "--numstat" ]; then',
  '    printf "%s\\n" "$*" >> "$WORKSPACE_CHECK_GIT_LOG"',
  '    printf "%s" "$WORKSPACE_CHECK_CHANGED" | while IFS= read -r path; do printf "1\\t0\\t%s\\n" "$path"; done',
  "    return 0",
  "  fi",
  // A merge in progress: the MERGE_HEAD path (the file may not exist), HEAD's
  // full sha and the tree a merge commit would record.
  '  if [ "$#" -eq 3 ] && [ "$1" = "rev-parse" ] && [ "$2" = "--git-path" ] && [ "$3" = "MERGE_HEAD" ]; then',
  '    printf "%s\\n" "$WORKSPACE_CHECK_MERGE_HEAD_PATH"',
  "    return 0",
  "  fi",
  '  if [ "$1" = "rev-parse" ] && [ "${!#}" = "HEAD" ]; then',
  '    printf "%s\\n" "$WORKSPACE_CHECK_HEAD"',
  "    return 0",
  "  fi",
  '  if [ "$#" -eq 1 ] && [ "$1" = "write-tree" ]; then',
  '    if [ -n "${WORKSPACE_CHECK_WRITE_TREE_ERROR:-}" ]; then',
  '      echo "$WORKSPACE_CHECK_WRITE_TREE_ERROR" >&2',
  "      return 128",
  "    fi",
  '    printf "%s\\n" "$WORKSPACE_CHECK_TREE"',
  "    return 0",
  "  fi",
  // `git diff --exit-code`, the CI lint lane's check that --fix changed nothing.
  '  if [ "${1-}" = "diff" ]; then',
  '    printf "%s\\0" "$#" >> "$WORKSPACE_CHECK_CALLS"',
  '    for argument do printf "%s\\0" "$argument" >> "$WORKSPACE_CHECK_CALLS"; done',
  '    return "${WORKSPACE_CHECK_DIRTY:-0}"',
  "  fi",
  "  return 1",
  "}",
  // The arguments after the script path reach the hook as its own arguments;
  // the script's path is shifted off first so `source` does not leave it in
  // the hook's `$1`.
  'hook_under_test="$1"',
  "shift",
  'source "$hook_under_test" "$@"',
].join("\n");
const HEAD_SHA = "a".repeat(40);
const MERGE_SHA = "b".repeat(40);
const OTHER_MERGE_SHA = "c".repeat(40);
const TREE_SHA = "d".repeat(40);
const COMPARISON_SHA = "9".repeat(40);
const FAIL_CLOSED_STUB = [
  "#!/bin/sh",
  "echo unexpected tool invocation >&2",
  "exit 97",
].join("\n");

function createStub(name, body) {
  const directory = mkdtempSync(join(tmpdir(), "oss-workspace-checks-"));
  const file = join(directory, name);
  writeFileSync(file, body, "utf8");
  chmodSync(file, 0o755);
  return { directory, file };
}

// `githubActions` unset follows `ci`: a real runner sets both, and an agent's
// laptop shell may set CI alone.
//
// `mergeHead` is the lines of the MERGE_HEAD file, or undefined for none.
// `changed` is the paths the staged merge result changes against the base.
// `writeTreeError` and `commitTreeError` are what git prints when it fails to
// make the tree or the comparison commit (undefined: it works).
// `args` are the hook's own arguments. A nonzero exit fails the harness unless
// `allowFailure` is set.
function runHook({
  ci,
  githubActions,
  base,
  head,
  affected,
  lane,
  dirty,
  mergeHead,
  changed,
  writeTreeError,
  commitTreeError,
  args,
  compileOutput,
  compileStatus,
  allowFailure,
}) {
  const fixture = mkdtempSync(join(tmpdir(), "oss-workspace-checks-root-"));
  const slotDir = mkdtempSync(join(tmpdir(), "oss-workspace-checks-slot-"));
  const callsFile = join(fixture, "calls.bin");
  const identityFile = join(fixture, "identity.log");
  const gitLogFile = join(fixture, "git.log");
  const mergeHeadPath = join(fixture, "MERGE_HEAD");
  if (mergeHead !== undefined) {
    writeFileSync(mergeHeadPath, `${mergeHead.join("\n")}\n`, "utf8");
  }
  const bunx = createStub("bunx", FAIL_CLOSED_STUB);
  const nx = createStub("nx", FAIL_CLOSED_STUB);

  const env = {
    ...process.env,
    PATH: `${bunx.directory}${delimiter}${nx.directory}${delimiter}${process.env.PATH}`,
    WORKSPACE_CHECK_CALLS: callsFile,
    WORKSPACE_CHECK_IDENTITY: identityFile,
    WORKSPACE_CHECK_COMPARISON: COMPARISON_SHA,
    WORKSPACE_CHECK_GIT_LOG: gitLogFile,
    WORKSPACE_CHECK_CHANGED: changed?.map((path) => `${path}\n`).join("") ?? "",
    WORKSPACE_CHECK_ROOT: fixture,
    TRAYCER_MACHINE_SLOT_DIR: slotDir,
    WORKSPACE_CHECK_MERGE_HEAD_PATH: mergeHeadPath,
    WORKSPACE_CHECK_HEAD: HEAD_SHA,
    WORKSPACE_CHECK_TREE: TREE_SHA,
    WORKSPACE_CHECK_COMPILE_STATUS: String(compileStatus ?? 0),
  };
  for (const role of ["AUTHOR", "COMMITTER"]) {
    for (const field of ["NAME", "EMAIL", "DATE"]) {
      delete env[`GIT_${role}_${field}`];
    }
  }
  if (compileOutput !== undefined) {
    env.WORKSPACE_CHECK_COMPILE_OUTPUT = compileOutput;
  }
  for (const [name, value] of [
    ["WORKSPACE_CHECK_WRITE_TREE_ERROR", writeTreeError],
    ["WORKSPACE_CHECK_COMMIT_TREE_ERROR", commitTreeError],
  ]) {
    if (value === undefined) delete env[name];
    else env[name] = String(value);
  }
  if (affected !== undefined) env.WORKSPACE_CHECK_AFFECTED = affected;
  else delete env.WORKSPACE_CHECK_AFFECTED;
  if (lane === undefined) delete env.WORKSPACE_CHECK_LANE;
  else env.WORKSPACE_CHECK_LANE = lane;
  if (dirty) env.WORKSPACE_CHECK_DIRTY = "1";
  else delete env.WORKSPACE_CHECK_DIRTY;
  if (ci) env.CI = "true";
  else delete env.CI;
  if (githubActions ?? ci) env.GITHUB_ACTIONS = "true";
  else delete env.GITHUB_ACTIONS;
  if (base === undefined) delete env.NX_BASE;
  else env.NX_BASE = base;
  if (head === undefined) delete env.NX_HEAD;
  else env.NX_HEAD = head;

  try {
    const result = spawnSync(
      "/bin/bash",
      ["-c", BASH_PRELUDE, "hook", SCRIPT, ...(args ?? [])],
      {
        cwd: fixture,
        encoding: "utf8",
        env,
      },
    );
    if (result.status !== 0 && !allowFailure) {
      throw new Error(
        `hook harness failed (${String(result.status)}): ${result.stderr || result.error?.message || result.stdout}`,
      );
    }
    let calls = [];
    if (existsSync(callsFile)) {
      const fields = readFileSync(callsFile, "utf8").split("\0");
      for (let index = 0; index < fields.length - 1;) {
        const argumentCount = Number(fields[index]);
        index += 1;
        calls.push(fields.slice(index, index + argumentCount));
        index += argumentCount;
      }
    }
    const identity = existsSync(identityFile)
      ? readFileSync(identityFile, "utf8").split("\n").filter(Boolean)
      : [];
    const gitLog = existsSync(gitLogFile)
      ? readFileSync(gitLogFile, "utf8").split("\n").filter(Boolean)
      : [];
    const slotLockFiles = existsSync(slotDir) ? readdirSync(slotDir) : [];
    return { result, calls, identity, gitLog, slotLockFiles };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
    rmSync(slotDir, { recursive: true, force: true });
    rmSync(bunx.directory, { recursive: true, force: true });
    rmSync(nx.directory, { recursive: true, force: true });
  }
}

function hasArgs(calls, ...needles) {
  return calls.some((args) => needles.every((needle) => args.includes(needle)));
}

function anyArgvContains(calls, substring) {
  return calls.some((args) => args.some((arg) => arg.includes(substring)));
}

describe("pre_commit_workspace_checks.sh (OSS, local lane)", () => {
  it("runs lint-changed-files, format, and an nx affected compile - no build when protocol is unaffected", () => {
    const { result, calls, slotLockFiles } = runHook({ ci: false });

    expect(result.status, result.stderr).toBe(0);

    // `bun scripts/lint-changed-files.mjs origin/main`
    expect(
      hasArgs(calls, "scripts/lint-changed-files.mjs", "origin/main"),
    ).toBe(true);
    // `bun run format`
    expect(hasArgs(calls, "run", "format")).toBe(true);
    // `bun x nx affected --target=compile --base=origin/main ...`
    const compileCall = calls.find(
      (args) =>
        args[0] === "x" &&
        args[1] === "nx" &&
        args[2] === "affected" &&
        args.includes("--target=compile") &&
        args.includes("--base=origin/main"),
    );
    expect(compileCall).toBeDefined();

    // The affected set was asked for protocol only, and with protocol not
    // in it nothing builds.
    expect(
      hasArgs(
        calls,
        "show",
        "projects",
        "--affected",
        "--base=origin/main",
        "--projects=@traycer/protocol",
      ),
    ).toBe(true);
    expect(anyArgvContains(calls, "build")).toBe(false);
    expect(anyArgvContains(calls, "--targets=compile,build")).toBe(false);
    expect(hasArgs(calls, "run", "build")).toBe(false);

    // The machine-wide slot was actually acquired: its lock file exists.
    expect(slotLockFiles).toContain("traycer-slot-commit-checks.0.lock");
  });

  it("builds only @traycer/protocol, by name, when it is affected", () => {
    const { result, calls } = runHook({
      ci: false,
      affected: '["@traycer/protocol"]',
    });

    expect(result.status, result.stderr).toBe(0);
    const buildCalls = calls.filter((args) =>
      args.some((arg) => arg.includes("build")),
    );
    // `nx run <project>:<target>`, never `nx affected --target=build`: the
    // latter builds every affected project, desktop's vite bundle included.
    expect(buildCalls).toEqual([
      ["x", "nx", "run", "@traycer/protocol:build", "--tui=false"],
    ]);
  });

  it("CI lane runs nx affected lint + compile,build and never touches the slot", () => {
    const { result, calls, slotLockFiles } = runHook({
      ci: true,
      base: "base-sha",
      head: "head-sha",
    });

    expect(result.status, result.stderr).toBe(0);

    const lintCall = calls.find(
      (args) =>
        args[0] === "x" &&
        args[1] === "nx" &&
        args[2] === "affected" &&
        args.includes("--target=lint"),
    );
    expect(lintCall).toBeDefined();

    const compileBuildCall = calls.find(
      (args) =>
        args[0] === "x" &&
        args[1] === "nx" &&
        args[2] === "affected" &&
        args.includes("--targets=compile,build"),
    );
    expect(compileBuildCall).toBeDefined();

    // `bun run format:check`, never `bun run format`
    expect(hasArgs(calls, "run", "format:check")).toBe(true);

    // CI never sources machine-slot.sh, so no lock file is created.
    expect(slotLockFiles).toEqual([]);
  });

  it("CI lint lane lints the affected projects, then checks the tree, and does nothing else", () => {
    const { result, calls } = runHook({
      ci: true,
      base: "base-sha",
      head: "head-sha",
      lane: "lint",
    });

    expect(result.status, result.stderr).toBe(0);
    expect(calls).toEqual([
      [
        "x",
        "nx",
        "affected",
        "--target=lint",
        "--base=base-sha",
        "--head=head-sha",
        "--tui=false",
        "--parallel=8",
      ],
      ["diff", "--exit-code"],
    ]);
  });

  // The linters run with --fix. Under pre-commit a hook that changes a file
  // fails; this job has no pre-commit around it, so the lane has to.
  it("CI lint lane fails when --fix changed a file", () => {
    expect(() =>
      runHook({
        ci: true,
        base: "base-sha",
        head: "head-sha",
        lane: "lint",
        dirty: true,
      }),
    ).toThrow(/hook harness failed \(1\)/);
  });

  it("runs local lint, format, and compile even with the lint lane and CI set", () => {
    const { result, calls, slotLockFiles } = runHook({
      ci: true,
      githubActions: false,
      lane: "lint",
    });

    expect(result.status, result.stderr).toBe(0);
    expect(
      hasArgs(calls, "scripts/lint-changed-files.mjs", "origin/main"),
    ).toBe(true);
    expect(hasArgs(calls, "run", "format")).toBe(true);
    expect(hasArgs(calls, "run", "format:check")).toBe(false);
    expect(
      hasArgs(
        calls,
        "x",
        "nx",
        "affected",
        "--target=compile",
        "--base=origin/main",
      ),
    ).toBe(true);
    expect(slotLockFiles).toContain("traycer-slot-commit-checks.0.lock");
  });

  describe("merge modes", () => {
    const UNKNOWN_PARENTS =
      "unknown (not readable before the merge commit exists)";
    const mergeHeader = (parents, base, source) =>
      `merge-checks: parents=${parents} base=${base} (${source}) tree=${TREE_SHA}`;
    const fallbackSource = (reason) =>
      `merge-checks: base source: first parent: ${reason}`;
    const changedLine = (count) =>
      `merge-checks: changed files vs base: ${count}`;
    const mergeLines = (stdout) =>
      stdout.split("\n").filter((line) => line.startsWith("merge-checks:"));
    const isNx = (args) => args[0] === "x" && args[1] === "nx";
    const isNxShow = (args) => isNx(args) && args[2] === "show";
    const isCompile = (args) => isNx(args) && args[2] === "affected";
    const commitTree = (base) =>
      `commit-tree --no-gpg-sign ${TREE_SHA} -p ${base} -m merge-checks`;
    const numstat = (base) =>
      `diff --numstat --no-renames ${base} ${COMPARISON_SHA}`;
    const compared = (base) => [`--base=${base}`, `--head=${COMPARISON_SHA}`];
    const FILES = ["proj-a/src/a.ts", "proj b/c d.ts"];

    it("--merge-commit checks the merged tree against MERGE_HEAD, in order", () => {
      const { result, calls, identity, gitLog, slotLockFiles } = runHook({
        ci: false,
        args: ["--merge-commit"],
        mergeHead: [MERGE_SHA],
        changed: FILES,
        affected: '["proj-a","proj-b"]',
      });

      expect(result.status, result.stderr).toBe(0);
      expect(mergeLines(result.stdout).slice(0, 4)).toEqual([
        mergeHeader(2, MERGE_SHA, "MERGE_HEAD"),
        "merge-checks: base source: MERGE_HEAD",
        changedLine(2),
        "merge-checks: affected projects (2): proj-a proj-b",
      ]);
      expect(slotLockFiles).toContain("traycer-slot-commit-checks.0.lock");
      expect(gitLog).toEqual([commitTree(MERGE_SHA), numstat(MERGE_SHA)]);
      // Fixed, so the same tree and base always give the same commit.
      expect(identity).toEqual([
        "merge-checks",
        "merge-checks@localhost",
        "1970-01-01T00:00:00Z",
        "merge-checks",
        "merge-checks@localhost",
        "1970-01-01T00:00:00Z",
      ]);

      expect(calls[0]).toEqual([
        "x",
        "nx",
        "show",
        "projects",
        "--affected",
        ...compared(MERGE_SHA),
        "--json",
      ]);
      expect(calls[1]).toEqual([
        "scripts/lint-changed-files.mjs",
        MERGE_SHA,
        "--exact-base",
        COMPARISON_SHA,
      ]);
      expect(calls[2]).toEqual(["run", "format"]);
      expect(calls[3]).toEqual([
        "x",
        "nx",
        "affected",
        "--target=compile",
        ...compared(MERGE_SHA),
        "--outputStyle=static-failures-only",
        "--parallel=3",
      ]);
      expect(calls[4]).toEqual([
        "x",
        "nx",
        "show",
        "projects",
        "--affected",
        ...compared(MERGE_SHA),
        "--projects=@traycer/protocol",
        "--json",
      ]);
      expect(calls).toHaveLength(5);
    });

    it("--merge-commit stops after one nx call when nothing is affected", () => {
      const { result, calls } = runHook({
        ci: false,
        args: ["--merge-commit"],
        mergeHead: [MERGE_SHA],
        affected: "[]",
      });

      expect(result.status, result.stderr).toBe(0);
      expect(mergeLines(result.stdout)).toEqual([
        mergeHeader(2, MERGE_SHA, "MERGE_HEAD"),
        "merge-checks: base source: MERGE_HEAD",
        changedLine(0),
        "merge-checks: affected projects: 0 (nothing to check)",
      ]);
      expect(calls).toHaveLength(1);
      expect(isNxShow(calls[0])).toBe(true);
    });

    it("--merge-commit fails when the compile step fails", () => {
      const { result, calls } = runHook({
        ci: false,
        args: ["--merge-commit"],
        mergeHead: [MERGE_SHA],
        affected: '["proj-a"]',
        compileStatus: 1,
        allowFailure: true,
      });

      expect(result.status).not.toBe(0);
      expect(mergeLines(result.stdout)[0]).toBe(
        mergeHeader(2, MERGE_SHA, "MERGE_HEAD"),
      );
      expect(calls.some(isCompile)).toBe(true);
      expect(result.stdout).not.toContain("merge-checks: compile:");
      expect(hasArgs(calls, "--projects=@traycer/protocol")).toBe(false);
    });

    it("--merge-commit without MERGE_HEAD is a silent no-op", () => {
      const { result, calls, slotLockFiles } = runHook({
        ci: false,
        args: ["--merge-commit"],
      });

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("");
      expect(calls).toEqual([]);
      expect(slotLockFiles).toEqual([]);
    });

    it("the plain hook defers to merge-checks while a merge is being finished", () => {
      const { result, calls } = runHook({ ci: false, mergeHead: [MERGE_SHA] });

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe(
        "workspace-checks: merge commit, handled by merge-checks\n",
      );
      expect(calls).toEqual([]);
    });

    it("--merge-commit on an octopus merge uses the first parent as base", () => {
      const { result, gitLog } = runHook({
        ci: false,
        args: ["--merge-commit"],
        mergeHead: [MERGE_SHA, OTHER_MERGE_SHA],
        changed: FILES,
        affected: "[]",
      });

      expect(result.status, result.stderr).toBe(0);
      expect(mergeLines(result.stdout).slice(0, 3)).toEqual([
        mergeHeader(3, HEAD_SHA, "first parent"),
        fallbackSource("more than one merged-in commit"),
        changedLine(2),
      ]);
      expect(gitLog).toEqual([commitTree(HEAD_SHA), numstat(HEAD_SHA)]);
    });

    // nx diffs the base against the comparison commit and nothing else: stdin,
    // `--files` or either working-tree flag would change what it selects.
    it.each([
      [
        "--merge-commit",
        MERGE_SHA,
        { args: ["--merge-commit"], mergeHead: [MERGE_SHA] },
      ],
      ["--auto-merge", HEAD_SHA, { args: ["--auto-merge"] }],
    ])(
      "%s gives every nx call the base and the comparison commit and no other file source",
      (_name, base, run) => {
        const { result, calls } = runHook({
          ci: false,
          changed: FILES,
          affected: '["proj-a"]',
          ...run,
        });

        expect(result.status, result.stderr).toBe(0);
        const nxCalls = calls.filter(isNx);
        expect(nxCalls).toHaveLength(3);
        for (const args of nxCalls) {
          expect(args).toEqual(expect.arrayContaining(compared(base)));
          for (const argument of args) {
            expect(argument).not.toMatch(
              /^--(stdin|uncommitted|untracked|files)(=|$)/,
            );
          }
        }
      },
    );

    it.each([
      [
        "write-tree",
        { writeTreeError: "fatal: git-write-tree: error building trees" },
        "fatal: git-write-tree: error building trees",
      ],
      [
        "commit-tree",
        { commitTreeError: "fatal: unable to write commit object" },
        "fatal: unable to write commit object",
      ],
    ])(
      "refuses the merge when git %s fails, before any nx call",
      (_command, failure, message) => {
        const { result, calls } = runHook({
          ci: false,
          args: ["--merge-commit"],
          mergeHead: [MERGE_SHA],
          changed: FILES,
          affected: '["proj-a"]',
          allowFailure: true,
          ...failure,
        });

        expect(result.status).not.toBe(0);
        expect(`${result.stdout}${result.stderr}`).toContain(
          `merge-checks: cannot make the comparison commit: ${message}`,
        );
        expect(calls).toEqual([]);
      },
    );

    it.each([["--merge-commit"], ["--auto-merge"]])(
      "%s does nothing in CI",
      (mode) => {
        const { result, calls, slotLockFiles } = runHook({
          ci: true,
          args: [mode],
          mergeHead: [MERGE_SHA],
        });

        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toBe("");
        expect(calls).toEqual([]);
        expect(slotLockFiles).toEqual([]);
      },
    );

    it("the plain hook ignores MERGE_HEAD in CI", () => {
      const { result, calls } = runHook({
        ci: true,
        base: "base-sha",
        head: "head-sha",
        mergeHead: [MERGE_SHA],
      });

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).not.toContain("handled by merge-checks");
      expect(calls.some(isCompile)).toBe(true);
      expect(hasArgs(calls, "run", "format:check")).toBe(true);
    });

    it("counts compile tasks that ran and that were replayed, and echoes the output", () => {
      const compileOutput = [
        "✔  nx run proj-a:compile  [existing outputs match the cache, left as is]",
        "✔  nx run proj-b:compile  [local cache]",
        "✔  nx run proj-c:compile",
        "✔  nx run proj-c:lint",
        "✔  nx run proj-d:build  [local cache]",
      ].join("\n");
      const { result } = runHook({
        ci: false,
        args: ["--merge-commit"],
        mergeHead: [MERGE_SHA],
        affected: '["proj-a","proj-b","proj-c"]',
        compileOutput,
      });

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(`${compileOutput}\n`);
      expect(mergeLines(result.stdout).at(-1)).toBe(
        "merge-checks: compile: ran 1, replayed 2",
      );
    });

    // nx prints no task lines in an agent shell without the output style, so
    // a zero count is not evidence that nothing ran.
    it("does not report a compile count when nx printed no task lines", () => {
      const { result } = runHook({
        ci: false,
        args: ["--merge-commit"],
        mergeHead: [MERGE_SHA],
        affected: '["proj-a","proj-b"]',
        compileOutput: "NX   2 tasks: 2 succeeded",
      });

      expect(result.status, result.stderr).toBe(0);
      expect(mergeLines(result.stdout).at(-1)).toBe(
        "merge-checks: compile: ran/replayed not determined (no per-task lines in nx output)",
      );
      expect(result.stdout).not.toContain("merge-checks: compile: ran ");
    });

    it.each([["--merge"], ["merge-commit"]])(
      "rejects the unknown argument %s with exit 2",
      (argument) => {
        const { result, calls } = runHook({
          ci: false,
          args: [argument],
          allowFailure: true,
        });

        expect(result.status).toBe(2);
        expect(calls).toEqual([]);
      },
    );
  });
});
