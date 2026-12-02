import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import process from "node:process";
import type { Plugin } from "vitest/config";
import type { TestProject, Vitest } from "vitest/node";

interface RunTemp {
  readonly directories: Set<string>;
  readonly projects: WeakSet<TestProject>;
}

const runs = new WeakMap<Vitest, RunTemp>();

function trackRun(vitest: Vitest): RunTemp {
  const run: RunTemp = { directories: new Set(), projects: new WeakSet() };
  // In Vitest 5.0.4, the root transform service uses _tmpDir even when
  // getRootProject().tmpDir points elsewhere. Track only the exact generated
  // directory, even when it has yet to be created.
  const root: unknown = Reflect.get(vitest, "_tmpDir");
  if (
    typeof root === "string" &&
    dirname(resolve(root)) === resolve(tmpdir()) &&
    /^[\w-]{21}$/u.test(basename(root))
  ) {
    run.directories.add(resolve(root));
  }
  const cleanup = (): void => {
    if (runs.get(vitest) !== run) return;
    process.off("exit", cleanup);
    runs.delete(vitest);
    for (const directory of run.directories) {
      try {
        rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
      } catch (error) {
        console.warn(
          `Could not remove Vitest temp directory ${directory}`,
          error,
        );
      }
    }
    run.directories.clear();
  };
  // onClose runs after the pool stops. The CLI's SIGTERM/SIGINT handler can
  // exit without calling close, in which case only these owned paths are removed.
  vitest.onClose(cleanup);
  process.once("exit", cleanup);
  runs.set(vitest, run);
  return run;
}

export function vitestRunTemp(): Plugin {
  return {
    name: "traycer:vitest-run-temp",
    configureVitest({ project, vitest }) {
      const run = runs.get(vitest) ?? trackRun(vitest);
      if (run.projects.has(project)) return;
      run.projects.add(project);
      run.directories.add(resolve(project.tmpDir));

      const directory = mkdtempSync(resolve(tmpdir(), "vt-"));
      run.directories.add(directory);
      project.config.env = {
        ...project.config.env,
        TMPDIR: directory,
        TMP: directory,
        TEMP: directory,
      };
    },
  };
}
