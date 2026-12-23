import type { Environment } from "../runner/environment";
import { stat, writeFile } from "node:fs/promises";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import { cliLockPath, ensureCliInstallHomeDir } from "./paths";
import {
  acquireLock,
  EMPTY_LOCK_GRACE_MS,
  probeLockBreakArbitration,
  probeLockFileAgeMs,
  readLockHolder,
  verifyLockHolderLiveness,
  withLock,
  type AcquireLockOptions,
  type LockBreakArbitrationProbe,
  type LockHandle,
  type LockMetadata,
  type WithLockOutcome,
} from "@traycer-clients/shared/host-lock/cross-process-lock";
import type { ProcessIdentityVerdict } from "@traycer-clients/shared/host-lock/process-identity";

// Re-exported for existing callers (`host/busy-check.ts`, service
// controllers, doctor) - the liveness probe lives in
// `@traycer-clients/shared/host-lock/process-identity` alongside the
// start-time/identity logic it shares with the owner-tokened temp sweep,
// but this stays the canonical CLI import path for plain liveness checks.
export { isProcessAlive } from "./process-identity";

// Cross-process lock for CLI mutations (host install/update/uninstall,
// CLI self-upgrade promotion, manifest mutations). The lock-file protocol
// itself - open with O_CREAT|O_EXCL, holder identity, only-positive-
// evidence breaking, the `.break` arbitration sub-lock - lives in
// `@traycer-clients/shared/host-lock/cross-process-lock` (Host Update
// Layer Redesign Tech Plan, "cli-lock" rule 3: desktop main implements the
// IDENTICAL protocol around its own SMAppService critical sections, so the
// mechanics are singular and both sides consume the same module). This
// file is the CLI's thin wrapper: it resolves the environment-scoped lock
// path and converts the shared module's discriminated "busy" outcome into
// this package's `CliError` throwing convention.
//
// Lock files are per-environment - there is no reason a dev-slot and a
// prod-slot CLI mutation should serialise against each other, since they
// touch disjoint directories.

export type CliLockMetadata = LockMetadata;
export type CliLockHandle = LockHandle;

export interface AcquireCliLockOptions {
  readonly environment: Environment;
  // What this lock holder is doing - written into the lock file for
  // observability ("install-host", "uninstall-host", etc.).
  readonly reason: string;
  // Max time to wait for the lock to free up. 0 → fail immediately on
  // contention. Defaults are *not* used here per project style; callers
  // must decide.
  readonly waitMs: number;
  // Poll interval while waiting. The runtime clamps below to a sane min.
  readonly pollIntervalMs: number;
}

function lockBusyError(path: string, holder: LockMetadata | null): Error {
  return cliError({
    code: CLI_ERROR_CODES.CLI_LOCK_BUSY,
    message:
      holder === null
        ? `another traycer CLI mutation is in progress (lock=${path})`
        : `another traycer CLI mutation is in progress (lock=${path}, holder.pid=${holder.pid}, reason=${holder.reason}, since=${holder.startedAt})`,
    details: {
      lockPath: path,
      holder,
    },
    exitCode: 75, // EX_TEMPFAIL - caller may retry
  });
}

export async function acquireCliLock(
  opts: AcquireCliLockOptions,
): Promise<CliLockHandle> {
  await ensureCliInstallHomeDir(opts.environment);
  const path = cliLockPath(opts.environment);
  const outcome = await acquireLock({
    lockPath: path,
    reason: opts.reason,
    waitMs: opts.waitMs,
    pollIntervalMs: opts.pollIntervalMs,
  });
  if (outcome.kind === "busy") {
    throw lockBusyError(path, outcome.holder);
  }
  return outcome.handle;
}

export interface AcquireCliLockAtPathTestOptions {
  readonly reason: string;
  readonly waitMs: number;
  readonly pollIntervalMs: number;
}

// Test-only entry point that contends for a lock at an ARBITRARY path,
// bypassing `cliLockPath`'s real `~/.traycer` resolution entirely. The
// caller is responsible for ensuring the parent directory already exists
// (a real `acquireCliLock` call does this via `ensureCliInstallHomeDir`; a
// test sandbox typically already has one from `mkdtemp`). Production code
// never calls this.
export async function __acquireCliLockAtPathForTest(
  path: string,
  opts: AcquireCliLockAtPathTestOptions,
): Promise<CliLockHandle> {
  const lockOpts: AcquireLockOptions = {
    lockPath: path,
    reason: opts.reason,
    waitMs: opts.waitMs,
    pollIntervalMs: opts.pollIntervalMs,
  };
  const outcome = await acquireLock(lockOpts);
  if (outcome.kind === "busy") {
    throw lockBusyError(path, outcome.holder);
  }
  return outcome.handle;
}

// `withCliLock(opts, fn)` - acquire, run fn, release in finally. Catches
// nothing on the inner function; the lock is released either way.
export interface CliScopedFileLockOptions {
  /** The lock file, beside the file it guards. */
  readonly lockPath: string;
  readonly reason: string;
  readonly waitMs: number;
  readonly pollIntervalMs: number;
}

