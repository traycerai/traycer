import {
  DESKTOP_STATE_FAULT_LOG_EVERY,
  loggableError,
} from "@traycer-clients/shared/platform/desktop-state-fault";
import { sameSignInSession } from "@traycer-clients/shared/auth/jwt-exp";
import { mkdirSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import type {
  AccountCredentialDeletion,
  CredentialsMigrationOutcome,
  StoredAuthTokens,
  StoredCredentials,
  StoredCredentialsIdentity,
  TokenRotateResult,
  TokenStoreChange,
  SignInSaveResult,
} from "@traycer-clients/shared/platform/runner-host";
import {
  refreshOnceAbortable,
  validateAuthTokenIdentityAccessOnceAbortable,
} from "@traycer-clients/shared/auth/auth-validation";
import type { Environment } from "@traycer/protocol/config/paths";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import {
  createCredentialsMutationStore,
  type CredentialsStoreObservation,
  type DiskPressure,
  type ObservableCredentialsMutationStore,
  type RemovedAccountCredentials,
  type SignInFileChange,
} from "@traycer/protocol/config/credentials-mutation";
import { isDiskFullSignInError } from "@traycer-clients/shared/auth/sign-in-storage";
import { resolveWatchPath } from "@traycer-clients/shared/platform/watch-path";
import {
  credentialAccountHash,
  readSidecar,
  runInitGate,
  type CredentialRetirementHistory,
} from "@traycer/protocol/config/credentials-wal";
import { credentialsRetirementsPath } from "@traycer/protocol/config/credentials-retirements";
import { isCredentialsReserveComplete } from "@traycer/protocol/config/credentials-reserve";
import { bearerFingerprint } from "./bearer-fingerprint";
import { runLegacyCredentialsMigration } from "./credentials-migration";
import { describeLogError, log } from "../app/logger";

/**
 * Main-process owner of the single machine-local credentials file
 * (`~/.traycer/cli/<env>/credentials`), the store half of the credentials-file
 * token-store tech plan (§3 + §4). It wraps the cross-process mutation store
 * (§2) — lock + WAL + typed outcomes — and injects the one-shot abortable
 * refresh, so every token *spend* runs inside the file lock, immediately
 * followed by its commit. The renderer reaches this through the token-store
 * IPC channels; the host reads the same file independently to pin its owner
 * gate.
 *
 * The path is ENV-scoped (never slot-scoped): all `make dev-desktop` slots and
 * the CLI share one file per environment, which is the whole point — sign in
 * once, signed in everywhere. The file carries no authn URL: every refresh and
 * probe targets THIS process's configured `authnBaseUrl` (baked, with the
 * dev-slot env override), so a pair written by one dev slot stays refreshable
 * from every other slot instead of chasing the writer's (possibly dead) port.
 *
 * §4 owns the file watcher: directory watch + basename filter, debounced
 * revisioned `TokenStoreChange` fan-out (external writes AND self-writes).
 * Reconciliation can settle retirement evidence. It never changes or spends
 * the credential, so self-write echoes re-read the same session.
 */
/**
 * The directory-watch factory `installWatcher` uses. Injected because the
 * failure the self-healing reinstall exists for - an FSEvents stream error
 * AFTER a successful install - cannot be provoked through the real fs in a
 * test, and module-mocking node builtins does not reach transitive imports
 * under vitest. `undefined` -> the real `node:fs` `watch`.
 */
export type WatchImpl = (
  dir: string,
  listener: (event: string, filename: string | Buffer | null) => void,
) => FSWatcher;

export interface FileTokenStoreOptions {
  readonly environment: Environment;
  readonly authnBaseUrl: string;
  readonly watchImpl: WatchImpl | undefined;
}

type ChangeListener = (change: TokenStoreChange) => void;

type RemovalListener = (removed: RemovedAccountCredentials) => void;
type DiscardListener = (removed: RemovedAccountCredentials) => void;

// Lock hold time includes at most one bounded in-lock refresh (~10s, see
// `refreshOnceAbortable`); a competing mutation (e.g. a sign-out click) must be
// able to wait that out rather than fail, so the wait budget sits just above it.
const LOCK_WAIT_MS = 12_000;
// Bound ownership left by windows that close before their attempt settles.
const MAX_PENDING_SIGN_INS = 64;
const LOCK_POLL_INTERVAL_MS = 50;
// Backoff before a background retry of an outstanding commit-failed continuation.
const CONTINUATION_RETRY_MS = 1_000;
// Bounded so a live lock holder can never block startup: the gate is a
// best-effort head start on WAL recovery; each mutation still self-recovers at
// its own lock acquisition.
const INIT_GATE_WAIT_MS = 2_000;
// Collapse FS event bursts (rename + rename of .tmp, multi-process writers) to
// one revisioned emit.
const WATCHER_DEBOUNCE_MS = 50;
// Reinstall backoff after a watcher error or a failed install. A dead watcher
// leaves this slot permanently blind to sibling rotations (no reconcile, no
// adoption), so it is retried forever rather than given up on.
const WATCHER_REINSTALL_INITIAL_MS = 1_000;
const WATCHER_REINSTALL_MAX_MS = 30_000;
// A watcher that survived this long was healthy: its NEXT failure starts a
// fresh backoff. Anything shorter is the same incident still failing - the
// delay keeps doubling. (Resetting on mere construction success would pin an
// install-ok/error-later FSEvents loop at the initial delay forever.)
const WATCHER_STABILITY_MS = 30_000;

// A watch event can be the last notice of a logout. Retry an unresolved
// read on backoff, including the catch-up after a watcher reinstall.
const WATCH_READ_RETRY_INITIAL_MS = 1_000;
const WATCH_READ_RETRY_MAX_MS = 30_000;
// §6 migration: overall abort deadline threaded through the probes, lock waits,
// and the in-lock refresh. Set above one healthy probe + one refresh timeout
// (~10s each is the inner bound) so a slow-but-alive rotate finishes on its own
// network timeout instead of being cut into the post-dispatch response-loss
// window; a truly black-hole network trips it → `retryable`, and start()
// proceeds against F.
const MIGRATION_DEADLINE_MS = 15_000;
// Bounded re-entry for superseded / mid-flight state changes (§6).
const MIGRATION_MAX_ATTEMPTS = 3;

export class FileTokenStore {
  private readonly store: ObservableCredentialsMutationStore;
  private readonly authnBaseUrl: string;
  private readonly credentialsPath: string;
  private readonly credentialsDir: string;
  private readonly credentialsBasename: string;
  private readonly listeners = new Set<ChangeListener>();
  private readonly removalListeners = new Set<RemovalListener>();
  private readonly absenceListeners = new Set<DiscardListener>();
  private readonly retirementListeners = new Set<
    (history: CredentialRetirementHistory | null) => void
  >();
  private readonly discardListeners = new Set<DiscardListener>();
  // In-process serialization of the owning-store mutations. The file lock is the
  // real cross-process guarantee (§3); this just keeps a single main process
  // from racing two of its own mutations onto the same lock.
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;
  // Bounded store-init recovery (WAL finish/rollback). `get()` awaits this so a
  // cold-start rehydration never observes a mid-sign-out ghost credential that
  // recovery is about to delete. Mutations still self-recover at lock acquisition.
  private readonly recoveryGate: Promise<void>;
  // Monotonic emit counter for TokenStoreChange (dedup / WindowsBridge fence).
  private revision = 0;
  private nextObservation = 0;
  private latestObservation = 0;
  private latestRetirementObservation = 0;
  private fileIdentity: RemovedAccountCredentials | null = null;
  // Another save can supersede the rollback pair while the original window
  // still has an outstanding cancellation for its own saved bearer. Keyed by
  // the bearer's fingerprint, so no superseded bearer is held.
  private readonly signInOwners = new Map<string, StoredCredentialsIdentity>();
  private lastSignIn: SignInFileChange | null = null;
  private signInStorageLow = false;
  private diskPressureRevision = 0;
  private readonly storagePressureListeners = new Set<(low: boolean) => void>();
  private watcher: FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private credentialsChangePending = false;
  private watcherReinstallTimer: NodeJS.Timeout | null = null;
  private watcherReinstallDelayMs: number = WATCHER_REINSTALL_INITIAL_MS;
  private watcherFailures = 0;
  private watcherStabilityTimer: NodeJS.Timeout | null = null;
  private watcherInstalledAtMs = 0;
  private watchReadPending: "credential" | "retirement" | null = null;
  private watchReadFailures = 0;
  private watchReadRetryTimer: NodeJS.Timeout | null = null;
  private watchReadRetryDelayMs: number = WATCH_READ_RETRY_INITIAL_MS;
  // §6 single-flight: every window reads the same shared localStorage pair, so
  // the first migration call drives it and all concurrent/later calls adopt the
  // same result (retained for the process lifetime; a `retryable` outcome
  // re-migrates on the NEXT launch, which is a fresh process).
  private migrationInFlight: Promise<CredentialsMigrationOutcome> | null = null;
  private readonly watchImpl: WatchImpl;

  constructor(options: FileTokenStoreOptions) {
    this.authnBaseUrl = options.authnBaseUrl;
    this.watchImpl = options.watchImpl ?? watch;
    const credentialsPath = cliCredentialsPath(options.environment);
    this.credentialsPath = credentialsPath;
    this.credentialsDir = dirname(credentialsPath);
    this.credentialsBasename = basename(credentialsPath);
    const lockPath = `${credentialsPath}.lock`;
    const metaPath = `${credentialsPath}.meta.json`;
    this.store = createCredentialsMutationStore({
      onDiskPressure: (pressure) => this.applyDiskPressure(pressure),
      paths: { credentialsPath, metaPath, lockPath },
      refresh: (args) =>
        refreshOnceAbortable({
          ...args,
          authnBaseUrl: options.authnBaseUrl,
          clientKind: "desktop",
        }),
      lockWaitMs: LOCK_WAIT_MS,
      lockPollIntervalMs: LOCK_POLL_INTERVAL_MS,
      continuationRetryMs: CONTINUATION_RETRY_MS,
    });
    // Kick the gate immediately; do not block the constructor / IPC install.
    // The first `get()` (and every subsequent one — a settled promise is free)
    // awaits completion so the initial auth check reflects recovered state.
    this.recoveryGate = this.runRecoveryGate({
      credentialsPath,
      metaPath,
      lockPath,
    });
    // Watcher is independent of the recovery gate: watching the dir tolerates a
    // missing file, and must never block startup.
    this.installWatcher();
  }

  private async runRecoveryGate(paths: {
    readonly credentialsPath: string;
    readonly metaPath: string;
    readonly lockPath: string;
  }): Promise<void> {
    try {
      const result = await runInitGate({
        paths: {
          credentialsPath: paths.credentialsPath,
          metaPath: paths.metaPath,
        },
        lockPath: paths.lockPath,
        waitMs: INIT_GATE_WAIT_MS,
        pollIntervalMs: LOCK_POLL_INTERVAL_MS,
      });
      log.debug("[file-token-store] init recovery gate", { result });
    } catch (error) {
      log.warn("[file-token-store] init recovery gate failed", {
        error: describeLogError(error),
      });
    }
    try {
      // Drain any quarantined conditional deletes BEFORE the first read is
      // served: a pair whose delete was pending when the app died must be
      // removed — not rehydrated — on this launch. Reads suppress the pair
      // regardless; the drain (retried on the store's own cadence on
      // failure) is what actually completes the delete.
      //
      // Bounded like the init gate above, and for the same reason: an
      // unbounded drain waits out the store's full lock timeout, so a
      // contended lock delays the first credential read by that long. An
      // aborted acquisition comes back `lock-busy`, which returns false and
      // re-arms the store's own retry - and reads stay suppressed by the
      // quarantine record in the meantime, so nothing is served that
      // shouldn't be.
      const clean = await this.store.drainQuarantine(
        AbortSignal.timeout(INIT_GATE_WAIT_MS),
      );
      if (!clean) {
        log.warn(
          "[file-token-store] quarantined credential delete still pending",
        );
      }
    } catch (error) {
      log.warn("[file-token-store] quarantine drain failed at startup", {
        error: describeLogError(error),
      });
    }
  }

  /**
   * Directory watch + basename filter (same pattern as host-lifecycle pid
   * metadata watcher). More reliable than watching the file path itself, which
   * drops when the file is deleted and recreated.
   *
   * Self-healing: an FSEvents stream error (or a failed install) schedules a
   * backoff reinstall instead of leaving the store blind for the rest of the
   * process lifetime, and a successful REinstall emits a catch-up change so
   * anything written while the watch was down is reconciled immediately.
   */
  private installWatcher(): void {
    if (this.disposed || this.watcher !== null) {
      return;
    }
    try {
      mkdirSync(this.credentialsDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      this.holdWatcherFault(
        "[file-token-store] unable to ensure credentials dir for watch",
        error,
      );
      return;
    }
    try {
      const watcher = this.watchImpl(
        resolveWatchPath(this.credentialsDir),
        (_event, filename) => {
          if (filename === null) {
            this.scheduleWatchUpdate(true);
            return;
          }
          if (
            typeof filename === "string" &&
            (filename === this.credentialsBasename ||
              filename ===
                basename(credentialsRetirementsPath(this.credentialsPath)))
          ) {
            this.scheduleWatchUpdate(true);
          } else if (
            this.signInStorageLow &&
            typeof filename === "string" &&
            filename.startsWith(`${this.credentialsBasename}.reserve.`)
          ) {
            this.scheduleWatchUpdate(false);
          }
        },
      );
      watcher.on("error", (err) => {
        // Close + null the reference and schedule the reinstall. Without
        // this, an FSEvents stream-reset leaves the store blind for the rest
        // of the process lifetime (host-lifecycle pattern, now with recovery).
        if (this.watcher === watcher) {
          this.cancelWatcherStability();
          try {
            watcher.close();
          } catch {
            // An errored watcher may already be torn down; the reference drop
            // below is what matters.
          }
          this.watcher = null;
          // Backoff resets only after a STABLE run (see WATCHER_STABILITY_MS)
          // - construction success alone proves nothing about the stream.
          if (Date.now() - this.watcherInstalledAtMs >= WATCHER_STABILITY_MS) {
            this.watcherReinstallDelayMs = WATCHER_REINSTALL_INITIAL_MS;
          }
          this.holdWatcherFault(
            "[file-token-store] credentials watcher error",
            err,
          );
        }
      });
      this.watcher = watcher;
      this.watcherInstalledAtMs = Date.now();
      if (this.watcherFailures > 0) {
        // A watcher may construct successfully and lose its stream immediately.
        this.watcherStabilityTimer = setTimeout(() => {
          this.watcherStabilityTimer = null;
          this.watcherFailures = 0;
          log.info("[file-token-store] credentials watcher reinstalled");
        }, WATCHER_STABILITY_MS);
        // Changes while the watch was down have no event to redeliver.
        // Keep the catch-up pending until the file can be observed.
        this.watchReadPending = "credential";
        this.watchReadRetryDelayMs = WATCH_READ_RETRY_INITIAL_MS;
        this.scheduleWatchUpdate(true);
      }
    } catch (error) {
      this.holdWatcherFault(
        "[file-token-store] unable to install credentials watcher",
        error,
      );
    }
  }

  private cancelWatcherStability(): void {
    if (this.watcherStabilityTimer === null) return;
    clearTimeout(this.watcherStabilityTimer);
    this.watcherStabilityTimer = null;
  }

  private holdWatcherFault(message: string, error: unknown): void {
    const retries = this.watcherFailures;
    this.watcherFailures += 1;
    if (retries === 0) {
      log.warn(message, { error: loggableError(error) });
    } else if (retries % DESKTOP_STATE_FAULT_LOG_EVERY === 0) {
      log.warn("[file-token-store] credentials watcher still unavailable", {
        error: loggableError(error),
        retries,
      });
    }
    this.scheduleWatcherReinstall();
  }

  private scheduleWatcherReinstall(): void {
    if (this.disposed || this.watcherReinstallTimer !== null) {
      return;
    }
    const delayMs = this.watcherReinstallDelayMs;
    this.watcherReinstallDelayMs = Math.min(
      delayMs * 2,
      WATCHER_REINSTALL_MAX_MS,
    );
    this.watcherReinstallTimer = setTimeout(() => {
      this.watcherReinstallTimer = null;
      this.installWatcher();
    }, delayMs);
  }

  private scheduleWatchReadRetry(reason: "credential" | "retirement"): void {
    if (this.disposed) return;
    this.watchReadPending = reason;
    if (this.watchReadRetryTimer !== null) return;
    const delayMs = this.watchReadRetryDelayMs;
    this.watchReadRetryDelayMs = Math.min(delayMs * 2, WATCH_READ_RETRY_MAX_MS);
    this.watchReadRetryTimer = setTimeout(() => {
      this.watchReadRetryTimer = null;
      this.scheduleWatchUpdate(true);
    }, delayMs);
  }

  private scheduleWatchUpdate(credentialsChanged: boolean): void {
    if (this.disposed) {
      return;
    }
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.credentialsChangePending ||= credentialsChanged;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      const emitCredentials = this.credentialsChangePending;
      this.credentialsChangePending = false;
      void this.enqueue(() => this.emitWatchUpdate(emitCredentials));
    }, WATCHER_DEBOUNCE_MS);
  }

  private async emitWatchUpdate(emitCredentials: boolean): Promise<void> {
    if (this.disposed) {
      return;
    }
    if (this.signInStorageLow) {
      const pressureRevision = this.diskPressureRevision;
      const complete = await isCredentialsReserveComplete(this.credentialsPath);
      if (
        !this.disposed &&
        pressureRevision === this.diskPressureRevision &&
        complete
      ) {
        this.applyDiskPressure("clear");
      }
    }
    if (!emitCredentials || this.disposed) return;
    let observation: CredentialsStoreObservation;
    const revision = ++this.nextObservation;
    try {
      observation = await this.store.observe(this.fileIdentity?.token ?? null);
    } catch (error) {
      if (this.disposed) return;
      const retries = this.watchReadFailures;
      this.watchReadFailures += 1;
      if (retries === 0) {
        log.warn(
          "[file-token-store] credentials read after watch event failed",
          {
            error: loggableError(error),
          },
        );
      } else if (retries % DESKTOP_STATE_FAULT_LOG_EVERY === 0) {
        log.warn(
          "[file-token-store] credentials read after watch event still failing",
          {
            error: loggableError(error),
            retries,
          },
        );
      }
      this.scheduleWatchReadRetry("credential");
      return;
    }
    if (this.disposed) return;
    if (
      observation.kind === "unresolved-absence" ||
      (observation.kind === "unavailable" &&
        this.watchReadPending === "credential")
    ) {
      this.scheduleWatchReadRetry("credential");
      return;
    }
    if (observation.kind === "present" && observation.retirementReadDeferred) {
      this.scheduleWatchReadRetry("retirement");
      return;
    }
    if (
      observation.kind === "unavailable" &&
      this.watchReadPending === "retirement"
    ) {
      // Report the unavailable credential without losing the pending receipt read.
      this.scheduleWatchReadRetry("retirement");
    } else {
      if (this.watchReadFailures > 0) {
        this.watchReadFailures = 0;
        log.info("[file-token-store] credentials readable after watch event");
      }
      this.watchReadPending = null;
      this.watchReadRetryDelayMs = WATCH_READ_RETRY_INITIAL_MS;
      if (this.watchReadRetryTimer !== null) {
        clearTimeout(this.watchReadRetryTimer);
        this.watchReadRetryTimer = null;
      }
    }
    const previous = this.fileIdentity;
    const superseded =
      revision < this.latestObservation &&
      (observation.file?.token !== previous?.token ||
        observation.file?.user.id !== previous?.accountId);
    if (
      observation.kind !== "unavailable" &&
      this.rememberFile(observation.file, revision)
    ) {
      if (observation.kind === "absent" && previous !== null) {
        const receipt = observation.accountRetirement;
        if (receipt === undefined) {
          this.publishRemoval(previous);
        } else if (
          receipt.accountHash === credentialAccountHash(previous.accountId)
        ) {
          this.publishRemoval({ ...previous, accountRetirement: receipt });
        } else {
          // The empty file ends our auth view. The WAL names a different
          // retirement, which was delivered separately by hash.
          for (const listener of this.absenceListeners) listener(previous);
        }
      }
    }
    if (observation.kind !== "unavailable") {
      if (observation.retirementReadDeferred)
        this.scheduleWatchReadRetry("retirement");
      else if (!superseded || observation.retirementHistory !== undefined)
        this.publishAccountRetirements(observation.retirementHistory, revision);
    }
    if (superseded) return;
    const file = observation.served;
    this.revision += 1;
    const change: TokenStoreChange = {
      present: file !== null,
      userId: file?.user.id ?? null,
      revision: this.revision,
    };
    for (const listener of this.listeners) {
      listener(change);
    }
  }

  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    const run = this.queue.then(op, op);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Current credentials (with the store's process-local commit-failed overlay),
   * or `null` when signed out. Never locks. Awaits the bounded init recovery
   * gate first and suppresses a pending sign-out if recovery was deferred.
   * Rejects on a genuine I/O fault (EACCES, EIO, …);
   * the renderer maps that to a UI-only signed-out state and never a write.
   */
  get(): Promise<StoredCredentials | null> {
    return this.recoveryGate.then(async () => {
      const sidecar = await readSidecar(
        `${this.credentialsPath}.meta.json`,
      ).catch(() => null);
      if (
        sidecar?.kind === "present" &&
        sidecar.state.pending?.op === "signOut"
      )
        return null;
      const revision = ++this.nextObservation;
      const observation = await this.store.observe(null);
      if (
        observation.kind === "unavailable" ||
        observation.kind === "unresolved-absence"
      ) {
        throw new Error("credentials file is unavailable");
      }
      if (observation.kind === "present") {
        if (observation.retirementHistory === undefined) {
          // A previously unknown identity can be served without retirement
          // evidence. Older observations may still publish proved receipts.
          if (this.fileIdentity === null)
            this.rememberFile(observation.file, revision);
          if (!observation.retirementReadDeferred)
            this.publishAccountRetirements(undefined, revision);
        } else if (this.rememberFile(observation.file, revision)) {
          this.publishAccountRetirements(
            observation.retirementHistory,
            revision,
          );
        }
      }
      return observation.served;
    });
  }

  /** A saved sign-in can still roll back to its displaced pair. */
  getSettledSignIn(): Promise<StoredCredentials | null | undefined> {
    return this.enqueue(async () => {
      const stored = await this.get();
      return stored !== null && this.signInOwnerOf(stored.token) !== null
        ? undefined
        : stored;
    });
  }

  getSignInStorageLow(): boolean {
    return this.signInStorageLow;
  }

  subscribeSignInStorageLow(listener: (low: boolean) => void): () => void {
    this.storagePressureListeners.add(listener);
    return () => {
      this.storagePressureListeners.delete(listener);
    };
  }

  private applyDiskPressure(pressure: DiskPressure | null): void {
    if (pressure === null) return;
    this.diskPressureRevision += 1;
    const low = pressure === "low";
    if (this.signInStorageLow === low) return;
    this.signInStorageLow = low;
    for (const listener of this.storagePressureListeners) listener(low);
  }

  /**
   * Interactive create/replace — the device-flow sign-in. The renderer supplies
   * only the freshly-minted pair and the validated identity; this process stamps
   * `savedAt`. Reports disk-full explicitly across IPC; other persistent local
   * failures reject so the next launch cannot inherit a sign-in never saved.
   */
  signIn(
    tokens: StoredAuthTokens,
    identity: StoredCredentialsIdentity,
  ): Promise<SignInSaveResult> {
    return this.enqueue(async (): Promise<SignInSaveResult> => {
      const credentials: StoredCredentials = {
        token: tokens.token,
        refreshToken: tokens.refreshToken,
        savedAt: new Date().toISOString(),
        user: identity,
      };
      try {
        const result = await this.store.signInObserved(
          credentials,
          (change) => {
            const fingerprint = bearerFingerprint(change.saved.token);
            this.signInOwners.delete(fingerprint);
            this.signInOwners.set(fingerprint, change.saved.user);
            if (this.signInOwners.size > MAX_PENDING_SIGN_INS) {
              const oldest = this.signInOwners.keys().next();
              if (!oldest.done) this.signInOwners.delete(oldest.value);
            }
            const previous = this.lastSignIn;
            this.lastSignIn =
              change.displaced?.token === change.saved.token
                ? {
                    ...change,
                    displaced:
                      previous?.saved.token === change.saved.token
                        ? previous.displaced
                        : null,
                  }
                : change;
            const revision = ++this.nextObservation;
            this.rememberFile(change.saved, revision);
            this.publishAccountRetirements(change.retirementHistory, revision);
          },
        );
        this.applyDiskPressure(result.diskPressure);
        if (result.outcome === "disk-full") {
          this.applyDiskPressure("low");
          return "disk-full";
        }
        if (result.outcome !== "applied") {
          throw new Error(
            `credentials sign-in did not apply: ${result.outcome}`,
          );
        }
        return "saved";
      } catch (error) {
        if (!isDiskFullSignInError(error)) throw error;
        this.applyDiskPressure("low");
        return "disk-full";
      }
    });
  }

  /**
   * The locked adopt-or-refresh+commit. The refresh HTTP spend happens here, in
   * main, inside the file lock — so at most one process ever spends a given
   * refresh token. Returns the typed outcome + the pair the caller should act on.
   */
  rotate(expected: {
    readonly userId: string;
    readonly token: string;
  }): Promise<TokenRotateResult> {
    return this.enqueue(async () => {
      const result = await this.store.rotate({
        expectedUserId: expected.userId,
        expectedToken: expected.token,
        refreshTokenOverride: null,
        signal: null,
      });
      this.applyDiskPressure(
        result.outcome === "disk-full" ? "low" : result.diskPressure,
      );
      if (
        result.outcome === "applied" ||
        result.outcome === "superseded" ||
        result.outcome === "user-mismatch"
      ) {
        const previousToken = this.fileIdentity?.token;
        this.rememberFile(result.credentials, ++this.nextObservation);
        if (
          result.credentials !== null &&
          result.credentials.token !== previousToken
        ) {
          await this.reconcileAccountRetirements();
        }
      }
      return {
        diskPressure: result.diskPressure,
        outcome: result.outcome,
        pair: result.credentials,
        rejection: result.rejection,
      };
    });
  }

  /**
   * Sign-out delete. Reachable only from `AuthService.signOut()` / `traycer
   * logout` per the governing principle (only explicit user intent destroys the
   * shared file). Rejects if the delete cannot land, so a failed sign-out stays
   * signed in rather than falsely reporting success.
   */
  delete(expectedToken: string | null | undefined): Promise<"kept" | void> {
    return this.enqueue(async () => {
      const result = await this.removeAccount(null, null, expectedToken);
      if (result.kind === "kept") return "kept";
    });
  }

  /**
   * Conditional delete for a renderer undoing a superseded sign-in save. The
   * comparison and the delete run inside ONE locked mutation
   * (`signOutIfToken`), so a sibling window's sign-in — or an external CLI
   * writer — serializes wholly before the comparison (its pair is kept) or
   * wholly after the landed delete; the renderer never composes this from
   * `get()` + `delete()`. Rejects when the store cannot decide (lock-busy)
   * or the delete cannot land, so a still-durable stale pair is never
   * reported as cleaned up.
   */
  deleteIfToken(expectedToken: string): Promise<"deleted" | "kept"> {
    return this.enqueue(async () => {
      const result = await this.store.signOutIfTokenObserved(
        expectedToken,
        () => this.pendingSignInOwnership(expectedToken),
        (removed) => {
          // Fence older file reads before the matched unlink can become visible.
          this.latestObservation = ++this.nextObservation;
          this.publishDiscard(removed);
        },
      );
      this.applyDiskPressure(result.diskPressure);
      if (result.outcome === "deleted") return "deleted";
      if (result.outcome === "superseded") {
        const discarded = this.signInOwnerOf(expectedToken);
        if (discarded !== null && result.credentials?.token !== expectedToken)
          this.publishDiscard(discarded);
        if (result.credentials !== null) {
          this.rememberFile(result.credentials, ++this.nextObservation);
        }
        return "kept";
      }
      throw new Error(
        `conditional credentials delete did not land: ${result.outcome}`,
      );
    });
  }

  /**
   * Explicit sign-out of one account. The removed identity is the pair the
   * lock deleted, not the watcher's counter and not `read()`.
   */
  deleteIfAccount(
    accountId: string,
    expectedToken: string | null | undefined,
  ): Promise<AccountCredentialDeletion> {
    return this.enqueue(() =>
      this.removeAccount(accountId, null, expectedToken),
    );
  }

  cancelPendingSignIn(
    accountId: string,
    pendingToken: string,
  ): Promise<AccountCredentialDeletion> {
    return this.enqueue(() =>
      this.removeAccount(accountId, pendingToken, undefined),
    );
  }

  private async removeAccount(
    accountId: string | null,
    pendingToken: string | null,
    expectedToken: string | null | undefined,
  ): Promise<AccountCredentialDeletion> {
    const cancellation =
      pendingToken === null
        ? null
        : () => {
            const pending = this.pendingSignInOwnership(pendingToken);
            return pending.owner?.accountId === accountId
              ? pending
              : { owner: null, save: null };
          };
    const result = await this.store.signOutIfAccount({
      accountId,
      expectedToken,
      cancellation,
      signal: null,
      onRemoved: (removed) => {
        const revision = ++this.nextObservation;
        this.rememberFile(null, revision);
        this.latestRetirementObservation = revision;
        this.publishRemoval(removed);
      },
      onDiscarded: (removed) => this.publishDiscard(removed),
    });
    if (result.kind === "failed") {
      throw new Error("credentials sign-out did not land");
    }
    if (result.kind === "deleted") {
      if (cancellation !== null)
        this.rememberFile(null, ++this.nextObservation);
      return {
        kind: "deleted",
        accountId: result.accountId,
        token: result.token,
        refreshToken: result.refreshToken,
      };
    }
    if (result.kind === "kept" && result.credentials !== null) {
      this.rememberFile(result.credentials, ++this.nextObservation);
      const pending = this.lastSignIn;
      if (
        cancellation === null &&
        pending !== null &&
        pending.saved.token === result.credentials.token &&
        pending.displaced !== null &&
        expectedToken !== undefined &&
        pending.displaced.user.id === accountId &&
        sameSignInSession(expectedToken, pending.displaced.token)
      ) {
        return { ...result, blockedByPendingSignIn: true };
      }
    }
    return result;
  }

  onCredentialDiscarded(listener: DiscardListener): () => void {
    this.discardListeners.add(listener);
    return () => {
      this.discardListeners.delete(listener);
    };
  }

  async reconcileAccountRetirements(): Promise<void> {
    const revision = ++this.nextObservation;
    const history = await this.readAccountRetirements().catch(() => undefined);
    this.publishAccountRetirements(history, revision);
  }

  async readAccountRetirements(): Promise<CredentialRetirementHistory> {
    await this.recoveryGate;
    return this.store.readAccountRetirements(INIT_GATE_WAIT_MS);
  }

  onCredentialRemoved(listener: RemovalListener): () => void {
    this.removalListeners.add(listener);
    return () => {
      this.removalListeners.delete(listener);
    };
  }

  private publishAccountRetirements(
    history: CredentialRetirementHistory | undefined,
    revision: number,
  ): void {
    if (revision <= this.latestRetirementObservation || this.disposed) return;
    if (history !== undefined) this.latestRetirementObservation = revision;
    for (const listener of this.retirementListeners) listener(history ?? null);
  }

  onCredentialAbsent(listener: DiscardListener): () => void {
    this.absenceListeners.add(listener);
    return () => {
      this.absenceListeners.delete(listener);
    };
  }

  onAccountRetirements(
    listener: (history: CredentialRetirementHistory | null) => void,
  ): () => void {
    this.retirementListeners.add(listener);
    return () => {
      this.retirementListeners.delete(listener);
    };
  }

  private rememberFile(
    file: StoredCredentials | null,
    revision: number,
  ): boolean {
    if (revision <= this.latestObservation) return false;
    this.latestObservation = revision;
    this.fileIdentity = this.identityOf(file);
    return true;
  }

  private identityOf(
    file: StoredCredentials | null,
  ): RemovedAccountCredentials | null {
    return file === null
      ? null
      : {
          accountId: file.user.id,
          token: file.token,
          legacyEmail: file.user.email,
        };
  }

  private signInOwnerOf(token: string): RemovedAccountCredentials | null {
    const identity = this.signInOwners.get(bearerFingerprint(token));
    return identity === undefined
      ? null
      : { accountId: identity.id, token, legacyEmail: identity.email };
  }

  private pendingSignInOwnership(token: string) {
    const change = this.lastSignIn;
    return {
      owner: this.signInOwnerOf(token),
      save: change?.saved.token === token ? change : null,
    };
  }

  acceptVerifiedSignIn(
    token: string,
    accept: () => number | null,
  ): Promise<number | null> {
    // Only the final publication takes the mutation lane. Verification itself
    // can run while cancel or undo holds it.
    return this.enqueue(async () => {
      await this.recoveryGate;
      if (this.disposed || (await this.store.hasCredentialUndo(token)))
        return null;
      // A cancellation can land a displaced pair before the WAL finalizes.
      // A still-pending bearer must agree with the credential we can serve.
      if (
        this.signInOwners.has(bearerFingerprint(token)) &&
        (await this.store.read())?.token !== token
      )
        return null;
      const version = accept();
      if (version !== null) this.settleSignIn(token);
      return version;
    });
  }

  private settleSignIn(token: string): void {
    this.signInOwners.delete(bearerFingerprint(token));
    if (this.lastSignIn?.saved.token === token) this.lastSignIn = null;
  }

  private publishDiscard(removed: RemovedAccountCredentials): void {
    this.settleSignIn(removed.token);
    const change = this.lastSignIn;
    if (change?.displaced?.token === removed.token)
      this.lastSignIn = { ...change, displaced: null };
    for (const listener of this.discardListeners) listener(removed);
  }

  private publishRemoval(removed: RemovedAccountCredentials): void {
    if (removed.accountId.length === 0 || removed.token.length === 0) return;
    if (this.lastSignIn?.saved.user.id === removed.accountId)
      this.lastSignIn = null;
    for (const [fingerprint, owner] of this.signInOwners) {
      if (owner.id === removed.accountId) this.signInOwners.delete(fingerprint);
    }
    for (const listener of this.removalListeners) listener(removed);
  }

  /**
   * Change subscription. The owned watcher (§4) fires revisioned
   * `TokenStoreChange` events for external and self-writes; consumers re-read
   * the store (disk is the truth). Reconcile never writes/spends.
   */
  subscribe(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * One-time legacy→file credentials migration (§6). The renderer reads and
   * decrypts the legacy per-window localStorage token pair and hands it here;
   * this single-flights the reconcile across windows and NEVER deletes the file.
   * The caller wipes the legacy slots per `shouldWipeLegacyCredentials(outcome)`
   * and then runs its normal file rehydrate — the file, not this outcome,
   * establishes the resulting session.
   */
  migrateLegacyCredentials(
    legacy: StoredAuthTokens,
  ): Promise<CredentialsMigrationOutcome> {
    if (this.migrationInFlight === null) {
      const run = this.runMigration(legacy);
      this.migrationInFlight = run;
      // Re-arm on a TRANSIENT result so a later window (or a reconnect) re-runs
      // instead of re-serving a cached deadline/network miss for the process
      // lifetime — with F absent that would strand the user signed-out until an
      // app restart. Committed / terminal / commit-failed stay cached
      // (idempotent; commit-failed already has a background continuation). The
      // `=== run` guard only clears our own promise, never a newer migration.
      void run.then(
        (outcome) => {
          if (outcome === "retryable" && this.migrationInFlight === run) {
            this.migrationInFlight = null;
          }
        },
        () => {
          if (this.migrationInFlight === run) this.migrationInFlight = null;
        },
      );
    }
    return this.migrationInFlight;
  }

  private async runMigration(
    legacy: StoredAuthTokens,
  ): Promise<CredentialsMigrationOutcome> {
    // Settle any interrupted WAL mutation before classifying F (as `get()`
    // does), so migration never reads a mid-sign-out ghost credential.
    await this.recoveryGate;
    const outcome = await runLegacyCredentialsMigration({
      store: this.store,
      authnBaseUrl: this.authnBaseUrl,
      legacy: { token: legacy.token, refreshToken: legacy.refreshToken },
      probe: validateAuthTokenIdentityAccessOnceAbortable,
      signal: AbortSignal.timeout(MIGRATION_DEADLINE_MS),
      maxAttempts: MIGRATION_MAX_ATTEMPTS,
    });
    // Telemetry (§6): the outcome mix — especially the measured-rare
    // `identity-unknown` — is watched during rollout. Never logs tokens.
    log.info("[file-token-store] legacy credentials migration", { outcome });
    return outcome;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.cancelWatcherStability();
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcherReinstallTimer !== null) {
      clearTimeout(this.watcherReinstallTimer);
      this.watcherReinstallTimer = null;
    }
    if (this.watchReadRetryTimer !== null) {
      clearTimeout(this.watchReadRetryTimer);
      this.watchReadRetryTimer = null;
    }
    if (this.watcher !== null) {
      this.watcher.close();
      this.watcher = null;
    }
    this.store.dispose();
    this.listeners.clear();
    this.removalListeners.clear();
    this.absenceListeners.clear();
    this.retirementListeners.clear();
    this.discardListeners.clear();
    this.signInOwners.clear();
    this.lastSignIn = null;
    this.storagePressureListeners.clear();
  }
}
