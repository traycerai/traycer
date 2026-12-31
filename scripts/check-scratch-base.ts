import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from "node:fs";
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

function readLocation(record: string): unknown {
  let fd: number;
  try {
    fd = openSync(
      record,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT" &&
      !lstatSync(record, { throwIfNoEntry: false })
    )
      return undefined;
    throw error;
  }
  try {
    const entry = fstatSync(fd);
    if (!entry.isFile() || entry.size > 65536) throw new Error();
    // Windows lacks O_NOFOLLOW. Reject links there as well.
    if (!constants.O_NOFOLLOW && !lstatSync(record).isFile()) throw new Error();
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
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
      const location = readLocation(join(bootstrap, "location.json"));
      if (location === undefined) continue;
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
