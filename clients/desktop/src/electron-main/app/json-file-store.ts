import { isDeepStrictEqual } from "node:util";
import {
  DESKTOP_STATE_FAULT_LOG_EVERY,
  loggableError,
} from "@traycer-clients/shared/platform/desktop-state-fault";
import { mkdir, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { syncDirectory, writeFileDurably } from "./durable-file-write";
import { log } from "./logger";

/**
 * Atomic file rewrite + serialized write chain. A crash mid-write leaves
 * either the previous file intact or the new one - never a half-written
 * blob. Without this, a `writeFile` can corrupt a JSON store on power loss
 * (cert allowlist, gpu pref, etc.).
 */
export interface JsonFileStore<T> {
  load(): Promise<T>;
  save(value: T): Promise<void>;
  flush(): Promise<void>;
}

/**
 * A JSON store that lets safety-sensitive callers observe a failed durable
 * write. `save` remains best-effort for existing consumers.
 */
export interface StrictJsonFileStore<T> extends JsonFileStore<T> {
  loadStrict(): Promise<T>;
  saveStrict(value: T): Promise<void>;
  /** Recheck staged content immediately before dispatch. False leaves the original file in place. */
  saveChecked(value: T, current: () => boolean): Promise<boolean>;
  /** A rejected strict save has installed its bytes but still owes directory sync. */
  hasPendingSync(): boolean;
  syncPendingStrict(): Promise<void>;
}

export function savedJsonEquals(saved: string | null, next: string): boolean {
  if (saved === next) return true;
  if (saved === null) return false;
  try {
    const oldValue: unknown = JSON.parse(saved);
    const newValue: unknown = JSON.parse(next);
    return isDeepStrictEqual(oldValue, newValue);
  } catch {
    return false;
  }
}

export function createJsonFileStore<T>(
  filePath: string,
  fallback: T,
  parse: (value: unknown) => T,
): StrictJsonFileStore<T> {
  let writeChain: Promise<unknown> = Promise.resolve();
  let dirEnsured = false;
  let writeFailures = 0;
  let durableText: string | null = null;
  let renamedText: string | null = null;

  async function persist(
    value: T,
    current: (() => boolean) | null,
  ): Promise<boolean> {
    const text = JSON.stringify(value, null, 2);
    if (!current && savedJsonEquals(durableText, text)) return true;
    if (!current && durableText === null && renamedText === null) {
      const existing = await readFile(filePath, "utf8").catch(() => null);
      if (savedJsonEquals(existing, text)) {
        durableText = existing;
        return true;
      }
    }
    if (!savedJsonEquals(renamedText, text)) {
      if (!dirEnsured) {
        await mkdir(dirname(filePath), { recursive: true });
        dirEnsured = true;
      }
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      try {
        await writeFileDurably(tmp, text, 0o600);
        if (current && !current()) {
          await unlink(tmp);
          return false;
        }
        await rename(tmp, filePath);
      } catch (error) {
        await unlink(tmp).catch(() => undefined);
        throw error;
      }
      durableText = null;
      renamedText = text;
    }
    // Retrying the same rename owes only the directory sync.
    await syncDirectory(dirname(filePath));
    durableText = renamedText;
    renamedText = null;
    return true;
  }

  function queueWrite<R>(action: () => Promise<R>): Promise<R> {
    const next = writeChain.then(action);
    writeChain = next.then(
      () => {
        if (writeFailures > 0) {
          writeFailures = 0;
          log.info("[json-store] persist available again");
        }
      },
      (error: unknown) => {
        const retries = writeFailures;
        writeFailures += 1;
        if (retries === 0)
          log.warn("[json-store] persist failed", {
            error: loggableError(error),
          });
        else if (retries % DESKTOP_STATE_FAULT_LOG_EVERY === 0)
          log.warn("[json-store] persist still held", {
            retries,
            error: loggableError(error),
          });
      },
    );
    return next;
  }

  function queueSave(value: T): Promise<void> {
    return queueWrite(async () => {
      await persist(value, null);
    });
  }

  return {
    async loadStrict() {
      let raw: string;
      try {
        raw = await readFile(filePath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
        throw error;
      }
      return parse(JSON.parse(raw));
    },
    async load() {
      try {
        const raw = await readFile(filePath, "utf8");
        return parse(JSON.parse(raw));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          log.warn("[json-store] load failed", { error: loggableError(err) });
        }
        return fallback;
      }
    },
    async save(value: T) {
      queueSave(value);
      await writeChain;
    },
    saveStrict: queueSave,
    saveChecked(value, current) {
      return queueWrite(() => persist(value, current));
    },
    hasPendingSync: () => renamedText !== null,
    syncPendingStrict() {
      return queueWrite(async () => {
        if (renamedText === null) return;
        await syncDirectory(dirname(filePath));
        durableText = renamedText;
        renamedText = null;
      });
    },
    flush() {
      return writeChain.then(() => undefined);
    },
  };
}
