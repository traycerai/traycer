import { constants } from "node:fs";
import { access, open, readdir } from "node:fs/promises";
import { join } from "node:path";

/** Chromium's Local Storage folder inside a session's data folder. */
export const LOCAL_STORAGE_FOLDER_NAME = "Local Storage";

/** The leveldb database inside it; Chromium names it so for its leveldb backend. */
const LEVELDB_FOLDER_NAME = "leveldb";

/** leveldb opens its lock file for reading and writing. */
const LEVELDB_LOCK_FILE_NAME = "LOCK";

/** The file operations the probe performs; tests fake it to fail one. */
export interface LocalStorageProbeFs {
  readdir(path: string): Promise<readonly string[]>;
  /** Open an existing file and close it again. */
  openFile(path: string, mode: "read" | "read-write"): Promise<void>;
  /** Throw unless new files can be made in the folder. */
  requireWritableFolder(path: string): Promise<void>;
}

export const nodeLocalStorageProbeFs: LocalStorageProbeFs = {
  readdir: (path) => readdir(path),
  openFile: async (path, mode) => {
    const handle = await open(path, mode === "read" ? "r" : "r+");
    await handle.close();
  },
  requireWritableFolder: (path) =>
    access(path, constants.W_OK | constants.X_OK),
};

/**
 * Whether a complete scan of Local Storage this launch can be believed.
 * `missing`: there is no database, so an empty scan is the truth.
 */
export type LocalStorageProbe =
  | { readonly kind: "trusted"; readonly store: "missing" | "readable" }
  | {
      readonly kind: "untrusted";
      readonly path: string;
      readonly error: unknown;
    };

/**
 * Probe Chromium's Local Storage database under `directory`
 * (`<sessionData>/Local Storage`) before any window opens it.
 *
 * Chromium opens `Local Storage/leveldb`, creating it when missing. When
 * the open fails it destroys the database and opens it again on disk, and
 * when that fails too it serves an empty store in memory, without telling the
 * page. The destroy keeps the data whenever it cannot list, lock or unlink the
 * files, so that empty store hides the person's values: the case here. A
 * folder that cannot be listed or written, or a file that cannot be opened as
 * leveldb opens it, fails the open that way. A failure that lets the destroy
 * through (a corrupt file, a full disk) leaves no data, so the empty scan is
 * true then.
 */
export async function probeLocalStorage(
  directory: string,
  fs: LocalStorageProbeFs,
): Promise<LocalStorageProbe> {
  const database = join(directory, LEVELDB_FOLDER_NAME);
  let names: readonly string[] = [];
  for (const folder of [directory, database]) {
    try {
      names = await fs.readdir(folder);
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        return { kind: "trusted", store: "missing" };
      }
      return { kind: "untrusted", path: folder, error };
    }
  }
  try {
    await fs.requireWritableFolder(database);
  } catch (error) {
    return { kind: "untrusted", path: database, error };
  }
  for (const name of names) {
    const path = join(database, name);
    try {
      await fs.openFile(
        path,
        name === LEVELDB_LOCK_FILE_NAME ? "read-write" : "read",
      );
    } catch (error) {
      // leveldb removes old files as it goes; one gone since the listing is fine.
      if (errorCode(error) === "ENOENT") continue;
      return { kind: "untrusted", path, error };
    }
  }
  return { kind: "trusted", store: "readable" };
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
  const code = error.code;
  return typeof code === "string" ? code : null;
}
