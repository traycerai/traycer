// Runs the real `pre-commit` binary and real git in throwaway repositories to
// prove which git operations launch the merge checks, and with which base.
// Each fixture installs its own hooks into its own .git/hooks; `bun` is a PATH
// stub that logs every call, so nothing heavy runs.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REAL_CONFIG = join(REPO_ROOT, ".pre-commit-config.yaml");
const NX_BIN = join(
  dirname(createRequire(import.meta.url).resolve("nx/package.json")),
  "dist",
  "bin",
  "nx.js",
);
const COMMAND_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 180_000;
const hasPreCommit =
  spawnSync("pre-commit", ["--version"], { encoding: "utf8" }).status === 0;

const temporaryDirectories = [];

afterAll(() => {
  for (const directory of temporaryDirectories) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function readRealConfig() {
  return parseYaml(readFileSync(REAL_CONFIG, "utf8"));
}

function realMergeHooks() {
  const hooks = readRealConfig()
    .repos.filter((repo) => repo.repo === "local")
    .flatMap((repo) => repo.hooks);
  const byId = (id) => hooks.find((hook) => hook.id === id);
  return { commit: byId("merge-checks"), auto: byId("merge-checks-auto") };
}

function mergeHookSet() {
  const { commit, auto } = realMergeHooks();
  return [
    requireHook(commit, "merge-checks"),
    requireHook(auto, "merge-checks-auto"),
  ];
}

// The ordinary hook, verbatim, including its `files:` filter.
function workspaceHookSet() {
  const hook = readRealConfig()
    .repos.filter((repo) => repo.repo === "local")
    .flatMap((repo) => repo.hooks)
    .find((candidate) => candidate.id === "workspace-checks");
  return [...mergeHookSet(), requireHook(hook, "workspace-checks")];
}

function requireHook(hook, id) {
  if (hook === undefined) {
    throw new Error(`.pre-commit-config.yaml defines no hook ${id}`);
  }
  return hook;
}

// `bun` logs every call. `nx show` answers with STUB_AFFECTED, or, when
// STUB_NX_BIN is set, from the real nx, except the protocol query, which
// answers `[]`. With STUB_NX_COMPILE also set, the compile call runs in the
// real nx; lint, format and the rest are only logged.
const BUN_STUB = [
  "#!/bin/sh",
  'printf "%s\\n" "$*" >> "$STUB_CALLS"',
  'if [ "${1-}" = "x" ] && [ "${2-}" = "nx" ] && [ "${3-}" = "show" ]; then',
  '  case "$*" in',
  '    *--projects=*) printf "[]" ;;',
  "    *)",
  '      if [ -n "${STUB_NX_BIN:-}" ]; then',
  "        shift 2",
  '        NX_DAEMON=false NX_NO_CLOUD=true "$STUB_NODE" "$STUB_NX_BIN" "$@"',
  "      else",
  '        printf "%s" "${STUB_AFFECTED:-[]}"',
  "      fi",
  "      ;;",
  "  esac",
  "fi",
  'if [ -n "${STUB_NX_COMPILE:-}" ] && [ "${1-}" = "x" ] && [ "${2-}" = "nx" ] && [ "${3-}" = "affected" ]; then',
  '  case "$*" in',
  "    *--target=compile*)",
  "      shift 2",
  '      NX_NO_CLOUD=true "$STUB_NODE" "$STUB_NX_BIN" "$@"',
  "      exit $?",
  "      ;;",
  "  esac",
  "fi",
  "exit 0",
].join("\n");

// The workspace of the real-nx fixtures: three projects nx finds through the
// root package.json, and the nx of this checkout linked in as the repository's
// own.
// With `compile`, every project has a cacheable compile target that echoes its
// name and depends only on its own package.json, so a task replays whenever the
// project's manifest is unchanged.
// With `externals`, the workspace also has a `scripts` project (the directory
// of the hook scripts), and `a` depends on an installed package that a lockfile
// nx reads pins, with dependency updates selecting only their dependents.
function seedNxWorkspace(repo, compile, externals) {
  const put = (path, content) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  };
  put("package.json", rootPackageJson(externals, undefined));
  const nxJson = {};
  if (compile) {
    nxJson.targetDefaults = {
      compile: { cache: true, inputs: ["{projectRoot}/package.json"] },
    };
  }
  if (externals) {
    nxJson.pluginsConfig = {
      "@nx/js": { projectsAffectedByDependencyUpdates: "auto" },
    };
  }
  put("nx.json", JSON.stringify(nxJson));
  put(".gitignore", "node_modules\n.nx\n");
  for (const project of ["a", "b", "c"]) {
    put(
      `${project}/package.json`,
      JSON.stringify({
        name: project,
        version: "1.0.0",
        ...(compile
          ? { scripts: { compile: `echo compiled-${project}` } }
          : {}),
      }),
    );
    put(`${project}/${project}.txt`, "base\n");
  }
  put("b/old.txt", "old\n");
  mkdirSync(join(repo, "node_modules"));
  symlinkSync(
    dirname(dirname(dirname(NX_BIN))),
    join(repo, "node_modules", "nx"),
  );
  if (externals) {
    put("scripts/package.json", '{"name":"scripts","version":"1.0.0"}');
    put("a/package.json", dependentPackageJson("1.0.0"));
    put("package-lock.json", packageLock("1.0.0", "AAAA"));
    put(
      "node_modules/leftish/package.json",
      '{"name":"leftish","version":"1.0.0"}',
    );
  }
}

const rootPackageJson = (externals, scripts) =>
  JSON.stringify({
    name: "w",
    private: true,
    workspaces: externals ? ["a", "b", "c", "scripts"] : ["a", "b", "c"],
    scripts,
  });

const dependentPackageJson = (version) =>
  JSON.stringify({
    name: "a",
    version: "1.0.0",
    dependencies: { leftish: version },
  });

const packageLock = (version, integrity) =>
  JSON.stringify({
    name: "w",
    lockfileVersion: 3,
    requires: true,
    packages: {
      "": { name: "w", workspaces: ["a", "b", "c", "scripts"] },
      a: { version: "1.0.0", dependencies: { leftish: version } },
      b: { version: "1.0.0" },
      c: { version: "1.0.0" },
      scripts: { version: "1.0.0" },
      "node_modules/a": { resolved: "a", link: true },
      "node_modules/b": { resolved: "b", link: true },
      "node_modules/c": { resolved: "c", link: true },
      "node_modules/scripts": { resolved: "scripts", link: true },
      "node_modules/leftish": {
        version,
        resolved: `https://registry.invalid/leftish-${version}.tgz`,
        integrity: `sha512-${integrity}`,
      },
    },
  });

// `setup` makes the case's own history before any hook is installed, so a case's
// commit under test is the first one the hooks see. `nx` "graph" seeds an nx
// workspace and has `nx show projects` answer from the real nx; "compile" also
// runs the compile call in the real nx, with a cache of its own; "externals" is
// "graph" over the workspace with an external dependency. `agent` sets
// the variables that make nx treat its shell as an agent's.
function buildFixture(hooks, setup, nx, agent) {
  const root = mkdtempSync(join(tmpdir(), "merge-checks-"));
  temporaryDirectories.push(root);
  const repo = join(root, "repo");
  const stubs = join(root, "stubs");
  const globalConfig = join(root, "gitconfig");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  mkdirSync(stubs);
  writeFileSync(
    globalConfig,
    "[user]\n\tname = Hook Test\n\temail = hooks@example.invalid\n" +
      "[init]\n\tdefaultBranch = main\n",
  );
  writeFileSync(join(stubs, "bun"), BUN_STUB);
  chmodSync(join(stubs, "bun"), 0o755);

  const env = {
    ...process.env,
    PATH: `${stubs}${delimiter}${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_EDITOR: ":",
    GIT_TERMINAL_PROMPT: "0",
    PRE_COMMIT_HOME: join(root, "pre-commit-home"),
    TRAYCER_MACHINE_SLOT_DIR: join(root, "slots"),
    TRAYCER_MACHINE_SLOTS: "1",
    STUB_CALLS: join(root, "calls.log"),
    STUB_NODE: process.execPath,
  };
  if (nx !== "none") env.STUB_NX_BIN = NX_BIN;
  if (nx === "compile") {
    env.STUB_NX_COMPILE = "1";
    env.NX_CACHE_DIRECTORY = join(root, "nx-cache");
    env.NX_DAEMON = "false";
  }
  delete env.CLAUDECODE;
  delete env.AI_AGENT;
  if (agent) {
    env.CLAUDECODE = "1";
    env.AI_AGENT = "claude-code_test";
  }
  delete env.CI;
  delete env.GITHUB_ACTIONS;
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;

  const run = (command, args, allowFailure, extraEnv) => {
    const result = spawnSync(command, args, {
      cwd: repo,
      env: { ...env, ...extraEnv },
      encoding: "utf8",
      timeout: COMMAND_TIMEOUT_MS,
    });
    if (result.error) {
      throw new Error(`${command} ${args.join(" ")}: ${result.error.message}`);
    }
    if (result.status !== 0 && !allowFailure) {
      throw new Error(
        `${command} ${args.join(" ")} exited ${String(result.status)}\n${result.stdout}${result.stderr}`,
      );
    }
    return {
      status: result.status,
      output: `${result.stdout}${result.stderr}`,
    };
  };
  const git = (...args) => run("git", args, false, {}).output.trim();
  const gitAllowFailure = (...args) => run("git", args, true, {});
  const gitWithEnv = (extraEnv, ...args) =>
    run("git", args, false, extraEnv).output.trim();
  const write = (path, content) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  };
  const commitFile = (path, content) => {
    write(path, content);
    git("add", path);
    git("commit", "-q", "-m", `edit ${path}`);
  };
  const lines = (file) =>
    existsSync(file)
      ? readFileSync(file, "utf8").split("\n").filter(Boolean)
      : [];
  // The argv of every `bun x nx` call, in order.
  const nxCalls = () =>
    lines(env.STUB_CALLS)
      .map((call) => call.split(" "))
      .filter((argv) => argv[0] === "x" && argv[1] === "nx");
  const isProjectsQuery = (argv) =>
    argv[2] === "show" && !argv.some((arg) => arg.startsWith("--projects="));

  const config = { repos: [{ repo: "local", hooks }] };
  writeFileSync(join(repo, ".pre-commit-config.yaml"), stringifyYaml(config));
  for (const script of ["pre_commit_workspace_checks.sh", "machine-slot.sh"]) {
    copyFileSync(
      join(REPO_ROOT, "scripts", script),
      join(repo, "scripts", script),
    );
    chmodSync(join(repo, "scripts", script), 0o755);
  }

  if (nx !== "none") {
    seedNxWorkspace(repo, nx === "compile", nx === "externals");
  }

  git("init", "-q");
  git("add", ".");
  git("commit", "-q", "-m", "initial");
  commitFile("base.txt", "base\n");
  // What the real nx selects for the change now staged on an ordinary commit.
  const plainAffected = () => {
    const result = run(
      process.execPath,
      [NX_BIN, "show", "projects", "--affected", "--base=HEAD", "--json"],
      false,
      { NX_DAEMON: "false", NX_NO_CLOUD: "true" },
    );
    return JSON.parse(result.output.slice(result.output.indexOf("["))).sort();
  };
  setup({ git, commitFile, write, plainAffected, root });
  run(
    "pre-commit",
    ["install", "--hook-type", "pre-commit", "--hook-type", "pre-merge-commit"],
    false,
    {},
  );

  return {
    git,
    gitAllowFailure,
    gitWithEnv,
    write,
    commitFile,
    gitPath: (name) => resolve(repo, git("rev-parse", "--git-path", name)),
    branchFrom: (name) => git("switch", "-q", "-c", name),
    // The header line of every merge-checks run printed in `output`.
    headers: (output) =>
      output
        .split("\n")
        .filter((line) => line.startsWith("merge-checks: parents=")),
    // The argv of the affected-projects query of every run.
    queries: () => nxCalls().filter(isProjectsQuery),
    // Every nx call of every run.
    nxCalls,
    // The `merge-checks:` lines printed in `output`, in order.
    evidence: (output) =>
      output.split("\n").filter((line) => line.startsWith("merge-checks:")),
    calls: () => lines(env.STUB_CALLS),
    readFile: (path) => readFileSync(join(repo, path), "utf8"),
    exists: (path) => existsSync(join(repo, path)),
  };
}

const createFixture = (hooks, setup) =>
  buildFixture(hooks, setup, "none", false);
const createNxFixture = (hooks, setup) =>
  buildFixture(hooks, setup, "graph", false);
const createExternalsFixture = (hooks, setup) =>
  buildFixture(hooks, setup, "externals", false);
const createCompileFixture = (hooks, setup, agent) =>
  buildFixture(hooks, setup, "compile", agent);

const noSetup = () => {};

function parseHeader(line) {
  const match =
    /^merge-checks: parents=(\d+|unknown \(not readable before the merge commit exists\)) base=([0-9a-f]{40}) \((MERGE_HEAD|merged-in tip|first parent)\) tree=([0-9a-f]{40})$/.exec(
      line,
    );
  if (match === null) {
    throw new Error(`not a merge-checks header: ${line}`);
  }
  return { parents: match[1], base: match[2], label: match[3], tree: match[4] };
}

describe("merge-checks hooks in .pre-commit-config.yaml", () => {
  it("install the pre-merge-commit hook and declare both merge hooks", () => {
    const config = readRealConfig();
    const { commit, auto } = realMergeHooks();

    expect(config.default_install_hook_types).toContain("pre-merge-commit");
    expect(requireHook(commit, "merge-checks")).toMatchObject({
      entry: "scripts/pre_commit_workspace_checks.sh --merge-commit",
      language: "script",
      always_run: true,
      pass_filenames: false,
      verbose: true,
      stages: ["pre-commit"],
    });
    expect(requireHook(auto, "merge-checks-auto")).toMatchObject({
      entry: "scripts/pre_commit_workspace_checks.sh --auto-merge",
      language: "script",
      always_run: true,
      pass_filenames: false,
      verbose: true,
      stages: ["pre-merge-commit"],
    });
  });
});

const NOT_READABLE = "unknown (not readable before the merge commit exists)";

const fallbackLine = (reason) =>
  `merge-checks: base source: first parent: ${reason}`;

// The projects named by the `affected projects` line of a run.
function selectedProjects(output) {
  const line = output
    .split("\n")
    .find((candidate) =>
      candidate.startsWith("merge-checks: affected projects"),
    );
  if (line === undefined)
    throw new Error(`no affected-projects line: ${output}`);
  if (line === "merge-checks: affected projects: 0 (nothing to check)") {
    return [];
  }
  return line
    .replace(/^merge-checks: affected projects \(\d+\): /, "")
    .split(" ");
}

// The first `merge-checks:` line of a run that starts with `prefix`.
function selectedLine(output, prefix) {
  const line = output
    .split("\n")
    .find((candidate) => candidate.startsWith(prefix));
  if (line === undefined) throw new Error(`no ${prefix} line: ${output}`);
  return line;
}

// Every nx call of the run that printed `output` compares the printed base with
// one commit that holds the printed tree and has that base as its only parent.
// Returns that commit.
function expectComparison(f, output) {
  const { base, tree } = parseHeader(f.headers(output)[0]);
  const calls = f.nxCalls();
  expect(calls.length).toBeGreaterThan(0);
  const heads = new Set();
  for (const argv of calls) {
    expect(argv).toContain(`--base=${base}`);
    const head = argv.find((argument) => argument.startsWith("--head="));
    expect(head).toMatch(/^--head=[0-9a-f]{40}$/);
    heads.add(head.slice("--head=".length));
    for (const argument of argv) {
      expect(argument).not.toMatch(
        /^--(stdin|uncommitted|untracked|files)(=|$)/,
      );
    }
  }
  expect(heads.size).toBe(1);
  const [commit] = heads;
  expect(f.git("rev-list", "--parents", "-n", "1", commit).split(" ")).toEqual([
    commit,
    base,
  ]);
  expect(f.git("rev-parse", `${commit}^{tree}`)).toBe(tree);
  return commit;
}

// The two sides touch different projects, so the base decides the selection: the
// merged-in tip selects the receiving side's `a`, the first parent selects the
// arriving side's `b`.
function divergeProjects({ git, commitFile }) {
  git("switch", "-q", "-c", "side");
  commitFile("b/b.txt", "side\n");
  const sideTip = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  commitFile("a/a.txt", "main\n");
  return sideTip;
}

// side: one commit; main: one commit. Returns side's tip.
function diverge({ git, commitFile }) {
  git("switch", "-q", "-c", "side");
  commitFile("side.txt", "side\n");
  const sideTip = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  commitFile("main.txt", "main\n");
  return sideTip;
}

describe.skipIf(!hasPreCommit)(
  "merge checks under real git and pre-commit",
  () => {
    it(
      "uses the first parent when a misleading reflog action names a commit with the staged tree",
      () => {
        let firstParent;
        let sideTip;
        const f = createNxFixture(mergeHookSet(), (context) => {
          sideTip = divergeProjects(context);
          const { git, commitFile } = context;
          firstParent = git("rev-parse", "HEAD");
          git("switch", "-q", "-c", "other");
          commitFile("b/b.txt", "side\n");
          git("switch", "-q", "main");
        });
        const merge = f.gitWithEnv(
          { GIT_REFLOG_ACTION: "merge other" },
          "merge",
          "side",
          "-m",
          "m",
        );

        expect(f.git("rev-parse", "HEAD^2")).toBe(sideTip);
        expect(f.git("rev-parse", "HEAD^{tree}")).toBe(
          f.git("rev-parse", "other^{tree}"),
        );
        expect(parseHeader(f.headers(merge)[0])).toMatchObject({
          parents: NOT_READABLE,
          base: firstParent,
          label: "first parent",
        });
        expect(f.evidence(merge)[1]).toBe(
          fallbackLine("Git has not recorded the incoming parents"),
        );
        expect(selectedProjects(merge)).toEqual(["b"]);
        expectComparison(f, merge);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "merge --no-commit then commit runs the checks once, against MERGE_HEAD",
      () => {
        let sideTip = "";
        const f = createFixture(mergeHookSet(), (context) => {
          sideTip = diverge(context);
        });

        f.git("merge", "--no-commit", "side");
        expect(f.queries()).toEqual([]);
        const commit = f.git("commit", "-m", "m");

        expect(f.queries()).toHaveLength(1);
        const headers = f.headers(commit);
        expect(headers).toHaveLength(1);
        const header = parseHeader(headers[0]);
        expect(header).toMatchObject({
          parents: "2",
          base: sideTip,
          label: "MERGE_HEAD",
        });
        expect(header.tree).toBe(f.git("rev-parse", "HEAD^{tree}"));
        expect(f.evidence(commit).slice(1, 3)).toEqual([
          "merge-checks: base source: MERGE_HEAD",
          "merge-checks: changed files vs base: 1",
        ]);
        expectComparison(f, commit);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "a fast-forward merge runs nothing",
      () => {
        const f = createFixture(mergeHookSet(), noSetup);
        f.branchFrom("side");
        f.commitFile("side.txt", "side\n");
        f.git("switch", "-q", "main");

        const merge = f.git("merge", "--ff-only", "side");

        expect(f.headers(merge)).toEqual([]);
        expect(f.calls()).toEqual([]);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "a conflicting merge, resolved and committed, runs the checks once against MERGE_HEAD",
      () => {
        let sideTip = "";
        const f = createFixture(mergeHookSet(), ({ git, commitFile }) => {
          git("switch", "-q", "-c", "side");
          commitFile("base.txt", "side\n");
          sideTip = git("rev-parse", "HEAD");
          git("switch", "-q", "main");
          commitFile("base.txt", "main\n");
        });

        const merge = f.gitAllowFailure("merge", "side");
        expect(merge.status).not.toBe(0);
        expect(f.queries()).toEqual([]);
        f.write("base.txt", "resolved\n");
        f.git("add", "base.txt");
        const commit = f.git("commit", "-m", "m");

        expect(f.queries()).toHaveLength(1);
        const headers = f.headers(commit);
        expect(headers).toHaveLength(1);
        expect(parseHeader(headers[0])).toMatchObject({
          parents: "2",
          base: sideTip,
          label: "MERGE_HEAD",
        });
        expect(f.evidence(commit).slice(1, 3)).toEqual([
          "merge-checks: base source: MERGE_HEAD",
          "merge-checks: changed files vs base: 1",
        ]);
        expectComparison(f, commit);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "an octopus merge finished with commit counts three parents and uses the first parent",
      () => {
        let firstParent = "";
        const f = createFixture(mergeHookSet(), ({ git, commitFile }) => {
          git("switch", "-q", "-c", "one");
          commitFile("one.txt", "one\n");
          git("switch", "-q", "main");
          git("switch", "-q", "-c", "two");
          commitFile("two.txt", "two\n");
          git("switch", "-q", "main");
          commitFile("main.txt", "main\n");
          firstParent = git("rev-parse", "HEAD");
        });

        f.git("merge", "--no-commit", "one", "two");
        const commit = f.git("commit", "-m", "m");

        expect(f.queries()).toHaveLength(1);
        const headers = f.headers(commit);
        expect(headers).toHaveLength(1);
        expect(parseHeader(headers[0])).toMatchObject({
          parents: "3",
          base: firstParent,
          label: "first parent",
        });
        expect(f.evidence(commit).slice(1, 3)).toEqual([
          fallbackLine("more than one merged-in commit"),
          "merge-checks: changed files vs base: 2",
        ]);
        expectComparison(f, commit);
      },
      TEST_TIMEOUT_MS,
    );

    // The base is the commit being merged in, so the selection is what the
    // receiving branch's own side changes, not the union of both sides.
    describe("with the real nx answering the affected query", () => {
      const nxSides = ({ git, commitFile }) => {
        git("switch", "-q", "-c", "side");
        commitFile("b/b.txt", "side\n");
        git("switch", "-q", "main");
        commitFile("a/a.txt", "main\n");
      };
      it(
        "selects only the projects the branch side changed, not the side being merged in",
        () => {
          const f = createNxFixture(mergeHookSet(), nxSides);

          f.git("merge", "--no-commit", "side");
          const commit = f.git("commit", "-m", "m");

          expect(selectedProjects(commit)).toEqual(["a"]);
          expect(f.evidence(commit)).toContain(
            "merge-checks: changed files vs base: 1",
          );
          expect(f.nxCalls().length).toBeGreaterThanOrEqual(2);
          expectComparison(f, commit);
        },
        TEST_TIMEOUT_MS,
      );

      it(
        "leaves an untracked file and an unstaged edit out of the comparison and the selection",
        () => {
          const f = createNxFixture(mergeHookSet(), nxSides);

          f.git("merge", "--no-commit", "side");
          f.write("c/z.txt", "untracked\n");
          f.write("c/c.txt", "unstaged edit\n");
          const commit = f.git("commit", "-m", "m");

          expect(selectedProjects(commit)).toEqual(["a"]);
          expect(f.evidence(commit)).toContain(
            "merge-checks: changed files vs base: 1",
          );
          const compared = expectComparison(f, commit);
          expect(
            f.git("ls-tree", "-r", "--name-only", compared, "c"),
          ).not.toContain("c/z.txt");
          expect(f.git("show", `${compared}:c/c.txt`)).toBe("base");
          expect(f.exists("c/z.txt")).toBe(true);
          expect(f.readFile("c/c.txt")).toBe("unstaged edit\n");
        },
        TEST_TIMEOUT_MS,
      );

      it(
        "compares a file the branch side deleted and selects its project",
        () => {
          let sideTip = "";
          const f = createNxFixture(mergeHookSet(), ({ git, commitFile }) => {
            git("switch", "-q", "-c", "side");
            commitFile("a/a.txt", "side\n");
            sideTip = git("rev-parse", "HEAD");
            git("switch", "-q", "main");
            git("rm", "-q", "b/old.txt");
            git("commit", "-q", "-m", "delete b/old.txt");
          });

          f.git("merge", "--no-commit", "side");
          const commit = f.git("commit", "-m", "m");

          expect(f.evidence(commit)).toContain(
            "merge-checks: changed files vs base: 1",
          );
          expect(selectedProjects(commit)).toEqual(["b"]);
          const comparison = expectComparison(f, commit);
          expect(f.calls()).toContain(
            `scripts/lint-changed-files.mjs ${sideTip} --exact-base ${comparison}`,
          );
        },
        TEST_TIMEOUT_MS,
      );

      it(
        "selects every project when the branch side changes nx.json",
        () => {
          const f = createNxFixture(mergeHookSet(), ({ git, commitFile }) => {
            git("switch", "-q", "-c", "side");
            commitFile("a/a.txt", "side\n");
            git("switch", "-q", "main");
            commitFile("nx.json", '{"useDaemonProcess":false}');
          });

          f.git("merge", "--no-commit", "side");
          const commit = f.git("commit", "-m", "m");

          expect(selectedProjects(commit)).toEqual(["a", "b", "c"]);
          expectComparison(f, commit);
        },
        TEST_TIMEOUT_MS,
      );
    });

    // The arriving side changes only `c`, so the merged result differs from the
    // merged-in tip by exactly the change the receiving side committed.
    describe("selects what nx selects for the same change on an ordinary commit", () => {
      const mergeChange = (change) => {
        let expected = [];
        const f = createExternalsFixture(mergeHookSet(), (context) => {
          const { git, commitFile, write, plainAffected } = context;
          git("switch", "-q", "-c", "side");
          commitFile("c/c.txt", "side\n");
          git("switch", "-q", "main");
          for (const [path, content] of change) write(path, content);
          git("add", ...change.map(([path]) => path));
          expected = plainAffected();
          git("commit", "-q", "-m", "the change");
        });
        f.git("merge", "--no-commit", "side");
        const commit = f.git("commit", "-m", "m");
        return { f, commit, expected };
      };

      it.each([
        [
          "a scripts-only root package.json edit",
          [["package.json", rootPackageJson(true, { hello: "echo hello" })]],
        ],
        ["an nx.json edit", [["nx.json", '{"useDaemonProcess":false}']]],
        ["an ordinary source file", [["b/b.txt", "main\n"]]],
        [
          "a dependency bump",
          [
            ["a/package.json", dependentPackageJson("2.0.0")],
            ["package-lock.json", packageLock("2.0.0", "CCCC")],
          ],
        ],
        [
          "a lockfile-only change",
          [["package-lock.json", packageLock("1.0.0", "BBBB")]],
        ],
      ])(
        "for %s",
        (_name, change) => {
          const { f, commit, expected } = mergeChange(change);

          expect(selectedProjects(commit).sort()).toEqual(expected);
          expectComparison(f, commit);
        },
        TEST_TIMEOUT_MS,
      );

      it(
        "and a scripts-only root package.json edit selects no project, not even `scripts`",
        () => {
          const { commit, expected } = mergeChange([
            ["package.json", rootPackageJson(true, { hello: "echo hello" })],
          ]);

          expect(expected).toEqual([]);
          expect(selectedProjects(commit)).toEqual([]);
        },
        TEST_TIMEOUT_MS,
      );
    });

    describe("the comparison commit", () => {
      const FIXED = "merge-checks <merge-checks@localhost> 0 +0000";
      const commitObject = (f, sha) => f.git("cat-file", "commit", sha);
      const expectFixedUnsigned = (f, sha) => {
        const object = commitObject(f, sha);
        expect(object).toContain(`\nauthor ${FIXED}\n`);
        expect(object).toContain(`\ncommitter ${FIXED}\n`);
        expect(object).not.toContain("gpgsig");
      };

      it(
        "is made unsigned when commits are configured to be signed and no key works",
        () => {
          const f = createNxFixture(mergeHookSet(), divergeProjects);
          f.git("config", "commit.gpgsign", "true");
          f.git("config", "gpg.program", "false");

          f.git("merge", "--no-commit", "side");
          const commit = f.git("commit", "--no-gpg-sign", "-m", "m");

          expectFixedUnsigned(f, expectComparison(f, commit));
        },
        TEST_TIMEOUT_MS,
      );

      it(
        "is made with its own identity when git has none configured",
        () => {
          const f = createNxFixture(mergeHookSet(), divergeProjects);
          const identity = {
            GIT_AUTHOR_NAME: "Merger",
            GIT_AUTHOR_EMAIL: "merger@example.invalid",
            GIT_COMMITTER_NAME: "Merger",
            GIT_COMMITTER_EMAIL: "merger@example.invalid",
          };
          f.git("config", "--global", "--remove-section", "user");
          f.git("config", "--global", "user.useConfigOnly", "true");

          f.gitWithEnv(identity, "merge", "--no-commit", "side");
          const commit = f.gitWithEnv(identity, "commit", "-m", "m");

          expectFixedUnsigned(f, expectComparison(f, commit));
        },
        TEST_TIMEOUT_MS,
      );

      it(
        "is held by no ref or reflog, and the merge moves only its own branch",
        () => {
          const f = createNxFixture(mergeHookSet(), divergeProjects);
          const refs = () =>
            f.git("for-each-ref", "--format=%(refname) %(objectname)");
          const reflog = () => f.git("reflog", "show", "--all", "--format=%H");
          f.git("merge", "--no-commit", "side");
          const refsBefore = refs().split("\n");
          const entriesBefore = reflog().split("\n").length;

          const commit = f.git("commit", "-m", "m");

          const compared = expectComparison(f, commit);
          const merged = f.git("rev-parse", "HEAD");
          expect(refs().split("\n")).toEqual(
            refsBefore.map((ref) =>
              ref.startsWith("refs/heads/main ")
                ? `refs/heads/main ${merged}`
                : ref,
            ),
          );
          expect(reflog()).not.toContain(compared);
          // One entry for HEAD and one for the branch.
          expect(reflog().split("\n")).toHaveLength(entriesBefore + 2);
        },
        TEST_TIMEOUT_MS,
      );

      it(
        "has the same id on a second run over the same tree and base",
        () => {
          const f = createNxFixture(mergeHookSet(), divergeProjects);
          const mainTip = f.git("rev-parse", "HEAD");
          const run = () => {
            f.git("merge", "--no-commit", "side");
            return f.git("commit", "-m", "m");
          };

          const first = expectComparison(f, run());
          f.git("reset", "-q", "--hard", mainTip);
          const queries = f.queries().length;
          run();

          const heads = f
            .queries()
            .slice(queries)
            .map((argv) =>
              argv.find((argument) => argument.startsWith("--head=")),
            );
          expect(heads).toEqual([`--head=${first}`]);
        },
        TEST_TIMEOUT_MS,
      );
    });

    describe("with the real nx running the compile", () => {
      const twoSides = ({ git, commitFile }) => {
        git("switch", "-q", "-c", "side");
        commitFile("c/c.txt", "side\n");
        git("switch", "-q", "main");
        commitFile("a/a.txt", "main\n");
        commitFile("b/b.txt", "main\n");
      };
      const compileLine = (output) =>
        selectedLine(output, "merge-checks: compile:");

      it.each([
        ["an agent shell", true],
        ["a plain shell", false],
      ])(
        "counts the compiles that ran from nx's own task lines in %s",
        (_name, agent) => {
          const f = createCompileFixture(mergeHookSet(), twoSides, agent);

          f.git("merge", "--no-commit", "side");
          const commit = f.git("commit", "-m", "m");

          expect(selectedProjects(commit)).toEqual(["a", "b"]);
          expect(compileLine(commit)).toBe(
            "merge-checks: compile: ran 2, replayed 0",
          );
        },
        TEST_TIMEOUT_MS,
      );

      it(
        "counts the compiles it replayed from the cache in an agent shell",
        () => {
          const f = createCompileFixture(mergeHookSet(), twoSides, true);
          f.git("merge", "--no-commit", "side");
          f.git("commit", "-m", "m");

          f.git("switch", "-q", "-c", "side2");
          f.commitFile("c/c.txt", "side two\n");
          f.git("switch", "-q", "main");
          f.commitFile("a/a.txt", "main two\n");
          f.commitFile("b/b.txt", "main two\n");
          f.git("merge", "--no-commit", "side2");
          const commit = f.git("commit", "-m", "m2");

          expect(selectedProjects(commit)).toEqual(["a", "b"]);
          expect(compileLine(commit)).toBe(
            "merge-checks: compile: ran 0, replayed 2",
          );
        },
        TEST_TIMEOUT_MS,
      );
    });

    // git quotes some paths in its line output, and nx matches the real name to a
    // project.
    describe("with paths git quotes in its line output", () => {
      const sidesWith = (paths) => (context) => {
        const { git, commitFile } = context;
        git("switch", "-q", "-c", "side");
        commitFile("c/c.txt", "side\n");
        git("switch", "-q", "main");
        for (const path of paths) commitFile(path, "main\n");
      };

      it(
        "selects the project of paths with a quote, a backslash and a tab",
        () => {
          const names = [
            'a/with"quote.txt',
            "a/with\\backslash.txt",
            "a/with\ttab.txt",
          ];
          const f = createNxFixture(mergeHookSet(), sidesWith(names));

          f.git("merge", "--no-commit", "side");
          const commit = f.git("commit", "-m", "m");

          expect(selectedProjects(commit)).toEqual(["a"]);
          expect(f.evidence(commit)).toContain(
            "merge-checks: changed files vs base: 3",
          );
          expectComparison(f, commit);
        },
        TEST_TIMEOUT_MS,
      );
    });

    // A conflicted cherry-pick or revert is finished by `git commit` with no
    // MERGE_HEAD: pre-commit runs, `merge-checks` must stay silent and the
    // ordinary hook must still check the resolved file.
    const expectOrdinaryCommit = (f, output, callsBefore) => {
      expect(f.headers(output)).toEqual([]);
      expect(output).not.toMatch(/^merge-checks:/m);
      expect(
        f
          .calls()
          .slice(callsBefore)
          .some((call) => call.startsWith("scripts/lint-changed-files.mjs")),
      ).toBe(true);
    };

    it(
      "a conflicted cherry-pick finished with commit runs only the ordinary hook",
      () => {
        let sideTip = "";
        const f = createFixture(workspaceHookSet(), ({ git, commitFile }) => {
          commitFile("scripts/conflict.ts", "base\n");
          git("switch", "-q", "-c", "side");
          commitFile("scripts/conflict.ts", "side\n");
          sideTip = git("rev-parse", "HEAD");
          git("switch", "-q", "main");
          commitFile("scripts/conflict.ts", "main\n");
        });
        const calls = f.calls().length;

        const pick = f.gitAllowFailure("cherry-pick", sideTip);
        expect(pick.status).not.toBe(0);
        expect(f.calls()).toHaveLength(calls);
        f.write("scripts/conflict.ts", "resolved\n");
        f.git("add", "scripts/conflict.ts");
        const commit = f.git("commit", "-m", "m");

        expect(existsSync(f.gitPath("MERGE_HEAD"))).toBe(false);
        expectOrdinaryCommit(f, commit, calls);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "a conflicted revert finished with commit runs only the ordinary hook",
      () => {
        let changed = "";
        const f = createFixture(workspaceHookSet(), ({ git, commitFile }) => {
          commitFile("scripts/conflict.ts", "base\n");
          commitFile("scripts/conflict.ts", "changed\n");
          changed = git("rev-parse", "HEAD");
          commitFile("scripts/conflict.ts", "later\n");
        });
        const calls = f.calls().length;

        const revert = f.gitAllowFailure("revert", "--no-edit", changed);
        expect(revert.status).not.toBe(0);
        expect(f.calls()).toHaveLength(calls);
        f.write("scripts/conflict.ts", "resolved\n");
        f.git("add", "scripts/conflict.ts");
        const commit = f.git("commit", "-m", "m");

        expect(existsSync(f.gitPath("MERGE_HEAD"))).toBe(false);
        expectOrdinaryCommit(f, commit, calls);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "a rebase stopped at edit, amended and continued runs only the ordinary hook",
      () => {
        const f = createFixture(workspaceHookSet(), ({ git, commitFile }) => {
          git("switch", "-q", "-c", "side");
          commitFile("scripts/edited.ts", "first\n");
          commitFile("other.txt", "other\n");
        });

        f.git(
          "-c",
          "sequence.editor=sed -i 1s/^pick/edit/",
          "rebase",
          "-i",
          "main",
        );
        const calls = f.calls().length;
        f.write("scripts/edited.ts", "amended\n");
        f.git("add", "scripts/edited.ts");
        const amend = f.git("commit", "--amend", "--no-edit");
        const rest = f.git("rebase", "--continue");

        expectOrdinaryCommit(f, amend, calls);
        expect(rest).not.toMatch(/^merge-checks:/m);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "an ordinary commit prints no merge-checks line and calls no bun",
      () => {
        const f = createFixture(mergeHookSet(), noSetup);
        f.write("plain.txt", "plain\n");
        f.git("add", "plain.txt");

        const commit = f.git("commit", "-m", "m");

        expect(f.headers(commit)).toEqual([]);
        expect(f.calls()).toEqual([]);
      },
      TEST_TIMEOUT_MS,
    );
  },
);
