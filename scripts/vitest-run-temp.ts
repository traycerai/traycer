import {
  accessSync,
  realpathSync,
  constants,
  mkdtempSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { RUN_ROOT_KEY } from "./run-root-key";
import { checkScratchBase } from "./check-scratch-base";
import { addCacheInputs } from "./vitest-cache-inputs";
import path from "node:path";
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

export function ownedTransformTemp(
  root: unknown,
  temp: string,
  paths: Pick<typeof path, "relative" | "resolve">,
): string | undefined {
  // A bare nanoid is a direct child. The platform's relative() also handles
  // Windows drive-letter and UNC spelling differences.
  if (
    typeof root !== "string" ||
    !/^[\w-]{21}$/u.test(paths.relative(temp, root))
  ) {
    return undefined;
  }
  return paths.resolve(root);
}

function trackRun(vitest: Vitest, state: RunTempState): RunTemp {
  const directories = new Set<string>();
  // In Vitest 5.0.4, the root transform service uses _tmpDir even when
  // getRootProject().tmpDir points elsewhere. Track only the exact generated
  // directory, even when it has yet to be created.
  const root = ownedTransformTemp(
    Reflect.get(vitest, "_tmpDir"),
    tmpdir(),
    path,
  );
  if (root !== undefined) directories.add(root);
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

const MEMORY_DISK = "/dev/shm";
/** Containers often get 64 MB, which a whole run can fill. */
const MEMORY_DISK_FREE_BYTES = 1_000_000_000;

/**
 * Linux's disk in memory, when it has the room and runs programs. Tests that
 * write files through to the disk many times then cannot time out on a machine
 * whose disk stalls.
 */
export function memoryTempRoot(): string {
  if (process.platform !== "linux") return tmpdir();
  checkScratchBase(tmpdir());
  try {
    const { bavail, bsize } = statfsSync(MEMORY_DISK);
    if (bavail * bsize < MEMORY_DISK_FREE_BYTES) return tmpdir();
    return runsPrograms(MEMORY_DISK) ? MEMORY_DISK : tmpdir();
  } catch {
    return tmpdir();
  }
}

/** Tests run scripts they write, which a `noexec` mount refuses. */
function runsPrograms(root: string): boolean {
  checkScratchBase(root);
  const directory = mkdtempSync(path.join(root, "vt-exec-"));
  try {
    const program = path.join(directory, "program");
    writeFileSync(program, "", { mode: 0o700 });
    accessSync(program, constants.X_OK);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * Gives a run its own temp directory in `root`, removed afterwards, and a module
 * cache that notices changed settings and packages.
 */
export function vitestRunTemp(root: string = tmpdir()): Plugin {
  return {
    name: "traycer:vitest-run-temp",
    configureVitest(context) {
      const { project, vitest } = context;
      for (const base of new Set([
        tmpdir(),
        path.dirname(project.tmpDir),
        root,
      ]))
        checkScratchBase(base);
      const state = tempState(vitest);
      const run = state.current ?? trackRun(vitest, state);
      if (run.projects.has(project)) return;
      run.projects.add(project);
      addCacheInputs(context);
      run.directories.add(path.resolve(project.tmpDir));

      const directory = mkdtempSync(path.resolve(root, "vt-"));
      run.directories.add(directory);
      project.provide(RUN_ROOT_KEY, realpathSync.native(directory));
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
