import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import process from "node:process";
import type { Plugin } from "vitest/config";
import type { TestProject, Vitest } from "vitest/node";

interface RunTemp {
  readonly directories: Set<string>;
  readonly projects: WeakSet<TestProject>;
  readonly cleanup: () => void;
}

const stateKey = Symbol.for("traycer.vitest-run-temp");

interface RunTempState {
  current: RunTemp | undefined;
}

type VitestWithTempState = Vitest & { [stateKey]?: RunTempState };

function tempState(vitest: VitestWithTempState): RunTempState {
  const existing = vitest[stateKey];
  if (existing !== undefined) return existing;

  // A watch restart reloads the config but keeps the Vitest instance.
  const state: RunTempState = { current: undefined };
  vitest[stateKey] = state;
  // onClose runs after the worker pool stops.
  vitest.onClose(() => state.current?.cleanup());
  return state;
}

function caseSpellings(name: string): string[] {
  let spellings = [""];
  for (const letter of name) {
    spellings = spellings.flatMap((prefix) => [
      prefix + letter,
      prefix + letter.toLowerCase(),
    ]);
  }
  return spellings;
}

function trackRun(vitest: Vitest, state: RunTempState): RunTemp {
  const directories = new Set<string>();
  // In Vitest 5.0.4, the root transform service uses _tmpDir even when
  // getRootProject().tmpDir points elsewhere. Track only the exact generated
  // directory, even when it has yet to be created.
  const root: unknown = Reflect.get(vitest, "_tmpDir");
  if (
    typeof root === "string" &&
    dirname(resolve(root)) === resolve(tmpdir()) &&
    /^[\w-]{21}$/u.test(basename(root))
  ) {
    directories.add(resolve(root));
  }
  const cleanup = (): void => {
    if (state.current?.cleanup !== cleanup) return;
    process.off("exit", cleanup);
    state.current = undefined;
    for (const directory of directories) {
      try {
        rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
      } catch (error) {
        console.warn(
          `Could not remove Vitest temp directory ${directory}`,
          error,
        );
      }
    }
  };
  // SIGTERM/SIGINT can exit the CLI without calling close.
  process.once("exit", cleanup);
  const run = { directories, projects: new WeakSet<TestProject>(), cleanup };
  state.current = run;
  return run;
}

export function vitestRunTemp(): Plugin {
  return {
    name: "traycer:vitest-run-temp",
    configureVitest({ project, vitest }) {
      const state = tempState(vitest);
      const run = state.current ?? trackRun(vitest, state);
      if (run.projects.has(project)) return;
      run.projects.add(project);
      run.directories.add(resolve(project.tmpDir));

      const directory = mkdtempSync(resolve(tmpdir(), "vt-"));
      run.directories.add(directory);
      const tempVariables = ["TMPDIR", "TMP", "TEMP"];
      // Vitest uppercases Windows keys after merging the inherited and project
      // environments. Override all spellings before that merge so a
      // differently cased inherited key cannot replace an owned path.
      const names =
        process.platform === "win32"
          ? tempVariables.flatMap(caseSpellings)
          : tempVariables;
      project.config.env = {
        ...project.config.env,
        ...Object.fromEntries(names.map((name) => [name, directory])),
      };
    },
  };
}
