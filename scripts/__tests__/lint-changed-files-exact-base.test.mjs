// `lint-changed-files.mjs <ref> --exact-base <head>` against real merges in throwaway
// repositories. The merge hooks pass the commit being merged in as the base:
// the run then lints what the merged result changes against that commit,
// where the default compares against the common ancestor and so also counts
// everything the merged-in side changed. `bun` is a PATH stub that logs every
// call, so no linter runs.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  symlinkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";

const SCRIPT_PATH = fileURLToPath(
  new URL("../lint-changed-files.mjs", import.meta.url),
);
const NX_BIN = createRequire(import.meta.url).resolve("nx/bin/nx.js");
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

// A fake `bun` that appends `$PWD|$*` as one line to STUB_CALLS.
const BUN_STUB = [
  "#!/bin/sh",
  'printf "%s|%s\\n" "$PWD" "$*" >> "$STUB_CALLS"',
  'if [ -n "${STUB_NX_BIN:-}" ]; then shift 2; exec node "$STUB_NX_BIN" "$@"; fi',
  "exit 0",
].join("\n");

// Base commit: a root package.json, a README and a linted project `proj` with
// three sources. `setup` runs before any hook is installed.
function createRepo(setup, realNx = false) {
  const root = mkdtempSync(join(tmpdir(), "lint-exact-base-"));
  temporaryDirectories.push(root);
  const repo = join(root, "repo");
  const stubs = join(root, "stubs");
  const globalConfig = join(root, "gitconfig");
  mkdirSync(repo);
  mkdirSync(stubs);
  writeFileSync(
    globalConfig,
    "[user]\n\tname = Lint Test\n\temail = lint@example.invalid\n" +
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
    STUB_CALLS: join(root, "calls.log"),
  };
  if (realNx) {
    env.STUB_NX_BIN = NX_BIN;
    env.NX_DAEMON = "false";
    env.NX_NO_CLOUD = "true";
    mkdirSync(join(repo, "node_modules"));
    symlinkSync(dirname(dirname(NX_BIN)), join(repo, "node_modules", "nx"));
    writeFileSync(join(repo, ".gitignore"), "node_modules\n.nx\n");
  }
  delete env.CI;
  delete env.GITHUB_ACTIONS;
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;

  const run = (command, args, allowFailure) => {
    const result = spawnSync(command, args, {
      cwd: repo,
      env,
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
      stdout: result.stdout,
      output: `${result.stdout}${result.stderr}`,
    };
  };
  const git = (...args) => run("git", args, false).output.trim();
  const write = (path, content) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  };
  const commitFile = (path, content) => {
    write(path, content);
    git("add", path);
    git("commit", "-q", "-m", `edit ${path}`);
  };

  write(
    "package.json",
    JSON.stringify({
      name: "root",
      private: true,
      ...(realNx ? { workspaces: ["proj", "other"] } : {}),
    }),
  );
  if (realNx) {
    write("nx.json", "{}");
    write(
      "other/package.json",
      JSON.stringify({
        name: "other",
        version: "1.0.0",
        scripts: { lint: "echo lint-other" },
      }),
    );
  }
  write("README.md", "readme\n");
  write(
    "proj/package.json",
    JSON.stringify({
      name: "proj",
      version: "1.0.0",
      scripts: {
        lint: realNx ? "echo lint-proj" : "lint .",
        "lint:files": "lint",
      },
    }),
  );
  for (const source of ["x", "y", "s", "old"]) {
    write(`proj/${source}.ts`, `export const ${source} = 0;\n`);
  }
  git("init", "-q");
  git("add", ".");
  git("commit", "-q", "-m", "initial");
  setup({ git, commitFile, write });

  return {
    git,
    write,
    run,
    mergeHead: () => git("rev-parse", "MERGE_HEAD"),
    comparison: () =>
      git(
        "commit-tree",
        git("write-tree"),
        "-p",
        git("rev-parse", "MERGE_HEAD"),
        "-m",
        "comparison",
      ),
    // The lint script's own output and the bun calls it made.
    lint: (args) => {
      const result = run("node", [SCRIPT_PATH, ...args], true);
      const calls = existsSync(env.STUB_CALLS)
        ? readFileSync(env.STUB_CALLS, "utf8").split("\n").filter(Boolean)
        : [];
      return { status: result.status, stdout: result.stdout, calls };
    },
    calls: () =>
      existsSync(env.STUB_CALLS)
        ? readFileSync(env.STUB_CALLS, "utf8").split("\n").filter(Boolean)
        : [],
    root: repo,
  };
}

// side: the commit being merged in; main: the receiving branch.
const sides = (side, main) => (context) => {
  context.git("switch", "-q", "-c", "side");
  side(context);
  context.git("switch", "-q", "main");
  main(context);
};