/**
 * A short cross-process lock at an explicit path, for a CLI writer that
 * guards ONE file rather than the install (`host/update-progress-marker.ts`
 * guards the progress marker's conditional writes with it). Same protocol as
 * the CLI lock - O_EXCL create, holder identity, a dead holder broken by
 * liveness - through this facade so the shared protocol keeps a single CLI
 * importer (`clients/shared/__tests__/host-update-contender-architecture`).
 * Never throws on contention: the outcome says `busy`, and the caller
 * decides what a write it could not make means.
 */
export async function withCliScopedFileLock<T>(
  opts: CliScopedFileLockOptions,
  fn: () => Promise<T>,
): Promise<WithLockOutcome<T>> {
  return withLock(
    {
      lockPath: opts.lockPath,
      reason: opts.reason,
      waitMs: opts.waitMs,
      pollIntervalMs: opts.pollIntervalMs,
    },
    () => fn(),
  );
}

const RELEASE_MARKER_POLL_MS = 20;
const RELEASE_MARKER_MAX_WAIT_MS = 30_000;

async function waitForReleaseMarker(path: string): Promise<void> {
  const deadline = Date.now() + RELEASE_MARKER_MAX_WAIT_MS;
  while (Date.now() < deadline) {
    const exists = await stat(path)
      .then(() => true)
      .catch(() => false);
    if (exists) return;
    await new Promise((resolve) => setTimeout(resolve, RELEASE_MARKER_POLL_MS));
  }
  throw new Error(`timed out waiting for the lock release marker ${path}`);
}

export async function withCliLock<T>(
  opts: AcquireCliLockOptions,
  fn: (handle: CliLockHandle) => Promise<T>,
): Promise<T> {
  await ensureCliInstallHomeDir(opts.environment);
  const path = cliLockPath(opts.environment);
  const outcome = await withLock(
    {
      lockPath: path,
      reason: opts.reason,
      waitMs: opts.waitMs,
      pollIntervalMs: opts.pollIntervalMs,
    },
    async (handle) => {
      // Test-only process boundary: the desktop lock integration test needs
      // to distinguish a spawned CLI from one which has actually acquired
      // this shared lock, and to keep it held until that test has seen
      // Desktop waiting on it. Production never sets these variables.
      const acquiredMarker = process.env.TRAYCER_CLI_LOCK_ACQUIRED_MARKER;
      if (acquiredMarker !== undefined) {
        await writeFile(acquiredMarker, "");
      }
      const releaseMarker = process.env.TRAYCER_CLI_LOCK_RELEASE_MARKER;
      if (releaseMarker !== undefined) {
        await waitForReleaseMarker(releaseMarker);
      }
      return fn(handle);
    },
  );
  if (outcome.kind === "busy") {
    throw lockBusyError(path, outcome.holder);
  }
  return outcome.result;
}

/**
 * What a READER can establish about a scoped lock file without contending
 * for it. `absent` is the only arm that proves nobody holds the lock;
 * `unparseable` is an empty or corrupt file, which a holder still inside
 * its create-then-write gap also produces; `read-error` proves nothing. A
 * `held` arm carries the holder's own liveness verdict (`alive-same` /
 * `alive-different` / `dead` / `indeterminate`) from the same identity
 * check the acquisition path breaks stale holders with.
 */
export type CliScopedFileLockProbe =
  | { readonly kind: "absent" }
  | {
      readonly kind: "held";
      readonly holder: LockMetadata;
      readonly liveness: ProcessIdentityVerdict;
    }
  | { readonly kind: "unparseable" }
  | { readonly kind: "read-error" };

/**
 * Read-only probe of a scoped lock file (`host doctor` reports a wedged
 * progress-marker lock with it). Never acquires, never breaks, never writes:
 * a diagnostic that took the lock to see who holds it would itself be one
 * more holder. Through this facade for the same reason as the writer above -
 * the shared protocol keeps a single CLI importer.
 */
export async function probeCliScopedFileLock(
  lockPath: string,
): Promise<CliScopedFileLockProbe> {
  const probe = await readLockHolder(lockPath);
  if (probe.kind !== "held") return probe;
  return {
    kind: "held",
    holder: probe.holder,
    liveness: verifyLockHolderLiveness(probe.holder),
  };
}

export type CliScopedFileLockArbitration = LockBreakArbitrationProbe;

/**
 * Read-only probe of the break-arbitration file behind a scoped lock: whether
 * a stale lock at `lockPath` can actually be broken by the next acquisition,
 * or is wedged behind a breaker that is alive, unverifiable, or dated in the
 * future. Same facade rule as above.
 */
export async function probeCliScopedFileLockArbitration(
  lockPath: string,
): Promise<CliScopedFileLockArbitration> {
  return probeLockBreakArbitration(lockPath);
}

/** The lock file's age by mtime (`null` when it cannot be stat'd). */
export async function cliScopedFileLockAgeMs(
  lockPath: string,
): Promise<number | null> {
  return probeLockFileAgeMs(lockPath);
}

/**
 * How old an empty or corrupt scoped lock file must be before an acquisition
 * age-breaks it (a holder mid-creation writes its metadata within
 * milliseconds; anything older has no live owner).
 */
export const CLI_SCOPED_FILE_LOCK_EMPTY_GRACE_MS: number = EMPTY_LOCK_GRACE_MS;
