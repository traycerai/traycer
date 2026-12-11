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
 * On Windows a failed lookup must fail the install: the directory could appear
 * before watch opens it, leaving a short path armed without resolution.
 */
export function resolveWatchPath(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch (error) {
    if (process.platform === "win32") throw error;
    return dir;
  }
}