describe("lint-changed-files.mjs --exact-base", () => {
  const incomingRootConfig = sides(
    ({ commitFile }) =>
      commitFile(
        "package.json",
        '{"name":"root","private":true,"version":"2"}',
      ),
    ({ commitFile }) => commitFile("README.md", "readme, edited\n"),
  );

  it(
    "does not widen the run to every project because the merged-in side changed the root package.json",
    () => {
      const f = createRepo(incomingRootConfig);
      f.git("merge", "--no-commit", "side");

      const { status, stdout, calls } = f.lint([
        f.mergeHead(),
        "--exact-base",
        f.comparison(),
      ]);

      expect(status, stdout).toBe(0);
      expect(stdout).toBe("lint: no lintable files changed.\n");
      expect(stdout).not.toContain("linting every affected project");
      expect(stdout).not.toContain("package.json changed");
      expect(calls).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "without the flag the same merge is compared against the common ancestor and lints every affected project",
    () => {
      const f = createRepo(incomingRootConfig);
      f.git("merge", "--no-commit", "side");
      const mergeHead = f.mergeHead();

      const { status, stdout, calls } = f.lint([mergeHead]);

      expect(status, stdout).toBe(0);
      expect(stdout).toContain(
        "lint: package.json changed; linting every affected project.",
      );
      expect(calls).toEqual([
        `${f.root}|x nx affected --target=lint --base=${mergeHead} --parallel=3 --tui=false`,
      ]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "lints only what the receiving side changed, never an untracked file",
    () => {
      const f = createRepo(
        sides(
          ({ commitFile }) => commitFile("proj/s.ts", "export const s = 1;\n"),
          ({ commitFile }) => commitFile("proj/x.ts", "export const x = 1;\n"),
        ),
      );
      f.git("merge", "--no-commit", "side");
      f.write("proj/z.ts", "export const z = 1;\n");

      const { status, stdout, calls } = f.lint([
        f.mergeHead(),
        "--exact-base",
        f.comparison(),
      ]);

      expect(status, stdout).toBe(0);
      expect(calls).toEqual([`${f.root}/proj|run lint:files ./x.ts`]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "does not try to lint a source file the receiving side deleted",
    () => {
      const f = createRepo(
        sides(
          ({ commitFile }) => commitFile("proj/s.ts", "export const s = 1;\n"),
          ({ git }) => {
            git("rm", "-q", "proj/old.ts");
            git("commit", "-q", "-m", "delete proj/old.ts");
          },
        ),
      );
      f.git("merge", "--no-commit", "side");

      const { status, stdout, calls } = f.lint([
        f.mergeHead(),
        "--exact-base",
        f.comparison(),
      ]);

      expect(status, stdout).toBe(0);
      expect(stdout).toBe("lint: no lintable files changed.\n");
      expect(calls).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "runs repo-wide lint with Nx on the comparison range for a root config and newline path",
    () => {
      const f = createRepo(
        sides(
          ({ commitFile }) => commitFile("README.md", "side\n"),
          ({ commitFile }) => {
            commitFile("tsconfig.extra.json", "{}");
            commitFile("other/line\nbreak.ts", "export {};\n");
          },
        ),
        true,
      );
      f.git("merge", "--no-commit", "side");
      const base = f.mergeHead();
      const head = f.comparison();

      const { status, stdout, calls } = f.lint([base, "--exact-base", head]);

      expect(status, stdout).toBe(0);
      expect(calls).toEqual([
        `${f.root}|x nx affected --target=lint --base=${base} --head=${head} --parallel=3 --tui=false`,
      ]);
      expect(stdout).toContain("nx run other:lint");
    },
    TEST_TIMEOUT_MS,
  );

  // pre-commit stashes unstaged edits before the hook runs, so the working
  // tree the script diffs is the index.
  it.skipIf(!hasPreCommit)(
    "under pre-commit leaves an unstaged edit and an untracked file out of the plan",
    () => {
      const f = createRepo(
        sides(
          ({ commitFile }) => commitFile("proj/s.ts", "export const s = 1;\n"),
          ({ commitFile }) => commitFile("proj/x.ts", "export const x = 1;\n"),
        ),
      );
      writeFileSync(
        join(f.root, ".pre-commit-config.yaml"),
        stringifyYaml({
          repos: [
            {
              repo: "local",
              hooks: [
                {
                  id: "lint-exact-base",
                  name: "lint exact base",
                  entry: `sh -c 'base=$(git rev-parse MERGE_HEAD); head=$(git commit-tree "$(git write-tree)" -p "$base" -m comparison); node "$0" "$base" --exact-base "$head"' ${SCRIPT_PATH}`,
                  language: "system",
                  always_run: true,
                  pass_filenames: false,
                  verbose: true,
                  stages: ["pre-commit"],
                },
              ],
            },
          ],
        }),
      );
      f.git("add", ".pre-commit-config.yaml");
      f.git("commit", "-q", "-m", "config");
      f.git("merge", "--no-commit", "side");
      f.run("pre-commit", ["install"], false);
      f.write("proj/y.ts", "export const y = 'unstaged edit';\n");
      f.write("proj/z.ts", "export const z = 1;\n");

      const commit = f.git("commit", "-m", "m");

      expect(f.calls()).toEqual([`${f.root}/proj|run lint:files ./x.ts`]);
      expect(commit).toContain("$ bun run lint:files ./x.ts");
      expect(readFileSync(join(f.root, "proj/y.ts"), "utf8")).toBe(
        "export const y = 'unstaged edit';\n",
      );
    },
    TEST_TIMEOUT_MS,
  );
});
