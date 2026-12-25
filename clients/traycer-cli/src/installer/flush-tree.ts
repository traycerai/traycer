import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "@traycer/protocol/config/credentials-fs";

const FLUSHES_AT_ONCE = 16;

/** The platform or the filesystem has no such flush: nothing was lost. */
const UNSUPPORTED_FLUSH_CODES: ReadonlySet<string> = new Set([
  "EINVAL",
  "ENOTSUP",
  "EOPNOTSUPP",
]);

/** Windows flushes only a file it may write to, and refuses one in use. */
const WINDOWS_REFUSED_FLUSH_CODES: ReadonlySet<string> = new Set([
  "EPERM",
  "EACCES",
  "EBUSY",
]);

/**
 * Writes every file and folder below `root`, and `root` itself, through to the
 * disk. A record placed in the tree afterwards is then never there without the
 * bytes it describes, whenever the machine goes down.
 *
 * A failed write is thrown: the caller has replaced nothing yet.
 */
export async function flushTree(root: string): Promise<void> {
  const files: string[] = [];
  const directories = [root];
  for (const directory of directories) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) directories.push(path);
      else if (entry.isFile()) files.push(path);
    }
  }
  await flushAll(files, flushFile);
  await flushAll(directories, flushDirectory);
}

export async function flushFile(path: string): Promise<void> {
  const windows = process.platform === "win32";
  try {
    await flush(path, windows ? "r+" : "r");
  } catch (cause) {
    const code = errorCode(cause);
    if (windows && code !== null && WINDOWS_REFUSED_FLUSH_CODES.has(code))
      return;
    throw cause;
  }
}

/** Writes a folder's own entries through. Windows cannot open a folder. */
export async function flushDirectory(directory: string): Promise<void> {
  if (process.platform === "win32") return;
  await flush(directory, "r");
}

/**
 * Makes a rename that just happened in `directory` last. It cannot be taken
 * back any more, so a disk that refuses here fails nothing.
 */
export async function flushRename(directory: string): Promise<void> {
  await flushDirectory(directory).catch(() => undefined);
}

async function flush(path: string, flags: "r" | "r+"): Promise<void> {
  const handle = await open(path, flags);
  try {
    await handle.sync();
  } catch (cause) {
    const code = errorCode(cause);
    if (code === null || !UNSUPPORTED_FLUSH_CODES.has(code)) throw cause;
  } finally {
    await handle.close();
  }
}

async function flushAll(
  paths: readonly string[],
  flushOne: (path: string) => Promise<void>,
): Promise<void> {
  const remaining = paths.values();
  await Promise.all(
    Array.from({ length: FLUSHES_AT_ONCE }, async () => {
      for (const path of remaining) await flushOne(path);
    }),
  );
}
