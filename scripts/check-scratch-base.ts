import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";

function contains(base: string, candidate: string): boolean {
  const tail = relative(base, candidate);
  return !isAbsolute(tail) && tail !== ".." && !tail.startsWith(".." + sep);
}

function checkTree(tree: string, base: string): void {
  if (
    !isAbsolute(tree) ||
    contains(tree, base) ||
    (lstatSync(tree, { throwIfNoEntry: false }) &&
      contains(realpathSync.native(tree), base))
  )
    throw new Error();
}

// The launcher checks both profiles before creating scratch or queuing cleanup.
// An unreadable location record cannot establish that the base is separate.
export function checkScratchBase(directory: string): void {
  try {
    const base = realpathSync.native(directory);
    for (const home of new Set([homedir(), userInfo().homedir])) {
      if (!isAbsolute(home)) throw new Error();
      checkTree(join(home, ".traycer"), base);
      const bootstrap = join(home, ".traycer-bootstrap");
      checkTree(bootstrap, base);
      const record = join(bootstrap, "location.json");
      const entry = lstatSync(record, { throwIfNoEntry: false });
      if (!entry) continue;
      if (!entry.isFile() || entry.size > 65536) throw new Error();
      const location: unknown = JSON.parse(readFileSync(record, "utf8"));
      if (
        !location ||
        typeof location !== "object" ||
        !("root" in location) ||
        typeof location.root !== "string"
      )
        throw new Error();
      checkTree(location.root, base);
    }
  } catch {
    throw new Error("Unsafe Vitest scratch directory");
  }
}
