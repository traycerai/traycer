import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The real-browser regressions are NOT run from here: they are Playwright
// specs (`browser-tests/`, `bun run test:browser`) and CI runs them in their
// own workflow (`.github/workflows/browser-regressions.yml`).

const testArgs = process.argv.slice(2);

export const REACT_COMPILER_FLAG = "--react-compiler";

export interface GuiAppTestRun {
  readonly configPath: string;
  readonly filePath: string | undefined;
}

export const COMPILER_TEST_RUNS: readonly GuiAppTestRun[] = [
  {
    configPath: "vitest.hidden-screens.config.ts",
    filePath: "src/__tests__/hidden-screens/hidden-screens.compiled.tsx",
  },
  {
    configPath: "vitest.react-compiler.config.ts",
    filePath:
      "src/components/epic-canvas/comm-graph/__tests__/use-comm-graph-snapshot-cloud-authority.test.tsx",
  },
  {
    configPath: "vitest.react-compiler.config.ts",
    filePath:
      "src/hooks/terminal/__tests__/use-epic-terminal-durable-create.test.tsx",
  },
  {
    configPath: "vitest.react-compiler.config.ts",
    filePath:
      "src/components/canvas-artifact/__tests__/use-canvas-board-document.react-compiler.test.tsx",
  },
];

/**
 * Vitest runs under **Node**, not under whichever runtime launched this
 * script.
 *
 * This file is started by `bun run test`, so `process.execPath` is the Bun
 * binary and the previous `spawnSync(process.execPath, ["x", "vitest", ...])`
 * ran Vitest's main process and its forked workers on Bun. That is the
 * least-hardened combination for Vitest's process management, and it matches
 * the CI shard failures exactly: the run dies with every visible test passing,
 * the log truncated mid-write, and exit 1 with no failure summary - a process
 * disappearing rather than an assertion failing.
 *
 * Pinning Node also restores the standard diagnostics for that class: V8 heap
 * caps (`NODE_OPTIONS=--max-old-space-size=...`) produce a real, attributable
 * OOM error naming the offending file, instead of a silent kill.
 *
 * The entry is resolved from Vitest's own `package.json` `bin` field rather
 * than a `.bin` shim (whose shebang would reintroduce the ambient runtime) or
 * a hardcoded path (which the store layout would break). `vitest.mjs` is not
 * reachable through the package's `exports`, so resolve the manifest and join.
 */

/**
 * Exit codes for the signals a killed Vitest run realistically reports.
 * 128+n is the shell convention, so 137 reads as SIGKILL (the OOM killer's
 * signal) and 139 as SIGSEGV without needing a lookup.
 */
const SIGNAL_EXIT_CODES: Readonly<Record<string, number>> = {
  SIGHUP: 129,
  SIGINT: 130,
  SIGQUIT: 131,
  SIGABRT: 134,
  SIGBUS: 138,
  SIGFPE: 136,
  SIGKILL: 137,
  SIGSEGV: 139,
  SIGTERM: 143,
};

const requireFromHere = createRequire(import.meta.url);

function resolveVitestEntry(): string {
  const manifestPath = requireFromHere.resolve("vitest/package.json");
  const manifest = requireFromHere("vitest/package.json") as {
    readonly bin: Readonly<Record<string, string>>;
  };
  return path.resolve(path.dirname(manifestPath), manifest.bin.vitest);
}

/**
 * The arguments that record what a run did rather than choose what it runs:
 * the reporters, the JUnit destination and per-file heap. CI passes them in
 * the `=` form. The follow-up runs below take these and nothing else, each
 * with its own JUnit file, so a dead fork in one of them is on record the
 * same way as one in the main run (`dangerouslyIgnoreUnhandledErrors` lets
 * vitest exit 0 after it).
 */
const JUNIT_OUTPUT_FLAG = "--outputFile.junit=";
const EVIDENCE_ARGS = testArgs.filter(
  (arg) =>
    arg === "--logHeapUsage" ||
    arg.startsWith("--reporter=") ||
    arg.startsWith(JUNIT_OUTPUT_FLAG),
);

function followUpEvidenceArgs(runName: string): string[] {
  return EVIDENCE_ARGS.map((arg) => {
    if (!arg.startsWith(JUNIT_OUTPUT_FLAG)) {
      return arg;
    }
    const target = arg.slice(JUNIT_OUTPUT_FLAG.length).replace(/\.xml$/, "");
    return `${JUNIT_OUTPUT_FLAG}${target}-${runName}.xml`;
  });
}

function runVitest(configPath: string, filePath: string | undefined): number {
  const args = [resolveVitestEntry(), "run", "--config", configPath];
  if (filePath !== undefined) {
    args.push(filePath);
  }

  if (configPath === "vitest.config.ts") {
    args.push(...testArgs);
  } else if (filePath !== undefined) {
    args.push(...followUpEvidenceArgs(path.basename(filePath).split(".")[0]));
  }

  const result = spawnSync("node", args, { stdio: "inherit" });
  if (result.error !== undefined) {
    throw result.error;
  }

  // A child killed by a SIGNAL reports `status: null` with `signal` set. The
  // previous `result.status ?? 1` collapsed that to a bare exit 1, which is
  // why every shard death in CI has looked like an ordinary failure: an OOM
  // kill (137) and a segfault (139) were both reported as 1, with no summary
  // because the child never got to print one. Surface the signal explicitly
  // and return 128+n, the shell convention, so the next occurrence is
  // self-identifying instead of ambiguous. Do not exit here: a red main
  // suite used to skip the follow-up config.
  if (result.signal !== null) {
    const signalExit = SIGNAL_EXIT_CODES[result.signal] ?? 1;
    console.error(
      `[run-tests] vitest was killed by ${result.signal} (exiting ${signalExit}). ` +
        `No test failure was reported because the process did not exit normally.`,
    );
    return signalExit;
  }

  return result.status ?? 1;
}

function readShardValue(args: readonly string[]): string | undefined {
  const equalsForm = args.find((arg) => arg.startsWith("--shard="));
  if (equalsForm !== undefined) {
    return equalsForm.slice("--shard=".length);
  }

  const flagIndex = args.indexOf("--shard");
  return flagIndex === -1 ? undefined : args[flagIndex + 1];
}

export function planGuiAppTestRuns(
  args: readonly string[],
): readonly GuiAppTestRun[] {
  const compilerOnly = args.includes(REACT_COMPILER_FLAG);
  const shard = readShardValue(args);
  if (compilerOnly && shard !== undefined) {
    throw new Error(`${REACT_COMPILER_FLAG} cannot be combined with --shard`);
  }
  if (compilerOnly) {
    return COMPILER_TEST_RUNS;
  }
  const mainRun: GuiAppTestRun = {
    configPath: "vitest.config.ts",
    filePath: undefined,
  };
  return shard !== undefined ? [mainRun] : [mainRun, ...COMPILER_TEST_RUNS];
}

function firstFailure(current: number, next: number): number {
  return current !== 0 ? current : next;
}

if (
  process.argv.length > 1 &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  let exitCode = 0;
  for (const run of planGuiAppTestRuns(testArgs)) {
    exitCode = firstFailure(exitCode, runVitest(run.configPath, run.filePath));
  }
  process.exit(exitCode);
}
