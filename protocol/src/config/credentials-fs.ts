import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { rename, rm, stat, utimes, writeFile } from "node:fs/promises";

/**
 * Shared low-level filesystem helpers for the credentials-file token store
 * (primitives, lock, WAL sidecar). Kept in one place so the atomic-rename guard,
 * the errno reader, and the monotonic-mtime logic do not drift across the
 * modules that need them.
 */

export const CREDENTIALS_FILE_ATTEMPTS = 3;

export function waitForCredentialsFileRetry(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
}

/** The `code` of a Node errno-style error, or `null` when there isn't one. */
export function errorCode(error: unknown): string | null {
  if (error === null || typeof error !== "object") return null;
  const code = Reflect.get(error, "code");
  return typeof code === "string" ? code : null;
}

export function isDiskFullError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ENOSPC" || code === "EDQUOT";
}

export interface CredentialsWriteContext {
  noSpace: boolean;
  saved: boolean;
  commitError: unknown;
  readonly releaseReserve: () => Promise<boolean>;
}

// Async-local so concurrent stores and lock waiters cannot release each other's
// reserves or attribute another operation's save to their pressure signal.
const credentialsWrites = new AsyncLocalStorage<
  CredentialsWriteContext | undefined
>();

export function withCredentialsWrites<T>(
  context: CredentialsWriteContext | undefined,
  work: () => Promise<T>,
): Promise<T> {
  return credentialsWrites.run(context, work);
}

export async function credentialsWrite<T>(write: () => Promise<T>): Promise<T> {
  const context = credentialsWrites.getStore();
  while (true) {
    try {
      return await write();
    } catch (err) {
      if (context === undefined || !isDiskFullError(err)) throw err;
      context.noSpace = true;
      if (!(await context.releaseReserve())) throw err;
    }
  }
}

export function recordCredentialsSave(): void {
  const context = credentialsWrites.getStore();
  if (context !== undefined) {
    context.saved = true;
    context.commitError = null;
  }
}

export function recordCredentialsCommitFailure(error: unknown): void {
  const context = credentialsWrites.getStore();
  if (context !== undefined) context.commitError = error;
}

// Escalating mtime bumps for the set-and-verify below. A coarse-granularity
// filesystem (HFS+ 1s, some FAT 2s) truncates a sub-second-newer mtime back to
// the same tick, which the host's mtime-equality owner cache would read as
// "unchanged". Each step forces the next whole-second boundaries until the
// observed mtime is provably above the floor.
const MTIME_BUMP_STEPS_MS = [1000, 2000, 4000, 8000, 16000] as const;

/** The file's mtime in ms, or `0` when it is absent (ENOENT). */
export async function fileMtimeMsOrZero(path: string): Promise<number> {
  try {
    return (await stat(path)).mtimeMs;
  } catch (err) {
    if (errorCode(err) === "ENOENT") return 0;
    throw err;
  }
}

/**
 * Ensures `path`'s mtime is strictly greater than `floorMs`, re-bumping across
 * coarse-filesystem granularity, and returns the landed mtime. Shared by the
 * write primitive (post-rename verify) and WAL recovery (replaying an
 * interrupted write's mtime guarantee), so both enforce it identically.
 */
export async function bumpMtimeAbove(
  path: string,
  floorMs: number,
): Promise<number> {
  for (const step of MTIME_BUMP_STEPS_MS) {
    const observed = (await stat(path)).mtimeMs;
    if (observed > floorMs) return observed;
    const bumped = new Date(floorMs + step);
    await credentialsWrite(() => utimes(path, bumped, bumped));
  }
  return (await stat(path)).mtimeMs;
}

// Windows filesystem filters (antivirus/indexers) can briefly hold a
// newly-written file open, so a `rename` over it fails transiently with
// EACCES/EBUSY/EPERM. Node's `rename` has no retry; a bounded one belongs at
// this persistence boundary. POSIX and non-transient failures surface at once.
const WINDOWS_RENAME_RETRY_DELAYS_MS = [10, 25, 50, 100, 200] as const;
const TRANSIENT_WINDOWS_RENAME_ERROR_CODES: ReadonlySet<string> = new Set([
  "EACCES",
  "EBUSY",
  "EPERM",
]);

/**
 * How long to wait before retry `retryIndex` of a rename that failed with
 * `error`, or `null` when it must surface now: off win32, on a non-transient
 * code, or once the bounded schedule is spent. The one policy every retrying
 * rename shares, so a loop that must re-check a precondition between
 * attempts (the cross-process lock's liveness rewrite) retries exactly as
 * {@link renameWithWindowsRetry} does.
 */
export function windowsRenameRetryDelayMs(
  error: unknown,
  retryIndex: number,
): number | null {
  if (process.platform !== "win32") return null;
  const code = errorCode(error);
  if (code === null || !TRANSIENT_WINDOWS_RENAME_ERROR_CODES.has(code)) {
    return null;
  }
  return WINDOWS_RENAME_RETRY_DELAYS_MS[retryIndex] ?? null;
}

export async function renameWithWindowsRetry(
  source: string,
  target: string,
  retryIndex: number,
): Promise<void> {
  return renameWithWindowsRetryChecked(source, target, retryIndex, null);
}

/** Recheck cancellation or other preconditions immediately before each attempt. */
export async function renameWithWindowsRetryChecked(
  source: string,
  target: string,
  retryIndex: number,
  beforeAttempt: (() => void) | null,
): Promise<void> {
  try {
    await credentialsWrite(() => {
      // A cancellation or deadline may have arrived during the retry delay.
      beforeAttempt?.();
      return rename(source, target);
    });
  } catch (err) {
    const retryDelay = windowsRenameRetryDelayMs(err, retryIndex);
    if (retryDelay === null) throw err;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, retryDelay);
    });
    await renameWithWindowsRetryChecked(
      source,
      target,
      retryIndex + 1,
      beforeAttempt,
    );
  }
}

/**
 * Atomically writes `value` as pretty JSON: a per-write unique temp (so
 * concurrent writers never share a temp and clobber each other's staging), then
 * an atomic rename into place. The temp is removed if the write or rename
 * fails. `mode` sets the file permission bits on the temp.
 */
export async function writeJsonFileAtomic(
  path: string,
  value: unknown,
  mode: number,
): Promise<void> {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await credentialsWrite(() =>
      writeFile(tmp, JSON.stringify(value, null, 2) + "\n", {
        encoding: "utf8",
        mode,
        flush: true,
      }),
    );
    await renameWithWindowsRetry(tmp, path, 0);
  } catch (err) {
    await credentialsWrite(() => rm(tmp, { force: true }));
    throw err;
  }
}
