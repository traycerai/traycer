import { createHash } from "node:crypto";
import { readdirSync, readFileSync, readlinkSync, type Dirent } from "node:fs";
import path from "node:path";
import type { VitestPluginContext } from "vitest/node";

const SETTINGS = /^(?:tsconfig.*\.json|package\.json|bun\.lock)$/;

function digest(parts: readonly string[]): string {
  return createHash("sha1").update(parts.join("\0")).digest("hex");
}

function entriesIn(directory: string): Dirent[] {
  try {
    return readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    );
  } catch {
    // A virtual module has no directory, and most have no `node_modules`.
    return [];
  }
}

function settingsIn(directory: string): string[] {
  return entriesIn(directory)
    .filter((entry) => SETTINGS.test(entry.name))
    .map((entry) => readFileSync(path.join(directory, entry.name), "utf8"));
}

/** Where Bun's links in a `node_modules`, or in a scope there, lead. */
function linksIn(directory: string): string[] {
  return entriesIn(directory).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) return [entry.name, readlinkSync(file)];
    return entry.name.startsWith("@") ? linksIn(file) : [];
  });
}

/**
 * Adds what Vitest leaves out of a module's key in its module cache, so a
 * change there doesn't leave old transforms in use:
 *
 * - `tsconfig*.json`, `package.json` and `bun.lock` in the module's directory
 *   and in the ones above it. An `extends` that leads elsewhere is not followed.
 *   Vitest empties the cache for a changed lockfile, but only for the one it
 *   finds first from the run's root up, not for one beside the module.
 * - where the installed packages' links in those directories lead. A cached
 *   module has the resolved path of each import, and Bun keeps a package's old
 *   version, so a run between a checkout and its install would leave that one
 *   in use.
 * - the root config file and what it imports. Vitest has them only for a
 *   project that extends the root.
 *
 * All are read once per run, as Vitest reads the config files it has.
 */
export function addCacheInputs({
  defineCacheKeyGenerator,
  vitest,
}: VitestPluginContext): void {
  const rootConfig = digest(
    vitest.vite.config.configFileDependencies.map((file) =>
      readFileSync(file, "utf8"),
    ),
  );
  const known = new Map<string, string>();
  const inputsAt = (directory: string): string => {
    const earlier = known.get(directory);
    if (earlier !== undefined) return earlier;
    const parent = path.dirname(directory);
    const inputs = digest([
      parent === directory ? rootConfig : inputsAt(parent),
      ...settingsIn(directory),
      ...linksIn(path.join(directory, "node_modules")),
    ]);
    known.set(directory, inputs);
    return inputs;
  };
  defineCacheKeyGenerator(({ id }) =>
    inputsAt(path.dirname(id.split("?")[0] ?? id)),
  );
}
