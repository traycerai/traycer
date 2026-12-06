import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { HostInstallRecord } from "@traycer/protocol/config/installation-records";
import { isErrnoException } from "../runner/errors";

/**
 * The host loads its bundles through Node's compile cache when its launch
 * environment names one (`traycer-host/src/main-sea.ts`). Compiling the host
 * bundle from source costs most of a second of every start; from the cache
 * that is a deserialization.
 *
 * One folder per install, under the host home: `<root>/<install>`. Every
 * other folder in the root belongs to an install that no longer runs, and is
 * removed before the host starts, so the cache never holds more than the
 * install that is starting (about 12 MB). Node checks each entry against the
 * hash of the source it was compiled from and recompiles on any mismatch, so
 * a stale or partly written entry costs a compile and never fails a start.
 * A launch environment that already names a cache (the sandbox and
 * automation images set their own) keeps it.
 */
export const NODE_COMPILE_CACHE_ENV = "NODE_COMPILE_CACHE";

/**
 * Every key of `env` that names the compile cache. A launch environment
 * copied out of `process.env` keeps the spelling each variable was set with,
 * and on Windows any spelling names the same variable.
 */
export function compileCacheEnvKeys(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string[] {
  return Object.keys(env).filter((key) =>
    platform === "win32"
      ? key.toUpperCase() === NODE_COMPILE_CACHE_ENV
      : key === NODE_COMPILE_CACHE_ENV,
  );
}

/** The folder name for `record`'s install: its id, else its version. */
function installFolderName(record: HostInstallRecord): string {
  return (record.installId ?? record.version).replace(/[^A-Za-z0-9._-]/gu, "_");
}

/**
 * The cache folder `record`'s host should load through, after removing every
 * other install's folder from `root`. `null` when the root cannot be read or
 * cleared: the host then starts without a cache, as it always did.
 */
export async function prepareHostCompileCache(
  root: string,
  record: HostInstallRecord,
): Promise<string | null> {
  const name = installFolderName(record);
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch (error) {
    return isErrnoException(error) && error.code === "ENOENT"
      ? join(root, name)
      : null;
  }
  try {
    await Promise.all(
      entries
        .filter((entry) => entry !== name)
        .map((entry) =>
          rm(join(root, entry), { recursive: true, force: true }),
        ),
    );
  } catch {
    return null;
  }
  return join(root, name);
}
