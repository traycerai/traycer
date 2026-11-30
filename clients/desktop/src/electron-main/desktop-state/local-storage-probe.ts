import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";

/** Chromium's Local Storage folder inside a session's data folder. */
export const LOCAL_STORAGE_FOLDER_NAME = "Local Storage";

/** The leveldb database inside it; Chromium names it so for its leveldb backend. */
const LEVELDB_FOLDER_NAME = "leveldb";

/** leveldb's lock file, which Chromium holds an OS lock on while open. */
const LEVELDB_LOCK_FILE_NAME = "LOCK";

/**
 * The files leveldb reads to open a database, by its `ParseFileName` rules:
 * the current-manifest pointer, manifests, write-ahead logs and tables. It
 * ignores every other name.
 */
const LEVELDB_INPUT_PATTERN = /^(?:CURRENT|MANIFEST-\d+|\d+\.(?:log|ldb|sst))$/;

/** The probe's own scratch file; leveldb ignores the name. */
const WRITE_PROBE_PREFIX = "traycer-write-probe-";

/** The file operations the probe performs; tests fake it to fail one. */
export interface LocalStorageProbeFs {
  readdir(path: string): Promise<readonly string[]>;
  /** Open an existing file for reading and close it again. */
  openForReading(path: string): Promise<void>;
  /**
   * Throw unless the file's permissions allow reading and writing. Opens
   * nothing: on POSIX, closing any descriptor on leveldb's lock file drops
   * the fcntl lock Chromium holds on it.
   */
  requireReadWrite(path: string): Promise<void>;
  /**
   * Open an existing file for reading and writing, with no data I/O, and
   * close it. Safe on leveldb's lock file only on Windows, where Chromium
   * shares the file and its `LockFileEx` lock belongs to its own handle.
   */
  openForReadWrite(path: string): Promise<void>;
  /** Create a file that must not exist yet, and close it. */
  createFile(path: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export const nodeLocalStorageProbeFs: LocalStorageProbeFs = {
  readdir: (path) => readdir(path),
  openForReading: async (path) => {
    const handle = await open(path, "r");
    await handle.close();
  },
  requireReadWrite: (path) => access(path, constants.R_OK | constants.W_OK),
  openForReadWrite: async (path) => {
    const handle = await open(path, "r+");
    await handle.close();
  },
  createFile: async (path) => {
    const handle = await open(path, "wx");
    await handle.close();
  },
  unlink: (path) => unlink(path),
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
 * folder that cannot be listed, a database folder where no file can be made
 * and removed, a lock file that cannot be written, or an input leveldb cannot
 * read fails the open that way. A failure that lets the destroy through (a
 * corrupt file, a full disk) leaves no data, so the empty scan is true then.
 *
 * The write test makes a real file, since a permission check misses what
 * Windows access lists deny. For the same reason the lock file is opened on
 * Windows (`platform` "win32"); elsewhere opening it would release Chromium's
 * lock, so only its permissions are checked.
 */
export async function probeLocalStorage(
  directory: string,
  fs: LocalStorageProbeFs,
  platform: NodeJS.Platform,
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

  for (const name of names) {
    if (!name.startsWith(WRITE_PROBE_PREFIX)) continue;
    // Left by a launch that stopped mid-probe. A folder that refuses the
    // removal fails the write test below.
    try {
      await fs.unlink(join(database, name));
    } catch {
      continue;
    }
  }
  const scratch = join(database, `${WRITE_PROBE_PREFIX}${randomUUID()}`);
  try {
    await fs.createFile(scratch);
    await fs.unlink(scratch);
  } catch (error) {
    return { kind: "untrusted", path: scratch, error };
  }

  for (const name of names) {
    const path = join(database, name);
    try {
      if (name === LEVELDB_LOCK_FILE_NAME) {
        if (platform === "win32") {
          await fs.openForReadWrite(path);
        } else {
          await fs.requireReadWrite(path);
        }
      } else if (LEVELDB_INPUT_PATTERN.test(name)) {
        await fs.openForReading(path);
      }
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
