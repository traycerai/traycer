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
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { devNull, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { GIT_OUTPUT_MAX_BUFFER_BYTES } from "../git-output-limit.cjs";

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
  // The files the commit stages: WORKSPACE_CHECK_STAGED, one a line, or what
  // the fixture has staged when it is a real repository.
  '  if [ "${1-}" = "diff" ] && [ "${2-}" = "--cached" ]; then',
  '    if [ -d "$WORKSPACE_CHECK_ROOT/.git" ]; then command git "$@"; return; fi',
  '    printf "%s" "${WORKSPACE_CHECK_STAGED-}" | tr "\\n" "\\0"',
  "    return",
  "  fi",
  // `git diff --exit-code`, the CI lint lane's check that --fix changed nothing.
  '  if [ "${1-}" = "diff" ]; then',
  '    printf "%s\\0" "$#" >> "$WORKSPACE_CHECK_CALLS"',
  '    for argument do printf "%s\\0" "$argument" >> "$WORKSPACE_CHECK_CALLS"; done',
  '    return "${WORKSPACE_CHECK_DIRTY:-0}"',
  "  fi",
  "  return 1",
  "}",
  'source "$1" "${2-}"',
].join("\n");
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

function fixtureGit(cwd, ...args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: GIT_OUTPUT_MAX_BUFFER_BYTES,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: devNull,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Hook Test",
      GIT_AUTHOR_EMAIL: "hook@example.invalid",
      GIT_COMMITTER_NAME: "Hook Test",
      GIT_COMMITTER_EMAIL: "hook@example.invalid",
    },
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

