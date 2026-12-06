import { realpathSync } from "node:fs";

/**
 * The spelling of `dir` to hand `fs.watch`: its native real path.
 *
 * On Windows libuv joins the watched directory and each changed name, expands
 * the result to its long form, and asserts it still starts with the watched
 * directory. A directory spelled with an 8.3 short segment
 * (`C:\Users\LONGNA~1\...`) fails that assert on the first event and the
 * process aborts; no try/catch or "error" listener sees it. The native real
 * path is the long form. Elsewhere a directory watch already follows links, so
 * the resolved path watches the same directory.
 *
 * A path that cannot be resolved is returned as given, so its watch fails the
 * way it always did.
 */
export function resolveWatchPath(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
}
