import { open } from "node:fs/promises";

/**
 * Writes `data` to `path` and fsyncs it before resolving, so a rename of
 * this file over another one never publishes bytes still in the page cache.
 */
export async function writeFileDurably(
  path: string,
  data: string,
  mode: number,
): Promise<void> {
  const handle = await open(path, "w", mode);
  try {
    await handle.writeFile(data, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Fsyncs a directory, so a rename inside it survives power loss. Windows
 * cannot open a directory for syncing and its rename is durable on its own,
 * so this resolves there without doing anything.
 */
export async function syncDirectory(path: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
