import { mkdir, readdir, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { safeStorage } from "electron";
import { syncDirectory, writeFileDurably } from "../app/durable-file-write";
import type { AccountCacheIo } from "../ipc/account-cache-ipc";

/** The folder under `userData` that holds each account's saved identity. */
export const IDENTITY_DIRECTORY = join("account-caches", "identity");

function isMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

/**
 * Electron's sealer and the identity folder. On Linux with no secret service
 * `safeStorage` only obfuscates (`basic_text`), so nothing is saved there and
 * startup paints from the credentials file alone.
 */
export function electronAccountCacheIo(userData: string): AccountCacheIo {
  const directory = join(userData, IDENTITY_DIRECTORY);
  return {
    sealer: {
      available: () =>
        safeStorage.isEncryptionAvailable() &&
        (process.platform !== "linux" ||
          safeStorage.getSelectedStorageBackend() !== "basic_text"),
      seal: (plain) => safeStorage.encryptString(plain).toString("base64"),
      open: (sealed) => {
        try {
          return safeStorage.decryptString(Buffer.from(sealed, "base64"));
        } catch {
          return null;
        }
      },
    },
    files: {
      list: async () => {
        try {
          return await readdir(directory);
        } catch (error) {
          if (isMissing(error)) return [];
          throw error;
        }
      },
      read: async (name) => {
        try {
          return await readFile(join(directory, name), "utf8");
        } catch (error) {
          if (isMissing(error)) return null;
          throw error;
        }
      },
      write: async (name, data) => {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const target = join(directory, name);
        const temporary = `${target}.tmp`;
        await writeFileDurably(temporary, data, 0o600);
        await rename(temporary, target);
        await syncDirectory(directory);
      },
      remove: async (name) => {
        try {
          await unlink(join(directory, name));
        } catch (error) {
          if (!isMissing(error)) throw error;
          return;
        }
        await syncDirectory(directory);
      },
    },
  };
}