// `githubActions` unset follows `ci`: a real runner sets both, and an agent's
// laptop shell may set CI alone. `byHand` unset is a commit's own hook run, for
// which pre-commit sets PRE_COMMIT. `a.ts` is the one file on disk before `prepare`.
function runHook({
  ci,
  githubActions,
  base,
  head,
  affected,
  lane,
  dirty,
  byHand,
  format,
  staged,
  prepare,
}) {
  const fixture = mkdtempSync(join(tmpdir(), "oss-workspace-checks-root-"));
  const slotDir = mkdtempSync(join(tmpdir(), "oss-workspace-checks-slot-"));
  const callsFile = join(fixture, "calls.bin");
  const bunx = createStub("bunx", FAIL_CLOSED_STUB);
  const nx = createStub("nx", FAIL_CLOSED_STUB);

  const env = {
    ...process.env,
    PATH: `${bunx.directory}${delimiter}${nx.directory}${delimiter}${process.env.PATH}`,
    WORKSPACE_CHECK_CALLS: callsFile,
    WORKSPACE_CHECK_ROOT: fixture,
    TRAYCER_MACHINE_SLOT_DIR: slotDir,
  };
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
  if (byHand) delete env.PRE_COMMIT;
  else {
    env.PRE_COMMIT = "1";
    env.GIT_INDEX_FILE = ".git/index";
  }
  env.WORKSPACE_CHECK_STAGED = (staged ?? [])
    .map((name) => `${name}\n`)
    .join("");

  try {
    writeFileSync(join(fixture, "a.ts"), "after\n");
    prepare?.(fixture);
    const result = spawnSync(
      "/bin/bash",
      ["-c", BASH_PRELUDE, "hook", SCRIPT, format ? "--format" : ""],
      {
        cwd: fixture,
        encoding: "utf8",
        env,
      },
    );
    if (result.status !== 0) {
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
    const slotLockFiles = existsSync(slotDir) ? readdirSync(slotDir) : [];
    return { result, calls, slotLockFiles };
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
    const { result, calls, slotLockFiles } = runHook({
      ci: false,
      byHand: true,
      staged: ["a.ts"],
    });

    expect(result.status, result.stderr).toBe(0);

    // `bun scripts/lint-changed-files.mjs origin/main`
    expect(
      hasArgs(calls, "scripts/lint-changed-files.mjs", "origin/main"),
    ).toBe(true);
    // `bun run format`: a run by hand checks everything, whatever is staged.
    expect(hasArgs(calls, "run", "format")).toBe(true);
    expect(anyArgvContains(calls, "oxfmt")).toBe(false);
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

  it("leaves staged formatting to the earlier hook", () => {
    const { calls } = runHook({ ci: false, staged: ["a.ts"] });
    expect(anyArgvContains(calls, "oxfmt")).toBe(false);
    expect(hasArgs(calls, "run", "format")).toBe(false);
    expect(hasArgs(calls, "scripts/lint-changed-files.mjs")).toBe(true);
    expect(hasArgs(calls, "nx", "affected", "--target=compile")).toBe(true);
  });

  it("formats only the staged files, odd names and all", () => {
    const { calls } = runHook({
      ci: false,
      format: true,
      prepare: (fixture) => {
        fixtureGit(fixture, "init", "-q");
        writeFileSync(join(fixture, "gone.ts"), "before\n");
        fixtureGit(fixture, "add", "-A");
        fixtureGit(fixture, "commit", "-q", "-m", "base");
        fixtureGit(fixture, "rm", "-q", "gone.ts");
        for (const name of ["-flag.ts", "[id].ts", "two words.ts"]) {
          writeFileSync(join(fixture, name), "after\n");
        }
        symlinkSync("-flag.ts", join(fixture, "link.ts"));
        fixtureGit(fixture, "add", "-A");
        const head = fixtureGit(fixture, "rev-parse", "HEAD");
        mkdirSync(join(fixture, "submodule"));
        fixtureGit(
          fixture,
          "update-index",
          "--add",
          "--cacheinfo",
          `160000,${head},submodule`,
        );
        writeFileSync(join(fixture, "not-staged.ts"), "after\n");
      },
    });

    expect(calls.filter((args) => args.includes("oxfmt"))).toEqual([
      [
        "x",
        "--no-install",
        "oxfmt",
        "--ignore-path=.gitignore",
        "--ignore-path=.prettierignore",
        "--no-error-on-unmatched-pattern",
        "./-flag.ts",
        "./[id].ts",
        "./two words.ts",
      ],
    ]);
    expect(hasArgs(calls, "run", "format")).toBe(false);
  });

  it("formats nothing for a commit that only deletes", () => {
    const { calls } = runHook({ ci: false, format: true, staged: ["gone.ts"] });

    expect(anyArgvContains(calls, "oxfmt")).toBe(false);
    expect(hasArgs(calls, "run", "format")).toBe(false);
  });

  it.each([
    ["the formatter's rules change or go", ["a.ts", ".prettierignore"]],
    [
      "more files are staged than one command line should carry",
      Array.from({ length: 501 }, () => "a.ts"),
    ],
  ])("formats the whole repository when %s", (_reason, staged) => {
    const { calls } = runHook({ ci: false, format: true, staged });

    expect(hasArgs(calls, "run", "format")).toBe(true);
    expect(anyArgvContains(calls, "oxfmt")).toBe(false);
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
      byHand: true,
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
});

describe("format-staged", () => {
  const config = parse(
    readFileSync(join(REPO_ROOT, ".pre-commit-config.yaml"), "utf8"),
  );
  const hook = config.repos
    .flatMap((repo) => repo.hooks)
    .find((h) => h.id === "format-staged");

  it("selects every tracked file that oxfmt checks", () => {
    // Check the set difference. Only paths the hook skips need to be
    // presented to oxfmt, including any new global exclusions.
    const exclude = new RegExp(config.exclude ?? "(?!)");
    const tracked = fixtureGit(REPO_ROOT, "ls-files", "-z")
      .split("\0")
      .filter(Boolean);
    const skipped = tracked.filter((path) => exclude.test(path));
    expect(hook.files).toBeUndefined();
    expect(hook.exclude).toBeUndefined();
    expect(hook.types).toBeUndefined();
    expect(hook.types_or).toBeUndefined();
    expect(hook.exclude_types).toBeUndefined();
    if (skipped.length === 0) return;
    const result = spawnSync(
      "bun",
      [
        "x",
        "--no-install",
        "oxfmt",
        "--check",
        "--no-error-on-unmatched-pattern",
        ...skipped.map((path) => "./" + path),
      ],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
      },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout + result.stderr, skipped.join("\n")).toMatch(
      /on 0 files/,
    );
  });

  it.each(["commit", "manual --all-files"])(
    "rewrites unformatted TOML for pre-commit to reject (%s)",
    (mode) => {
      const root = mkdtempSync(join(tmpdir(), "staged-format-"));
      try {
        fixtureGit(root, "init", "-q");
        symlinkSync(
          join(REPO_ROOT, "node_modules"),
          join(root, "node_modules"),
          "dir",
        );
        writeFileSync(join(root, ".gitignore"), "");
        writeFileSync(join(root, ".prettierignore"), "");
        writeFileSync(
          join(root, "package.json"),
          JSON.stringify({ scripts: { format: "oxfmt ." } }, null, 2) + "\n",
        );
        const name = ".gitleaks.toml";
        writeFileSync(join(root, name), 'title="test"\n');
        fixtureGit(root, "add", name);
        const env = { ...process.env, CI: "", PRE_COMMIT: "1" };
        if (mode === "commit") {
          env.GIT_INDEX_FILE = ".git/index";
        } else {
          fixtureGit(root, "commit", "-qm", "unformatted file");
          delete env.GIT_INDEX_FILE;
        }
        const result = spawnSync(join(REPO_ROOT, hook.entry), hook.args, {
          cwd: root,
          encoding: "utf8",
          env,
        });
        expect(result.status, result.stderr).toBe(0);
        expect(fixtureGit(root, "diff", "--name-only")).toBe(name);
        expect(readFileSync(join(root, name), "utf8")).toBe('title = "test"\n');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("only runs the formatter, outside the machine slot", () => {
    const { calls, slotLockFiles } = runHook({
      ci: false,
      format: true,
      staged: ["a.ts"],
    });
    expect(calls).toHaveLength(1);
    expect(hasArgs(calls, "oxfmt", "./a.ts")).toBe(true);
    expect(slotLockFiles).toEqual([]);
  });

  it("checks the whole tree without rewriting on CI", () => {
    const { calls, slotLockFiles } = runHook({ ci: true, format: true });
    expect(calls).toEqual([["run", "format:check"]]);
    expect(slotLockFiles).toEqual([]);
  });
});
