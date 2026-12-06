import { app } from "electron";
import { readdir, rm } from "node:fs/promises";
import { flushCompileCache, getCompileCacheDir } from "node:module";
import { basename, dirname, join } from "node:path";

/** The folder in this identity's userData that holds the main compile cache. */
export const MAIN_COMPILE_CACHE_DIR = "Main Compile Cache";

export function mainCompileCacheRoot(): string {
  return join(app.getPath("userData"), MAIN_COMPILE_CACHE_DIR);
}

/**
 * Writes what startup compiled into the main compile cache, which the boot
 * entry turned on, then removes the folders other runtime versions left in
 * it. Node keys the cache by Node and V8 version, so after an Electron update
 * the previous version's folder would otherwise stay forever. Nothing is
 * removed unless the cache Node is writing is this identity's own.
 */
export async function flushMainCompileCache(): Promise<void> {
  flushCompileCache();
  const current = getCompileCacheDir();
  const root = mainCompileCacheRoot();
  if (current === undefined || dirname(current) !== root) return;
  for (const entry of await readdir(root)) {
    if (entry === basename(current)) continue;
    await rm(join(root, entry), { recursive: true, force: true });
  }
}
