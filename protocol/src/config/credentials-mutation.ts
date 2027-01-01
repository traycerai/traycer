import { isDiskFullError } from "./disk-full";
import { createHash, randomBytes } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import {
  inspectCredentialsFile,
  readCredentialsFile,
  type StoredCredentials,
} from "./credentials";
import {
  credentialsWrite,
  errorCode,
  withCredentialsWrites,
  type CredentialsWriteContext,
  fileMtimeMsOrZero,
  writeJsonFileAtomic,
} from "./credentials-fs";
import { CredentialsReserve } from "./credentials-reserve";
import {
  holderProvablyDead,
  ownPidStartFingerprintAsync,
  withCredentialsLock,
} from "./credentials-lock";
import {
  commitMutation,
  defaultSidecarState,
  digestCredentials,
  hasTombstone,
  readSidecar,
  recoverCredentialsCore,
  type CommitPaths,
  type SidecarReadResult,
  type SidecarState,
} from "./credentials-wal";

/**
 * The cross-process credentials mutation store (credentials-file token-store
 * tech plan, §2) - the stateful core shared by the desktop main process, the
 * CLI, and migration. It ties the lock, the WAL sidecar, and the file
 * primitives into the intents and typed outcomes the callers act on.
 *
 * Governing rule: **any operation that can spend a single-use refresh token runs
 * inside the lock, with every guard evaluated before the spend, immediately
 * followed by the commit** - so at most one process ever spends a given refresh
 * token. The HTTP refresh itself is injected (`RefreshFn`) so this module stays
 * dependency-light; the desktop/CLI supply the one-shot abortable helper.
 *
 * Every locked operation runs the same preamble under the lock: WAL recovery of
 * any interrupted mutation, then resolution of this process's own outstanding
 * commit-failed continuation (the R9 first-gate rule - a rotate that skipped
 * this would raw-CAS against its own spent base and adopt it back), then the
 * intent against the freshly-read state.
 */
export interface CredentialsMutationPaths {
  readonly credentialsPath: string;
  readonly metaPath: string;
  readonly lockPath: string;
}

/**
 * What a refresh rejection was ABOUT. Mirrors the shared
 * `AuthRefreshRejection`; see that declaration for the full rationale.
 *
 * Carried through this layer rather than collapsed at it, because the branch
 * that needs the distinction — whether the renderer keeps serving this
 * machine's own epics from disk — sits several layers above, and a status code
 * discarded here cannot be recovered there.
 */
export type RefreshRejection =
  | { readonly kind: "account" }
  | {
      readonly kind: "credential";
      readonly revocation: "user-epoch" | null;
    };

export type RefreshResult =
  | {
      readonly kind: "refreshed";
      readonly token: string;
      readonly refreshToken: string;
    }
  | {
      readonly kind: "rejected";
      readonly rejection: RefreshRejection;
      /** Only an explicit Sign-in verdict can suppress retries across restarts. */
      readonly needsReauth?: true;
    }
  | { readonly kind: "network-error" };

/**
 * Injected single-attempt refresh. Mirrors the shared `AuthTokenRefreshResult`
 * shape; never throws (every failure maps to a kind). The store calls it as the
 * last fallible-remote step under the lock, honoring the abort signal.
 *
 * The refresh ENDPOINT is deliberately absent from these args: the store knows
 * only the file, and the file carries no authn URL — the injected fn must close
 * over the caller's own configured authn base URL. That inversion is what keeps
 * a pair minted by one dev-desktop slot refreshable from every other slot (each
 * refreshes against its own live local authn), instead of every process chasing
 * whichever stack happened to sign in last.
 */
export type RefreshFn = (args: {
  readonly token: string;
  readonly refreshToken: string;
  readonly rotationCode: string;
  readonly signal: AbortSignal | null;
}) => Promise<RefreshResult>;

export type MutationOutcome =
  | "applied"
  | "superseded"
  | "deleted"
  | "user-mismatch"
  | "tombstoned"
  | "lock-busy"
  | "disk-full"
  | "spend-pending"
  // Two members rather than one `refresh-rejected`, so every consumer's
  // exhaustive switch is FORCED to decide which side of the
  // credential/account line it is on. A single member with the scope on a
  // sibling field would let a caller keep its old one-armed branch and
  // compile clean - which is how the collapse this replaces survived.
  | "refresh-rejected-credential"
  | "refresh-rejected-account"
  | "refresh-network"
  | "commit-failed";

export type DiskPressure = "low" | "clear";

/**
 * The typed result of a mutation. `credentials` carries:
 *   - `applied`       -> the newly-committed pair;
 *   - `superseded`    -> the file pair the caller should adopt instead
 *                        (explicit sign-out carries no pair);
 *   - `user-mismatch` -> the foreign file pair (for the reconcile worker);
 *   - `commit-failed` -> the minted pair the caller keeps active in memory;
 * and is `null` for `deleted`/`tombstoned`/`lock-busy`/`disk-full`/`spend-pending`/
 * `refresh-rejected-credential`/`refresh-rejected-account`/`refresh-network`.
 *
 * `spend-pending` is transient, exactly like `lock-busy`: a SIBLING process
 * spent the on-disk refresh token but has not landed the successor pair yet
 * (its local commit failed; its in-process continuation is retrying). Spending
 * the same base again would be a server-side reuse - with rotation-replay
 * controls live that reads as credential theft and can kill the whole refresh
 * family - so the intent defers instead. The caller retries later; by then the
 * sibling has landed (adopt via `superseded`) or its marker has aged out.
 */
export interface MutationResult extends MutationBodyResult {
  /** Null leaves the last pressure state unchanged; only a completed save clears it. */
  readonly diskPressure: DiskPressure | null;
}

interface MutationBodyResult {
  readonly outcome: MutationOutcome;
  readonly credentials: StoredCredentials | null;
  /**
   * WHAT a `refresh-rejected-*` outcome was about, carried rather than
   * collapsed: the outcome says which side of the credential/account line
   * the verdict fell on, this says whether a credential verdict was the
   * user's own "sign out everywhere" (`revocation: "user-epoch"`) - the
   * distinction the renderer's copy and an operator's log need, and one no
   * layer above here could recover from a string. `null` for every other
   * outcome.
   */
  readonly rejection: RefreshRejection | null;
}

/**
 * Ceiling for the quarantine drain's backoff. The drain has to complete
 * eventually - a pending conditional delete left undone means a dead
 * credential pair can be rehydrated on a later launch - so the growth stops
 * here rather than running away.
 */
const QUARANTINE_RETRY_MAX_MS = 30_000;
const WATCH_OBSERVATION_ATTEMPTS = 3;

export interface CredentialsMutationStoreOptions {
  /** Also reports saves landed by the background continuation. */
  readonly onDiskPressure: ((pressure: DiskPressure) => void) | null;
  readonly paths: CredentialsMutationPaths;
  readonly refresh: RefreshFn;
  readonly lockWaitMs: number;
  readonly lockPollIntervalMs: number;
  // Backoff before a background retry of an outstanding commit-failed
  // continuation. Injected for deterministic tests.
  readonly continuationRetryMs: number;
}

export interface CredentialsMutationStore {
  /**
   * Current credentials with a process-local overlay: while a commit-failed
   * continuation is outstanding, this process never sees its own spent base on
   * disk - it sees the minted pair it is still trying to land. Never locks.
   */
  read(): Promise<StoredCredentials | null>;
  /** Locked adopt-or-refresh+commit. `refreshTokenOverride` lets migration spend a candidate refresh token. */
  rotate(args: LoginRotation): Promise<MutationResult>;
  /**
   * Interactive create/replace; clears the tombstone. Unconditional except for
   * the refresh token: when `credentials.refreshToken` is blank AND
   * `preserveRefreshTokenIfBlank` is true, the on-disk refresh token (read
   * fresh under this same lock) is carried over instead of being clobbered to
   * "" - closing the TOCTOU a caller would otherwise have if it read the
   * current file before acquiring the lock to build `credentials`.
   */
  signIn(
    credentials: StoredCredentials,
    preserveRefreshTokenIfBlank: boolean,
    signal: AbortSignal | null,
  ): Promise<MutationResult>;
  /**
   * Delete under the lock and advance the tombstone. An expected token (or
   * null for an empty file) compares the captured state without quarantining
   * it. Undefined signs out whatever the file holds under the lock.
   */
  signOut(
    signal: AbortSignal | null,
    expectedToken: string | null | undefined,
  ): Promise<MutationResult>;
  /**
   * Conditional delete: removes the file ONLY if it still holds exactly
   * `expectedToken`, with the comparison and the delete inside the same
   * file-lock acquisition — a concurrent writer (another window's sign-in, an
   * external CLI) serializes wholly before the comparison (→ `superseded`,
   * its pair kept) or wholly after the landed delete; no interleave can make
   * a stale comparison govern the delete. `deleted` when removed;
   * `superseded` when the file was absent or held a different pair (kept).
   */
  signOutIfToken(
    expectedToken: string,
    signal: AbortSignal | null,
  ): Promise<MutationResult>;
  /**
   * Explicit sign-out of one account. Inside the lock: deletes when the file
   * holds `accountId` and matches the captured credential when supplied;
   * keeps a replacement. A pending cancellation only discards its own
   * bearer and never retires the account.
   */
  signOutIfAccount(
    options: AccountSignOutOptions,
  ): Promise<AccountSignOutResult>;
  /**
   * Completes any pending quarantined conditional deletes (see
   * {@link quarantinePath}): if the durable pair is quarantined, delete it;
   * residue digests whose pair is no longer durable are dropped. `true`
   * means the quarantine is empty afterwards. Run at startup before serving
   * reads, and retried on the store's own cadence after a failure.
   */
  drainQuarantine(signal: AbortSignal | null): Promise<boolean>;
  /** CAS'd merge of the `user` block only; tokens untouched. */
  updateProfile(args: {
    readonly expectedToken: string;
    readonly user: StoredCredentials["user"];
    readonly signal: AbortSignal | null;
  }): Promise<MutationResult>;
  /**
   * Migration first-write of a known pair (§6 step 4 continuation shape): guarded
   * by the file snapshot + tombstone/epoch, so a sign-out or newer state wins. On
   * commit-failure the pair is retained and retried under a fresh lock.
   */
  guardedSignIn(args: {
    readonly credentials: StoredCredentials;
    readonly expectedFile: StoredCredentials | null;
    readonly signal: AbortSignal | null;
  }): Promise<MutationResult>;
  /**
   * Migration first-write that must SPEND a candidate refresh token first (§6
   * step 4, F absent/invalid). Guards before the spend (tombstone / file
   * snapshot / spent-base marker - a sibling slot migrating the same legacy
   * pair defers with `spend-pending`), then spends `candidate.refreshToken`
   * under its own armed marker and commits the refreshed pair stamped with the
   * pre-validated `identity`. Either `refresh-rejected-*` → caller maps to
   * terminal-dead; commit failure arms the same first-write continuation
   * `guardedSignIn` uses, with the marker held until it lands or drops.
   */
  migrateFirstWrite(args: {
    readonly candidate: {
      readonly token: string;
      readonly refreshToken: string;
    };
    readonly identity: StoredCredentials["user"];
    readonly expectedFile: StoredCredentials | null;
    readonly signal: AbortSignal | null;
  }): Promise<MutationResult>;
  /** Whether a commit-failed continuation is outstanding (self-pending check). */
  hasPendingContinuation(): boolean;
  /** Stop the background continuation retry timer. */
  dispose(): void;
}

export interface CredentialsStoreObservation {
  readonly kind:
    | "absent"
    | "undo-absent"
    | "unresolved-absence"
    | "present"
    | "unavailable";
  readonly file: StoredCredentials | null;
  readonly served: StoredCredentials | null;
}

export interface SignInFileChange {
  readonly saved: StoredCredentials;
  readonly displaced: StoredCredentials | null;
}

interface CommittedLoginRotation {
  readonly expectedUserId: string;
  readonly expectedToken: string;
  readonly signal: AbortSignal | null;
}

interface LoginRotation extends CommittedLoginRotation {
  readonly refreshTokenOverride: string | null;
}

type LoginSource = "ordinary" | "committed";

export interface ObservableCredentialsMutationStore extends CredentialsMutationStore {
  /** Locked recovery authority. Never serves a pending or uncommitted pair. */
  readCommitted(signal: AbortSignal | null): Promise<StoredCredentials | null>;
  /** The callback runs under the same mutation lock as the committed read.
   * It must not call back into the store. */
  withCommittedLogin(
    visit: (file: StoredCredentials) => Promise<void>,
  ): Promise<void>;
  rotateCommitted(
    args: CommittedLoginRotation,
  ): Promise<StoredCredentials | null>;
  observe(precedingToken: string | null): Promise<CredentialsStoreObservation>;
  hasCredentialUndo(token: string): Promise<boolean>;
  signOutIfTokenObserved(
    expectedToken: string,
    readPending: () => PendingSignInOwnership,
    onUndo: (removed: RemovedAccountCredentials) => void,
  ): Promise<MutationResult>;
  /** The save observer completes after commit, before this mutation unlocks. */
  signInObserved(
    credentials: StoredCredentials,
    onSaved: (change: SignInFileChange) => void | Promise<void>,
  ): Promise<MutationResult>;
}

interface PendingSignInOwnership {
  readonly owner: RemovedAccountCredentials | null;
  readonly save: SignInFileChange | null;
}

function ownsPendingCredential(
  pending: PendingSignInOwnership,
  file: StoredCredentials | null,
): boolean {
  const { owner, save } = pending;
  return (
    owner !== null &&
    file !== null &&
    file.user.id === owner.accountId &&
    file.token === owner.token &&
    (save === null || digestCredentials(file) === digestCredentials(save.saved))
  );
}

interface AccountSignOutOptions {
  readonly accountId: string | null;
  readonly expectedToken: string | null | undefined;
  readonly cancellation: (() => PendingSignInOwnership) | null;
  readonly signal: AbortSignal | null;
  readonly onRemoved: (removed: RemovedAccountCredentials) => void;
  readonly onDiscarded: (removed: RemovedAccountCredentials) => void;
}

export interface RemovedAccountCredentials {
  readonly accountId: string;
  readonly token: string;
  readonly legacyEmail: string;
}

/**
 * Explicit sign-out of one account, decided inside the file lock.
 * `failed` is a commit that did not land; the file is unchanged.
 */
export type AccountSignOutResult =
  | ({
      readonly kind: "deleted";
      /** The removed pair's refresh token: its server session is this one. */
      readonly refreshToken: string;
    } & RemovedAccountCredentials)
  | { readonly kind: "kept"; readonly credentials: StoredCredentials | null }
  | { readonly kind: "absent" }
  | { readonly kind: "failed" };

/** Thrown when the store cannot be trusted (malformed sidecar on an automatic mutation, or an I/O fault). Callers map it to store-unavailable. */
export class CredentialsStoreUnavailableError extends Error {
  readonly code: string | null;

  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.code = errorCode(cause);
    this.name = "CredentialsStoreUnavailableError";
  }
}

// Keep the commit-failed continuation process-local. Never persist it to disk.
// Interactive signIn and signOut surface the error instead.
type PendingContinuation =
  | {
      readonly kind: "pair";
      readonly expectedToken: string;
      readonly pair: StoredCredentials;
    }
  | {
      readonly kind: "firstWrite";
      readonly credentials: StoredCredentials;
      readonly expectedDigest: string | null;
      readonly tombstoneEpoch: number;
      /**
       * Access token keying the on-disk spent-base marker this continuation is
       * still guarding: the migration candidate whose refresh token was spent
       * (`migrateFirstWrite`), or `null` when nothing was spent
       * (`guardedSignIn`). Cleared with the continuation on land or drop.
       */
      readonly spentBaseToken: string | null;
    };

/**
 * The spent-base marker - the cross-PROCESS complement of the in-memory
 * commit-failed continuation. The continuation (below) is deliberately never
 * written to disk, so without a marker a SIBLING process reading a spent base
 * off disk would pass the CAS guard and spend the same refresh token a second
 * time - server-side reuse, which rotation-replay controls read as credential
 * theft (and can kill the whole refresh family).
 *
 * Lifecycle: armed under the lock IMMEDIATELY BEFORE the refresh spend (an
 * intent record, so a crash at ANY point between spend and commit still
 * leaves the base guarded), and cleared on every locally-settled outcome - a
 * landed commit, an explicit `rejected` (the base is dead anyway), a landed
 * or abandoned continuation, or a landed sign-in/sign-out. It deliberately
 * SURVIVES a `network-error` refresh: whether that request spent the base
 * server-side is unknowable, so siblings stay deferred while the owner (who
 * recognizes its own marker) retries.
 *
 * The record carries a sha256 digest of the base's access token, the owner's
 * pid + start-time fingerprint, and a random rotation code useful only together
 * with the spent token. The file stays mode 0600. It lives in its own file
 * (not a new `credentials.meta.json` key) because older builds' strict sidecar
 * parsers would read an unknown key as malformed and fail automatic mutations
 * closed; an extra sibling file is invisible to them.
 *
 * Unblocking mirrors the lock's holder-liveness rules exactly: a marker whose
 * owner is provably dead (pid gone, or start-time fingerprint mismatch) is
 * reclaimed immediately. `SPENT_BASE_MARKER_TTL_MS` then bounds EVERY other
 * hold - including one whose owner is positively confirmed alive. That is
 * deliberate, not an oversight: a live owner can stop retrying without ever
 * releasing its marker (`dispose()` drops the continuation retry timer and
 * leaves the file behind; a dropped continuation does the same), so a hold
 * that liveness alone could extend would block every sibling of a still-running
 * process forever - the permanent sticky signed-out this store exists to kill.
 * Reclaiming risks at most one server-side replay/reject of an already-spent
 * base - strictly better than both the unconditional sibling re-spend it
 * replaces and an unbounded wait on an owner that may never come back.
 *
 * A retry of the same base reuses its rotation code, regardless of the marker's
 * owner or age, so authn can return the stored successor after a lost reply or
 * failed save. The TTL bounds only a sibling's wait, never the code's lifetime.
 */
interface SpentBaseMarker {
  readonly spentTokenDigest: string;
  readonly rotationCode: string | null;
  readonly at: string;
  readonly ownerPid: number;
  readonly ownerFingerprint: string | null;
}

const SPENT_BASE_MARKER_TTL_MS = 60_000;

/**
 * Exported so tests assert against the path production actually writes. A test
 * that rebuilds this suffix locally keeps passing if the suffix ever changes -
 * every "the marker was cleared" assertion would then hold vacuously against a
 * path nothing ever wrote.
 */
export function spentBaseMarkerPath(credentialsPath: string): string {
  return `${credentialsPath}.pending-spend.json`;
}

/**
 * Sidecar recording token digests whose conditional delete has been REQUESTED
 * but has not provably landed (the quarantine). Written BEFORE the delete is
 * attempted, inside the same lock — so a crash, a failed commit, or a whole
 * app relaunch leaves the intent durable: no read serves a quarantined
 * credential, and a fresh store instance drains the delete before anything
 * can adopt the pair. Digests, never raw tokens.
 */
export function quarantinePath(credentialsPath: string): string {
  return `${credentialsPath}.quarantine.json`;
}

const TOKEN_DIGEST = /^[a-f0-9]{64}$/;

function digestToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Absent reads as empty. Malformed also reads as empty: the record is written
 * atomically BEFORE the delete attempt, so a torn/garbled file cannot hide a
 * still-pending delete — a genuinely pending one has a well-formed record. An
 * I/O fault propagates: the caller decides its fail direction.
 */
async function readQuarantinedDigests(qPath: string): Promise<Set<string>> {
  return (await readQuarantineRecord(qPath, "ordinary")) ?? new Set();
}

async function readQuarantineRecord(
  qPath: string,
  source: LoginSource,
): Promise<Set<string> | null> {
  let raw: string;
  try {
    raw = await readFile(qPath, "utf8");
  } catch (err) {
    if (errorCode(err) === "ENOENT") return new Set();
    throw err;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    const digests = (parsed as { tokenDigests?: unknown }).tokenDigests;
    if (Array.isArray(digests)) {
      if (
        source === "committed" &&
        digests.some(
          (entry) => typeof entry !== "string" || !TOKEN_DIGEST.test(entry),
        )
      )
        return null;
      return new Set(
        digests.filter((entry): entry is string => typeof entry === "string"),
      );
    }
  } catch {
    return null;
  }
  return null;
}

async function writeQuarantinedDigests(
  qPath: string,
  digests: ReadonlySet<string>,
): Promise<void> {
  if (digests.size === 0) {
    try {
      await credentialsWrite(() => unlink(qPath));
    } catch (err) {
      if (errorCode(err) !== "ENOENT") throw err;
    }
    return;
  }
  await writeJsonFileAtomic(qPath, { tokenDigests: [...digests] }, 0o600);
}

/**
 * Absent and malformed both read as "no marker": the marker is written BEFORE
 * the refresh spend, so a torn record (crash mid-write) proves the spend never
 * happened - there is nothing left to guard. An I/O fault (EACCES/EIO/...)
 * proves nothing about the marker's content, so it fails CLOSED - spending
 * past an unreadable marker could re-spend a sibling's in-flight base.
 */
async function readSpentBaseMarker(
  credentialsPath: string,
): Promise<SpentBaseMarker | null> {
  const marker = await readSpendRecord(credentialsPath, "ordinary");
  return marker === "malformed" ? null : marker;
}

async function readSpendRecord(
  credentialsPath: string,
  source: LoginSource,
): Promise<SpentBaseMarker | null | "malformed"> {
  let raw: string;
  try {
    raw = await readFile(spentBaseMarkerPath(credentialsPath), "utf8");
  } catch (err) {
    if (errorCode(err) === "ENOENT") return null;
    throw new CredentialsStoreUnavailableError(
      "spent-base marker is unreadable",
      err,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "malformed";
  }
  if (parsed === null || typeof parsed !== "object") return "malformed";
  const obj = parsed as Record<string, unknown>;
  if (
    typeof obj.spentTokenDigest !== "string" ||
    obj.spentTokenDigest.length === 0 ||
    (source === "committed" && !TOKEN_DIGEST.test(obj.spentTokenDigest)) ||
    typeof obj.at !== "string" ||
    typeof obj.ownerPid !== "number"
  ) {
    return "malformed";
  }
  return {
    spentTokenDigest: obj.spentTokenDigest,
    rotationCode:
      typeof obj.rotationCode === "string" &&
      /^[A-Za-z0-9_-]{43}$/.test(obj.rotationCode)
        ? obj.rotationCode
        : null,
    at: obj.at,
    ownerPid: obj.ownerPid,
    ownerFingerprint:
      typeof obj.ownerFingerprint === "string" ? obj.ownerFingerprint : null,
  };
}

function markerIsFresh(marker: SpentBaseMarker, nowMs: number): boolean {
  const atMs = Date.parse(marker.at);
  if (Number.isNaN(atMs)) return false;
  // Liveness dominates freshness: a future `at` (a backward clock step landed
  // between the owner's write and this read) clamps to age 0 - fully fresh -
  // rather than reading as stale. Stale would reclaim a marker whose owner may
  // be alive MID-SPEND and re-spend its base. The extra block a clamp can add
  // is bounded by the step size plus the TTL, and a dead owner is still
  // reclaimed immediately by the liveness probe regardless of age.
  return Math.max(0, nowMs - atMs) < SPENT_BASE_MARKER_TTL_MS;
}

/** This process armed the marker. A live pid is unique, so a pid match while
 *  we are running means us; the fingerprint only tightens the recycled-pid
 *  case (where a mismatch is ALSO caught by the provably-dead probe). */
async function isOwnSpentBaseMarker(marker: SpentBaseMarker): Promise<boolean> {
  if (marker.ownerPid !== process.pid) return false;
  const own = await ownPidStartFingerprintAsync();
  return (
    marker.ownerFingerprint === null ||
    own === null ||
    marker.ownerFingerprint === own
  );
}

/**
 * The lock's dead-holder takeover decision itself, applied to the marker -
 * asynchronous like it, since it runs inside long-lived processes.
 */
function markerOwnerProvablyDead(marker: SpentBaseMarker): Promise<boolean> {
  return holderProvablyDead(marker.ownerPid, marker.ownerFingerprint);
}

/**
 * Fail-closed arm, run BEFORE the spend. The marker lives beside the
 * credentials file, so a failed write here is the cheapest proof that the
 * post-spend credentials commit would likely fail too - which is exactly the
 * commit-failed double-spend window the marker exists to close. Refusing to
 * spend (a store-unavailable the caller retries) is strictly safer than
 * spending unguarded into a store that cannot record the spend.
 *
 * ATOMIC (temp + rename), and it overwrites in place rather than being
 * preceded by an unlink. Both matter for the same reason: a marker that is
 * momentarily absent or torn reads as "no marker", and a sibling that acquires
 * the lock in that state re-spends the base. An in-place truncating write
 * leaves a torn record if the process dies mid-write; an unlink-then-write
 * leaves NO record at all in the gap. The rename makes replacement a single
 * step - readers see either the old marker or the new one, never neither.
 */
async function writeSpentBaseMarker(
  credentialsPath: string,
  spentToken: string,
  previousMarker: SpentBaseMarker | null,
): Promise<string> {
  const spentTokenDigest = digestToken(spentToken);
  const rotationCode =
    (previousMarker?.spentTokenDigest === spentTokenDigest
      ? previousMarker.rotationCode
      : null) ?? randomBytes(32).toString("base64url");
  const marker: SpentBaseMarker = {
    spentTokenDigest,
    rotationCode,
    at: new Date().toISOString(),
    ownerPid: process.pid,
    ownerFingerprint: await ownPidStartFingerprintAsync(),
  };
  try {
    await writeJsonFileAtomic(
      spentBaseMarkerPath(credentialsPath),
      marker,
      0o600,
    );
  } catch (err) {
    throw new CredentialsStoreUnavailableError(
      "spent-base marker could not be armed",
      err,
    );
  }
  return rotationCode;
}

/** Best-effort, ENOENT-tolerant. */
async function clearSpentBaseMarker(credentialsPath: string): Promise<void> {
  try {
    await credentialsWrite(() => unlink(spentBaseMarkerPath(credentialsPath)));
  } catch {
    // absent or unremovable - either way liveness + TTL bound the damage
  }
}

export function createCredentialsMutationStore(
  options: CredentialsMutationStoreOptions,
): ObservableCredentialsMutationStore {
  const { paths, refresh } = options;
  const reserve = new CredentialsReserve(
    paths.credentialsPath,
    paths.lockPath,
    options.lockWaitMs,
    options.lockPollIntervalMs,
  );
  const commitPaths: CommitPaths = {
    credentialsPath: paths.credentialsPath,
    metaPath: paths.metaPath,
  };

  let pending: PendingContinuation | null = null;
  let retryTimer: NodeJS.Timeout | null = null;
  let quarantineRetryTimer: NodeJS.Timeout | null = null;
  /**
   * Consecutive failed drains, which is what the delay grows from. A drain
   * fails when the file is locked or the disk is refusing writes, and neither
   * clears any faster for being asked every `continuationRetryMs` forever -
   * an unattended app would spend the rest of its run retrying at a fixed
   * cadence. Reset the moment a drain comes back clean.
   */
  let quarantineRetryAttempts = 0;
  let disposed = false;
  const qPath = quarantinePath(paths.credentialsPath);

  async function withStoreWrites<T>(
    work: (context: CredentialsWriteContext) => Promise<T>,
  ): Promise<{ value: T; diskPressure: DiskPressure | null }> {
    reserve.begin();
    const context: CredentialsWriteContext = {
      noSpace: false,
      saved: false,
      commitError: null,
      releaseReserve: () => reserve.release(),
    };
    let diskPressure: DiskPressure | null = null;
    let value: T;
    try {
      value = await withCredentialsWrites(context, () => work(context));
    } finally {
      if (context.noSpace) diskPressure = "low";
      else if (context.saved) diskPressure = "clear";
      reserve.end(diskPressure !== "low");
      if (diskPressure !== null) {
        try {
          options.onDiskPressure?.(diskPressure);
        } catch {
          // A listener cannot undo a completed save or stop continuation retries.
        }
      }
    }
    return { value, diskPressure };
  }

  function quarantineRetryDelayMs(): number {
    // Doubling from the base, capped: the cap is what keeps a long-running
    // process still checking - the quarantined delete must eventually land, so
    // backing off without a ceiling would trade one problem for a worse one.
    return Math.min(
      QUARANTINE_RETRY_MAX_MS,
      options.continuationRetryMs * 2 ** quarantineRetryAttempts,
    );
  }

  function scheduleQuarantineRetry(): void {
    if (quarantineRetryTimer !== null || disposed) return;
    const delayMs = quarantineRetryDelayMs();
    quarantineRetryAttempts += 1;
    quarantineRetryTimer = setTimeout(() => {
      quarantineRetryTimer = null;
      void drainQuarantine(null).then(
        (clean) => {
          if (clean) {
            quarantineRetryAttempts = 0;
            return;
          }
          scheduleQuarantineRetry();
        },
        () => {
          scheduleQuarantineRetry();
        },
      );
    }, delayMs);
  }

  /**
   * Clear the spent-base marker ONLY if it still names `spentToken`'s digest.
   * Runs under the lock. Guarded so a process resolving a long-abandoned
   * continuation can never clobber a NEWER marker a sibling wrote for a later
   * base (that marker still protects a live pending spend).
   */
  async function clearOwnSpentBaseMarker(spentToken: string): Promise<void> {
    const marker = await readSpentBaseMarker(paths.credentialsPath);
    if (
      marker !== null &&
      marker.spentTokenDigest === digestToken(spentToken)
    ) {
      await clearSpentBaseMarker(paths.credentialsPath);
    }
  }

  async function loadState(interactive: boolean): Promise<SidecarState> {
    const read = await recoverCredentialsCore(
      commitPaths,
      await readSidecar(paths.metaPath),
    );
    if (read.kind === "missing") {
      return defaultSidecarState(
        await fileMtimeMsOrZero(paths.credentialsPath),
      );
    }
    if (read.kind === "malformed") {
      // Interactive intent may rebuild a corrupt sidecar; an automatic mutation
      // fails closed (§2) rather than mutate against an untrusted floor/tombstone.
      if (interactive) {
        return defaultSidecarState(
          await fileMtimeMsOrZero(paths.credentialsPath),
        );
      }
      throw new CredentialsStoreUnavailableError(
        "credentials sidecar is malformed",
        null,
      );
    }
    return read.state;
  }

  // Drive the outstanding commit-failed continuation to resolution. Runs under
  // the lock, as the FIRST gate of every locked operation, so a subsequent
  // intent proceeds against committed state instead of the spent base.
  async function resolveContinuationLocked(
    state: SidecarState,
  ): Promise<SidecarState> {
    const p = pending;
    if (p === null) return state;
    const file = await readCredentialsFile(paths.credentialsPath);

    if (p.kind === "pair") {
      // Sign-out won, a sibling rotated, or the account switched -> drop the
      // pending pair and defer to disk (adopt on the next read). The marker
      // for OUR spent base is released with it: the base it guarded is no
      // longer on disk, so there is nothing left to protect.
      if (
        file === null ||
        file.user.id !== p.pair.user.id ||
        file.token !== p.expectedToken
      ) {
        pending = null;
        await clearOwnSpentBaseMarker(p.expectedToken);
        return state;
      }
      const commit = await commitMutation({
        paths: commitPaths,
        op: "rotate",
        target: { kind: "write", credentials: p.pair },
        currentState: state,
      });
      if (commit.kind === "committed") {
        pending = null;
        await clearOwnSpentBaseMarker(p.expectedToken);
        return commit.state;
      }
      return state; // still failing -> keep pending, retry later
    }

    // firstWrite: a sign-out (committed or pending) or any newer state wins. The
    // snapshot guard is a full-file digest, not just the token, so a same-token
    // content change (e.g. a sibling profile merge) is also treated as newer.
    // Land or drop, the marker guarding a spent migration candidate (if any)
    // is released with the continuation - mirroring the pair branch above.
    const snapshotMatches =
      p.expectedDigest === null
        ? file === null
        : file !== null && digestCredentials(file) === p.expectedDigest;
    if (
      hasTombstone(state) ||
      state.epoch !== p.tombstoneEpoch ||
      !snapshotMatches
    ) {
      pending = null;
      if (p.spentBaseToken !== null) {
        await clearOwnSpentBaseMarker(p.spentBaseToken);
      }
      return state;
    }
    const commit = await commitMutation({
      paths: commitPaths,
      op: "signIn",
      target: { kind: "write", credentials: p.credentials },
      currentState: state,
    });
    if (commit.kind === "committed") {
      pending = null;
      if (p.spentBaseToken !== null) {
        await clearOwnSpentBaseMarker(p.spentBaseToken);
      }
      return commit.state;
    }
    return state;
  }

  function scheduleContinuationRetry(): void {
    if (retryTimer !== null || disposed) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void driveContinuation();
    }, options.continuationRetryMs);
  }

  async function driveContinuation(): Promise<void> {
    if (pending === null || disposed) return;
    try {
      // The preamble (loadState + resolveContinuationLocked) is all this needs;
      // there is no intent body to run.
      await withStoreWrites(async () =>
        withCredentialsLock(
          {
            lockPath: paths.lockPath,
            reason: "credentials-continuation",
            waitMs: options.lockWaitMs,
            pollIntervalMs: options.lockPollIntervalMs,
            signal: null,
          },
          async () => {
            const state = await loadState(false);
            await resolveContinuationLocked(state);
          },
        ),
      );
    } catch {
      // Best-effort background retry: a transient fault (or a disposed store /
      // vanished file during shutdown) must never surface as an unhandled
      // rejection. The next scheduled attempt re-drives it.
    }
    if (pending !== null && !disposed) scheduleContinuationRetry();
  }

  // Every mutating intent runs under the lock with the same preamble: WAL
  // recovery, then resolution of this process's own outstanding commit-failed
  // continuation. If that continuation is STILL unresolved afterwards, the disk
  // holds a spent base (or a stale first-write snapshot) - running the intent
  // would guard/CAS against it, re-adopting the spent base or re-spending its
  // refresh family (the R9 first-gate). So the intent is refused with
  // commit-failed, carrying the pair the store is still trying to land, until
  // the continuation clears.
  //
  // CALLER CONTRACT: that carried pair is this store's *process-wide* pending
  // continuation. In a shared main-process store (multiple renderer windows over
  // one file) it may belong to a DIFFERENT user than the current caller, and
  // this generic gate cannot know the caller's identity without short-circuiting
  // the per-intent user-mismatch guard. A caller binding a `commit-failed` pair
  // to a live session MUST first check `pair.user.id` against its own expected
  // identity (enforced renderer-side in AuthService.applyLiveRotateOutcome).
  async function runMutation(
    signal: AbortSignal | null,
    interactive: boolean,
    // Deletions that compare the actual file and the quarantine drain can
    // inspect a quarantined pair. Ordinary mutations take the same filtered
    // view as read(), so a rotate cannot return or spend a quarantined pair.
    servesQuarantined: boolean,
    checkSpace: boolean,
    body: (ctx: {
      state: SidecarState;
      file: StoredCredentials | null;
      assertPreflight: () => void;
      markRefreshStarted: () => void;
    }) => Promise<MutationBodyResult>,
  ): Promise<MutationResult> {
    const operation = await withStoreWrites(
      async (context): Promise<MutationBodyResult> => {
        let refreshStarted = false;
        let preflightError: unknown = null;
        try {
          if (checkSpace) {
            try {
              await reserve.probe(null);
            } catch (err) {
              if (isDiskFullError(err)) throw err;
              // Existing guards may finish without spending or writing a pair.
              // Preserve those outcomes before surfacing a new probe fault.
              preflightError = err;
            }
          }
          const result = await withCredentialsLock(
            {
              lockPath: paths.lockPath,
              reason: "credentials-mutate",
              waitMs: options.lockWaitMs,
              pollIntervalMs: options.lockPollIntervalMs,
              signal,
            },
            async (): Promise<MutationBodyResult> => {
              let state = await loadState(interactive);
              state = await resolveContinuationLocked(state);
              if (pending !== null) {
                return {
                  outcome: "commit-failed",
                  credentials: pendingCredentials(pending),
                  rejection: null,
                };
              }
              const file = await readCredentialsFile(paths.credentialsPath);
              return body({
                state,
                file: servesQuarantined ? file : await withoutQuarantine(file),
                assertPreflight: () => {
                  if (preflightError !== null) throw preflightError;
                },
                markRefreshStarted: () => {
                  refreshStarted = true;
                },
              });
            },
          );
          const value: MutationBodyResult = result.acquired
            ? result.value
            : { outcome: "lock-busy", credentials: null, rejection: null };
          const pendingSpend =
            pending !== null &&
            (pending.kind === "pair" || pending.spentBaseToken !== null);
          if (
            value.outcome === "commit-failed" &&
            isDiskFullError(context.commitError) &&
            !refreshStarted &&
            !pendingSpend
          ) {
            return { outcome: "disk-full", credentials: null, rejection: null };
          }
          return value;
        } catch (err) {
          if (!isDiskFullError(err) || refreshStarted) {
            if (
              err instanceof Error &&
              !(err instanceof CredentialsStoreUnavailableError)
            ) {
              throw new CredentialsStoreUnavailableError(err.message, err);
            }
            throw err;
          }
          context.noSpace = true;
          if (
            pending !== null &&
            (pending.kind === "pair" || pending.spentBaseToken !== null)
          ) {
            return {
              outcome: "commit-failed",
              credentials: pendingCredentials(pending),
              rejection: null,
            };
          }
          return { outcome: "disk-full", credentials: null, rejection: null };
        }
      },
    );
    return { ...operation.value, diskPressure: operation.diskPressure };
  }

  async function read(): Promise<StoredCredentials | null> {
    const result = await readWithOverlay(
      await readCredentialsFile(paths.credentialsPath),
    );
    return withoutQuarantine(result);
  }

  // A conditional delete can still be pending across startup or a retry.
  async function withoutQuarantine(
    credentials: StoredCredentials | null,
  ): Promise<StoredCredentials | null> {
    if (credentials === null) return null;
    const quarantined = await readQuarantinedDigests(qPath);
    return quarantined.has(digestToken(credentials.token)) ? null : credentials;
  }

  async function hasCredentialUndo(token: string): Promise<boolean> {
    const digest = digestToken(token);
    const [quarantined, sidecar] = await Promise.all([
      readQuarantinedDigests(qPath),
      readSidecar(paths.metaPath),
    ]);
    return (
      quarantined.has(digest) ||
      (sidecar.kind === "present" &&
        (sidecar.state.pending?.undoTokenDigest === digest ||
          sidecar.state.undoTokenDigest === digest))
    );
  }

  async function observe(
    precedingToken: string | null,
  ): Promise<CredentialsStoreObservation> {
    let before = await readSidecar(paths.metaPath).catch(() => null);
    for (let attempt = 0; attempt < WATCH_OBSERVATION_ATTEMPTS; attempt += 1) {
      const observed = await observeFile(precedingToken, before);
      if (observed.kind === "unavailable") return observed;
      const absence =
        observed.kind === "absent" || observed.kind === "undo-absent";
      const after =
        absence && precedingToken !== null
          ? await readSidecar(paths.metaPath)
          : await readSidecar(paths.metaPath).catch(() => null);
      if (isDeepStrictEqual(before, after)) {
        if (after !== null && after.kind !== "malformed") return observed;
        if (!absence || precedingToken === null) return observed;
        break;
      }
      if (attempt === WATCH_OBSERVATION_ATTEMPTS - 1 && !absence)
        return observed;
      before = after;
    }
    return { kind: "unresolved-absence", file: null, served: null };
  }

  async function observeFile(
    precedingToken: string | null,
    meta: SidecarReadResult | null,
  ): Promise<CredentialsStoreObservation> {
    const contents = await inspectCredentialsFile(paths.credentialsPath);
    if (contents.kind === "malformed") {
      return { kind: "unavailable", file: null, served: null };
    }
    const file = contents.kind === "present" ? contents.credentials : null;
    const served = await readWithOverlay(file);
    const quarantined = await readQuarantinedDigests(qPath);
    if (
      (file !== null && quarantined.has(digestToken(file.token))) ||
      (served !== null && quarantined.has(digestToken(served.token)))
    ) {
      return { kind: "unavailable", file: null, served: null };
    }
    if (contents.kind === "absent" && precedingToken !== null) {
      const digest = digestToken(precedingToken);
      const state = meta?.kind === "present" ? meta.state : null;
      const undoDigest =
        state?.pending?.op === "signOut"
          ? state.pending.undoTokenDigest
          : state?.undoTokenDigest;
      // A conditional undo may remove a successor this observer never adopted.
      // Its absence still carries no authority to retire the preceding account.
      if (undoDigest !== undefined || quarantined.has(digest)) {
        return { kind: "undo-absent", file: null, served };
      }
    }
    return { kind: contents.kind, file, served };
  }

  async function readWithOverlay(
    file: StoredCredentials | null,
  ): Promise<StoredCredentials | null> {
    const p = pending;
    if (p === null) return file;
    if (p.kind === "pair") {
      // Overlay only while disk still holds the exact base we spent past; a
      // sibling sign-out (file null) or rotation (token changed) self-corrects.
      return file !== null && file.token === p.expectedToken ? p.pair : file;
    }
    // firstWrite: overlay the minted pair only while the guarded snapshot still
    // holds AND no sign-out / newer epoch has landed since. `file === null`
    // collides with a sibling sign-out, so a lock-free sidecar read gates the
    // overlay - otherwise a logged-out session could be ghosted back in.
    const snapshotHolds =
      p.expectedDigest === null
        ? file === null
        : file !== null && digestCredentials(file) === p.expectedDigest;
    if (!snapshotHolds) return file;
    const sidecar = await readSidecar(paths.metaPath);
    const blockedByTombstone =
      sidecar.kind === "malformed" ||
      (sidecar.kind === "present" &&
        (hasTombstone(sidecar.state) ||
          sidecar.state.epoch !== p.tombstoneEpoch));
    return blockedByTombstone ? file : p.credentials;
  }

  // Offline access keeps the local pair. Remember only the digest of a refresh
  // that Sign-in explicitly retired so a sibling or restart cannot submit it
  // again. The migration override may differ from the live file's refresh.
  const reauthPath = `${paths.credentialsPath}.reauth.json`;
  type Refusal = { digest: string; revocation: "user-epoch" | null };
  const unsavedRefusals = new Map<string, Refusal>();

  async function readRefusals(source: LoginSource): Promise<Refusal[] | null> {
    let raw: string;
    try {
      raw = await readFile(reauthPath, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw new CredentialsStoreUnavailableError(
        "cannot read refresh verdict",
        error,
      );
    }
    let rows: unknown;
    try {
      rows = JSON.parse(raw);
    } catch {
      return null;
    }
    if (!Array.isArray(rows)) return null;
    const valid = rows.filter(
      (row: unknown): row is Refusal =>
        typeof row === "object" &&
        row !== null &&
        "digest" in row &&
        typeof row.digest === "string" &&
        (source === "ordinary" || TOKEN_DIGEST.test(row.digest)) &&
        "revocation" in row &&
        (row.revocation === null || row.revocation === "user-epoch"),
    );
    return source === "committed" && valid.length !== rows.length
      ? null
      : valid;
  }

  async function refreshUnlessRefused(
    token: string,
    refreshToken: string,
    marker: SpentBaseMarker | null,
    signal: AbortSignal | null,
    markRefreshStarted: () => void,
  ): Promise<RefreshResult> {
    const digest = digestToken(refreshToken);
    const prior = (await readRefusals("ordinary")) ?? [];
    const known =
      unsavedRefusals.get(digest) ?? prior.find((row) => row.digest === digest);
    if (known) {
      return {
        kind: "rejected",
        rejection: { kind: "credential", revocation: known.revocation },
      };
    }
    const rotationCode = await writeSpentBaseMarker(
      paths.credentialsPath,
      token,
      marker,
    );
    markRefreshStarted();
    const result = await refresh({ token, refreshToken, rotationCode, signal });
    if (
      result.kind === "rejected" &&
      result.needsReauth &&
      result.rejection.kind === "credential"
    ) {
      // Different windows can hold different legacy credentials, even when
      // no file exists. Keep their verdicts together under the shared lock.
      unsavedRefusals.set(digest, {
        digest,
        revocation: result.rejection.revocation,
      });
      const rows = new Map(prior.map((row) => [row.digest, row]));
      for (const [key, row] of unsavedRefusals) rows.set(key, row);
      try {
        await writeJsonFileAtomic(reauthPath, [...rows.values()], 0o600);
        unsavedRefusals.clear();
      } catch {
        // Keep every unsaved verdict for this process and the next write.
      }
    }
    if (result.kind === "rejected")
      await clearSpentBaseMarker(paths.credentialsPath);
    return result;
  }

  // A recovery caller may act on disk authority only. In particular, a
  // commit-failed MutationResult deliberately carries an in-memory credential.
  async function committedRead(
    signal: AbortSignal | null,
    visit: ((file: StoredCredentials) => Promise<void>) | null,
  ): Promise<StoredCredentials | null> {
    const result = await runMutation(
      signal,
      false,
      true,
      false,
      async ({ state, file }) => {
        if (file === null || !(await committedLoginIsUsable(state, file))) {
          return { outcome: "deleted", credentials: null, rejection: null };
        }
        const marker = await readSpendRecord(
          paths.credentialsPath,
          "committed",
        );
        if (
          marker === "malformed" ||
          marker?.spentTokenDigest === digestToken(file.token)
        ) {
          return {
            outcome: "spend-pending",
            credentials: null,
            rejection: null,
          };
        }
        await visit?.(file);
        return { outcome: "applied", credentials: file, rejection: null };
      },
    );
    return result.outcome === "applied" ? result.credentials : null;
  }

  function readCommitted(signal: AbortSignal | null) {
    return committedRead(signal, null);
  }

  async function committedLoginIsUsable(
    state: SidecarState,
    file: StoredCredentials,
  ): Promise<boolean> {
    if (
      state.pending !== null ||
      hasTombstone(state) ||
      !file.token.trim() ||
      !file.user.id.trim()
    )
      return false;
    const digest = digestToken(file.token);
    if (state.undoTokenDigest === digest) return false;
    const quarantine = await readQuarantineRecord(qPath, "committed");
    if (quarantine === null || quarantine.has(digest)) return false;
    const refreshDigest = digestToken(file.refreshToken);
    const refusals = await readRefusals("committed");
    return (
      refusals !== null &&
      !unsavedRefusals.has(refreshDigest) &&
      !refusals.some((row) => row.digest === refreshDigest)
    );
  }

  async function rotateCommitted(
    args: CommittedLoginRotation,
  ): Promise<StoredCredentials | null> {
    const result = await rotateLocked(
      { ...args, refreshTokenOverride: null },
      "committed",
    );
    if (result.outcome !== "applied" && result.outcome !== "superseded")
      return null;
    const current = await readCommitted(args.signal);
    return current !== null &&
      current.user.id === args.expectedUserId &&
      current.token === result.credentials?.token
      ? current
      : null;
  }

  async function rotateLocked(
    args: LoginRotation,
    source: LoginSource,
  ): Promise<MutationResult> {
    return runMutation(
      args.signal,
      false,
      false,
      true,
      async ({
        state,
        file,
        assertPreflight,
        markRefreshStarted,
      }): Promise<MutationBodyResult> => {
        // Guards before any spend (R7-C2).
        if (file === null)
          return { outcome: "deleted", credentials: null, rejection: null };
        // A committed/pending sign-out stands: an automatic rotate must never
        // resurrect it by spending (e.g. a raw writer recreated F after logout).
        if (hasTombstone(state)) {
          return { outcome: "tombstoned", credentials: null, rejection: null };
        }
        if (file.user.id !== args.expectedUserId) {
          return {
            outcome: "user-mismatch",
            credentials: file,
            rejection: null,
          };
        }
        if (file.token !== args.expectedToken) {
          // A sibling already rotated: adopt the file's pair, spend nothing.
          return { outcome: "superseded", credentials: file, rejection: null };
        }
        if (
          source === "committed" &&
          (!file.refreshToken.trim() ||
            !(await committedLoginIsUsable(state, file)))
        ) {
          return {
            outcome: "spend-pending",
            credentials: null,
            rejection: null,
          };
        }
        // Cross-process spent-base gate (before the spend, like every other
        // guard): a live sibling armed a marker for THIS base - it spent (or
        // may have spent) the refresh token and has not landed the successor
        // yet. Spending it again would be a server-side reuse, so defer. Our
        // own residue, an orphan for a superseded base, a provably-dead
        // owner's marker, or an aged-out one is reclaimed instead.
        const marker =
          source === "committed"
            ? await readSpendRecord(paths.credentialsPath, "committed")
            : await readSpentBaseMarker(paths.credentialsPath);
        if (marker === "malformed") {
          return {
            outcome: "spend-pending",
            credentials: null,
            rejection: null,
          };
        }
        if (marker !== null) {
          // A lost reply may be reconciled only with the original rotation code.
          // No committed reader may serve this base while the spend is unsettled.
          const blocked =
            marker.spentTokenDigest === digestToken(file.token) &&
            ((source === "committed" && marker.rotationCode === null) ||
              (!(await isOwnSpentBaseMarker(marker)) &&
                !(await markerOwnerProvablyDead(marker)) &&
                markerIsFresh(marker, Date.now())));
          if (blocked) {
            return {
              outcome: "spend-pending",
              credentials: null,
              rejection: null,
            };
          }
          // Reclaimable - but do NOT unlink it here. The arm below replaces it
          // atomically, and unlinking first would leave the base momentarily
          // unguarded: if this process dies in that gap - and the marker we are
          // reclaiming is OUR OWN residue from a network-ambiguous attempt, so
          // the base may already be spent - a sibling takes the lock, sees no
          // marker, and spends it again.
        }
        // Arm the marker BEFORE the spend (an intent record): a crash at any
        // point past the refresh call leaves the base guarded on disk, a
        // network-ambiguous refresh (below) keeps it armed on purpose, and a
        // failed arm throws store-unavailable with nothing yet spent.
        //
        // Keyed by the BASE PAIR's access token - not the token handed to
        // `refresh` - because that is the one value a deferring sibling can
        // compare against its own read of the file (the gate above). In the
        // migration-override case the spend still replaces THIS base pair, so
        // the gate serializes every competitor either way; keying on the
        // override token would make siblings read the marker as an orphan.
        assertPreflight();
        const refreshed = await refreshUnlessRefused(
          file.token,
          args.refreshTokenOverride ?? file.refreshToken,
          marker,
          args.signal,
          markRefreshStarted,
        );
        if (refreshed.kind === "network-error") {
          // Whether the request spent the base server-side is unknowable, so
          // the marker deliberately stays armed: siblings defer while this
          // process (which recognizes its own marker) retries.
          return {
            outcome: "refresh-network",
            credentials: null,
            rejection: null,
          };
        }
        if (refreshed.kind === "rejected") {
          return {
            outcome:
              refreshed.rejection.kind === "account"
                ? "refresh-rejected-account"
                : "refresh-rejected-credential",
            credentials: null,
            rejection: refreshed.rejection,
          };
        }
        const next: StoredCredentials = {
          token: refreshed.token,
          refreshToken: refreshed.refreshToken,
          savedAt: nowIso(),
          user: file.user,
        };
        const commit = await commitMutation({
          paths: commitPaths,
          op: "rotate",
          target: { kind: "write", credentials: next },
          currentState: state,
        });
        if (commit.kind === "committed") {
          await clearSpentBaseMarker(paths.credentialsPath);
          return { outcome: "applied", credentials: next, rejection: null };
        }
        // Post-spend local-commit failure: keep the minted pair active in
        // memory and land it under a fresh lock later. The armed marker is
        // what stops a SIBLING process from re-spending the base this
        // process just burned.
        pending = { kind: "pair", expectedToken: file.token, pair: next };
        scheduleContinuationRetry();
        return { outcome: "commit-failed", credentials: next, rejection: null };
      },
    );
  }

  async function writeSignIn(
    credentials: StoredCredentials,
    preserveRefreshTokenIfBlank: boolean,
    signal: AbortSignal | null,
    onSaved: ((change: SignInFileChange) => void | Promise<void>) | null,
  ): Promise<MutationResult> {
    return runMutation(
      signal,
      true,
      false,
      false,
      async ({ state, file }): Promise<MutationBodyResult> => {
        // Resolved under the same lock that performs the write: a caller that
        // built `credentials` from a pre-lock read (or omits the refresh token
        // entirely) never races a concurrent rotate for this decision. Only
        // preserve across a SAME-user re-seed - the on-disk pair may belong to
        // a different account than the one just validated, and pairing a
        // foreign refresh token with this identity would corrupt later rotation.
        const resolved: StoredCredentials =
          credentials.refreshToken.length > 0 ||
          !preserveRefreshTokenIfBlank ||
          file === null ||
          file.user.id !== credentials.user.id
            ? credentials
            : { ...credentials, refreshToken: file.refreshToken };
        const displaced =
          onSaved === null ? null : await restorableDisplacedPair(file);
        const commit = await commitMutation({
          paths: commitPaths,
          op: "signIn",
          target: { kind: "write", credentials: resolved },
          currentState: state,
        });
        // Interactive intent: on a persistent local failure the caller surfaces
        // the error and the user retries - the device-flow pair is re-obtainable,
        // so no background continuation is armed. A landed sign-in replaces the
        // session wholesale, so any spent-base marker is an orphan - clear it
        // rather than leave it to lazy cleanup.
        if (commit.kind === "committed") {
          await onSaved?.({
            saved: resolved,
            displaced,
          });
          await clearSpentBaseMarker(paths.credentialsPath);
          return { outcome: "applied", credentials: resolved, rejection: null };
        }
        return {
          outcome: "commit-failed",
          credentials: resolved,
          rejection: null,
        };
      },
    );
  }

  async function restorableDisplacedPair(
    file: StoredCredentials | null,
  ): Promise<StoredCredentials | null> {
    if (file === null) return null;
    const marker = await readSpentBaseMarker(paths.credentialsPath);
    if (marker?.spentTokenDigest === digestToken(file.token)) return null;
    return file;
  }

  async function signOut(
    signal: AbortSignal | null,
    expectedToken: string | null | undefined,
  ): Promise<MutationResult> {
    return runMutation(
      signal,
      true,
      expectedToken !== undefined,
      false,
      async ({ state, file }): Promise<MutationBodyResult> => {
        if (
          expectedToken !== undefined &&
          (file?.token ?? null) !== expectedToken
        )
          return { outcome: "superseded", credentials: null, rejection: null };
        const commit = await commitMutation({
          paths: commitPaths,
          op: "signOut",
          target: { kind: "delete" },
          currentState: state,
        });
        // A failed explicit sign-out must surface and stay signed in (§5), never
        // claim signed-out without the delete landing. A landed sign-out deletes
        // the file the marker was guarding - remove the marker with it.
        if (commit.kind === "committed") {
          await clearSpentBaseMarker(paths.credentialsPath);
          return { outcome: "deleted", credentials: null, rejection: null };
        }
        return { outcome: "commit-failed", credentials: null, rejection: null };
      },
    );
  }

  async function signOutIfToken(
    expectedToken: string,
    signal: AbortSignal | null,
    readPending: (() => PendingSignInOwnership) | null,
    onUndo: ((removed: RemovedAccountCredentials) => void) | null,
  ): Promise<MutationResult> {
    return runMutation(
      signal,
      true,
      // The quarantine blocks SERVING and SPENDING, never the delete that
      // heals it — this op must see the quarantined pair to remove it.
      true,
      false,
      async ({ state, file }): Promise<MutationBodyResult> => {
        const digest = digestToken(expectedToken);
        const quarantined = await readQuarantinedDigests(qPath);
        if (file === null || file.token !== expectedToken) {
          if (quarantined.delete(digest))
            await writeQuarantinedDigests(qPath, quarantined);
          return {
            outcome: "superseded",
            credentials: await withoutQuarantine(file),
            rejection: null,
          };
        }
        if (!quarantined.has(digest)) {
          if (
            readPending !== null &&
            !ownsPendingCredential(readPending(), file)
          )
            return {
              outcome: "superseded",
              credentials: file,
              rejection: null,
            };
          // The durable undo intent authorizes retries after onUndo clears
          // the in-memory ownership, including after restart.
          quarantined.add(digest);
          await writeQuarantinedDigests(qPath, quarantined);
        }
        onUndo?.({
          accountId: file.user.id,
          token: file.token,
          legacyEmail: file.user.email,
        });
        const commit = await commitMutation({
          paths: commitPaths,
          op: "signOut",
          target: { kind: "delete", undoTokenDigest: digest },
          currentState: state,
        });
        // Same interactive-intent contract as `signOut`: a failed conditional
        // delete surfaces (the stale pair is still durable and the caller must
        // know — though the quarantine already stops every read from serving
        // it), and a landed one removes the file the marker was guarding.
        if (commit.kind === "committed") {
          await clearSpentBaseMarker(paths.credentialsPath);
          quarantined.delete(digest);
          try {
            await writeQuarantinedDigests(qPath, quarantined);
          } catch (error) {
            if (errorCode(error) === null) throw error;
            // The pair is gone; the drain drops its digest as residue.
            scheduleQuarantineRetry();
          }
          return { outcome: "deleted", credentials: null, rejection: null };
        }
        scheduleQuarantineRetry();
        return { outcome: "commit-failed", credentials: null, rejection: null };
      },
    );
  }

  async function signOutIfAccount(
    options: AccountSignOutOptions,
  ): Promise<AccountSignOutResult> {
    const {
      accountId,
      expectedToken,
      cancellation,
      signal,
      onRemoved,
      onDiscarded,
    } = options;
    const captured: { decision: AccountSignOutResult | null } = {
      decision: null,
    };
    const result = await runMutation(
      signal,
      true,
      // The explicit operation must be able to remove a quarantined pair.
      true,
      false,
      async ({ state, file }): Promise<MutationBodyResult> => {
        const pendingCancel = cancellation?.();
        const cancelled = pendingCancel?.owner ?? null;
        const save = pendingCancel?.save ?? null;
        if (
          expectedToken !== undefined &&
          (file?.token ?? null) !== expectedToken
        ) {
          const served = await withoutQuarantine(file);
          captured.decision = { kind: "kept", credentials: served };
          return {
            outcome: "superseded",
            credentials: served,
            rejection: null,
          };
        }
        if (
          (accountId !== null && file?.user.id !== accountId) ||
          (pendingCancel !== undefined &&
            !ownsPendingCredential(pendingCancel, file))
        ) {
          if (cancelled !== null && file?.token !== cancelled.token)
            onDiscarded(cancelled);
          if (file === null) {
            captured.decision = { kind: "absent" };
            return { outcome: "deleted", credentials: null, rejection: null };
          }
          const served = await withoutQuarantine(file);
          if (served === null) {
            captured.decision = { kind: "failed" };
            return {
              outcome: "commit-failed",
              credentials: null,
              rejection: null,
            };
          }
          captured.decision = { kind: "kept", credentials: served };
          return {
            outcome: "superseded",
            credentials: served,
            rejection: null,
          };
        }
        // The displaced session can belong to the same account.
        const restored = await withoutQuarantine(save?.displaced ?? null);
        const commit = await commitMutation({
          paths: commitPaths,
          op: restored === null ? "signOut" : "signIn",
          target:
            restored === null
              ? {
                  kind: "delete",
                  ...(cancelled === null
                    ? {}
                    : { undoTokenDigest: digestToken(cancelled.token) }),
                }
              : { kind: "write", credentials: restored },
          currentState: state,
        });
        if (commit.kind !== "committed") {
          captured.decision = { kind: "failed" };
          return {
            outcome: "commit-failed",
            credentials: null,
            rejection: null,
          };
        }
        if (file === null) {
          captured.decision = { kind: "absent" };
        } else {
          const removed: RemovedAccountCredentials = {
            accountId: file.user.id,
            token: file.token,
            legacyEmail: file.user.email,
          };
          if (restored === null) {
            captured.decision = {
              kind: "deleted",
              ...removed,
              refreshToken: file.refreshToken,
            };
            if (cancelled === null) onRemoved(removed);
          } else {
            captured.decision = { kind: "kept", credentials: restored };
          }
          if (cancelled !== null) onDiscarded(removed);
        }
        await clearSpentBaseMarker(paths.credentialsPath);
        return {
          outcome: restored === null ? "deleted" : "applied",
          credentials: restored,
          rejection: null,
        };
      },
    );
    if (captured.decision !== null) return captured.decision;
    if (result.outcome === "deleted") return { kind: "absent" };
    return { kind: "failed" };
  }

  async function drainQuarantine(signal: AbortSignal | null): Promise<boolean> {
    // Lock-free pre-check: the common case (nothing quarantined) must stay
    // free for the startup path that runs this before every first read.
    const preCheck = await readQuarantinedDigests(qPath);
    if (preCheck.size === 0) return true;
    const result = await runMutation(
      signal,
      true,
      true,
      false,
      async ({ state, file }): Promise<MutationBodyResult> => {
        const quarantined = await readQuarantinedDigests(qPath);
        if (quarantined.size === 0) {
          return { outcome: "deleted", credentials: null, rejection: null };
        }
        if (file === null || !quarantined.has(digestToken(file.token))) {
          // Nothing quarantined is durable any more — every entry is
          // residue of a pair that was already replaced or removed.
          await writeQuarantinedDigests(qPath, new Set());
          return { outcome: "deleted", credentials: null, rejection: null };
        }
        const commit = await commitMutation({
          paths: commitPaths,
          op: "signOut",
          target: { kind: "delete", undoTokenDigest: digestToken(file.token) },
          currentState: state,
        });
        if (commit.kind === "committed") {
          await clearSpentBaseMarker(paths.credentialsPath);
          await writeQuarantinedDigests(qPath, new Set());
          return { outcome: "deleted", credentials: null, rejection: null };
        }
        return { outcome: "commit-failed", credentials: null, rejection: null };
      },
    );
    if (result.outcome === "deleted") return true;
    scheduleQuarantineRetry();
    return false;
  }

  async function updateProfile(args: {
    readonly expectedToken: string;
    readonly user: StoredCredentials["user"];
    readonly signal: AbortSignal | null;
  }): Promise<MutationResult> {
    return runMutation(
      args.signal,
      false,
      false,
      false,
      async ({ state, file }): Promise<MutationBodyResult> => {
        if (file === null)
          return { outcome: "deleted", credentials: null, rejection: null };
        // A committed/pending sign-out stands: the advisory profile merge must
        // not clear the tombstone and resurrect a signed-out session.
        if (hasTombstone(state)) {
          return { outcome: "tombstoned", credentials: null, rejection: null };
        }
        if (file.token !== args.expectedToken) {
          // A sibling rotated under us - skip the advisory profile write.
          return { outcome: "superseded", credentials: file, rejection: null };
        }
        const next: StoredCredentials = { ...file, user: args.user };
        const commit = await commitMutation({
          paths: commitPaths,
          op: "updateProfile",
          target: { kind: "write", credentials: next },
          currentState: state,
        });
        // The profile block is advisory; a commit failure is surfaced but arms no
        // continuation (nothing was spent, the token is unchanged).
        return commit.kind === "committed"
          ? { outcome: "applied", credentials: next, rejection: null }
          : { outcome: "commit-failed", credentials: next, rejection: null };
      },
    );
  }

  async function guardedSignIn(args: {
    readonly credentials: StoredCredentials;
    readonly expectedFile: StoredCredentials | null;
    readonly signal: AbortSignal | null;
  }): Promise<MutationResult> {
    const expectedDigest =
      args.expectedFile === null ? null : digestCredentials(args.expectedFile);
    return runMutation(
      args.signal,
      false,
      false,
      false,
      async ({ state, file }): Promise<MutationBodyResult> => {
        // Never resurrect a signed-out session, and never overwrite a newer
        // state. The snapshot guard is a full-file digest, so a same-token
        // content change (e.g. a sibling profile merge) still supersedes.
        if (hasTombstone(state)) {
          return { outcome: "tombstoned", credentials: null, rejection: null };
        }
        const snapshotMatches =
          expectedDigest === null
            ? file === null
            : file !== null && digestCredentials(file) === expectedDigest;
        if (!snapshotMatches) {
          return { outcome: "superseded", credentials: file, rejection: null };
        }
        const commit = await commitMutation({
          paths: commitPaths,
          op: "signIn",
          target: { kind: "write", credentials: args.credentials },
          currentState: state,
        });
        if (commit.kind === "committed") {
          // Same rationale as `signIn`: a landed first-write replaces the
          // session wholesale, so any lingering marker is an orphan.
          await clearSpentBaseMarker(paths.credentialsPath);
          return {
            outcome: "applied",
            credentials: args.credentials,
            rejection: null,
          };
        }
        pending = {
          kind: "firstWrite",
          credentials: args.credentials,
          expectedDigest,
          tombstoneEpoch: state.epoch,
          spentBaseToken: null,
        };
        scheduleContinuationRetry();
        return {
          outcome: "commit-failed",
          credentials: args.credentials,
          rejection: null,
        };
      },
    );
  }

  async function migrateFirstWrite(args: {
    readonly candidate: {
      readonly token: string;
      readonly refreshToken: string;
    };
    readonly identity: StoredCredentials["user"];
    readonly expectedFile: StoredCredentials | null;
    readonly signal: AbortSignal | null;
  }): Promise<MutationResult> {
    const expectedDigest =
      args.expectedFile === null ? null : digestCredentials(args.expectedFile);
    return runMutation(
      args.signal,
      false,
      false,
      true,
      async ({
        state,
        file,
        assertPreflight,
        markRefreshStarted,
      }): Promise<MutationBodyResult> => {
        // Guards before the spend (R7-C2), identical to guardedSignIn: never
        // resurrect a signed-out session, never overwrite a newer state.
        if (hasTombstone(state)) {
          return { outcome: "tombstoned", credentials: null, rejection: null };
        }
        const snapshotMatches =
          expectedDigest === null
            ? file === null
            : file !== null && digestCredentials(file) === expectedDigest;
        if (!snapshotMatches) {
          return { outcome: "superseded", credentials: file, rejection: null };
        }
        // Cross-process spent-base gate + arm, mirroring `rotate`: on upgrade
        // every slot migrates the SAME legacy pair, and the first-write
        // continuation is process-local - it proves nothing to a sibling. The
        // migration marker is keyed by the CANDIDATE's access token (the one
        // value every competing migrator derives from the same legacy source);
        // a marker for the file's base pair also defers us, letting the
        // sibling's in-flight rotate land before the snapshot guard re-judges.
        const candidateDigest = digestToken(args.candidate.token);
        const marker = await readSpentBaseMarker(paths.credentialsPath);
        if (marker !== null) {
          const guardsLiveSpend =
            marker.spentTokenDigest === candidateDigest ||
            (file !== null &&
              marker.spentTokenDigest === digestToken(file.token));
          const blocked =
            guardsLiveSpend &&
            !(await isOwnSpentBaseMarker(marker)) &&
            !(await markerOwnerProvablyDead(marker)) &&
            markerIsFresh(marker, Date.now());
          if (blocked) {
            return {
              outcome: "spend-pending",
              credentials: null,
              rejection: null,
            };
          }
          // Reclaimable - but do NOT unlink it here. The arm below replaces it
          // atomically, and unlinking first would leave the base momentarily
          // unguarded: if this process dies in that gap - and the marker we are
          // reclaiming is OUR OWN residue from a network-ambiguous attempt, so
          // the base may already be spent - a sibling takes the lock, sees no
          // marker, and spends it again.
        }
        assertPreflight();
        const refreshed = await refreshUnlessRefused(
          args.candidate.token,
          args.candidate.refreshToken,
          marker,
          args.signal,
          markRefreshStarted,
        );
        if (refreshed.kind === "network-error") {
          return {
            outcome: "refresh-network",
            credentials: null,
            rejection: null,
          };
        }
        if (refreshed.kind === "rejected") {
          return {
            outcome:
              refreshed.rejection.kind === "account"
                ? "refresh-rejected-account"
                : "refresh-rejected-credential",
            credentials: null,
            rejection: refreshed.rejection,
          };
        }
        // Identity comes from the caller's pre-lock non-spending `/user` probe
        // (invariant 2): the refresh response carries only the pair, so it cannot
        // supply identity.
        const next: StoredCredentials = {
          token: refreshed.token,
          refreshToken: refreshed.refreshToken,
          savedAt: nowIso(),
          user: args.identity,
        };
        const commit = await commitMutation({
          paths: commitPaths,
          op: "signIn",
          target: { kind: "write", credentials: next },
          currentState: state,
        });
        if (commit.kind === "committed") {
          await clearSpentBaseMarker(paths.credentialsPath);
          return { outcome: "applied", credentials: next, rejection: null };
        }
        // Post-spend local-commit failure: keep the minted pair and land it under
        // a fresh lock later - the same first-write continuation guardedSignIn
        // arms (a rotate-shaped retry cannot land against an absent F, R8-C2).
        // The armed marker keeps sibling migrators off the spent candidate
        // until the continuation lands or drops.
        pending = {
          kind: "firstWrite",
          credentials: next,
          expectedDigest,
          tombstoneEpoch: state.epoch,
          spentBaseToken: args.candidate.token,
        };
        scheduleContinuationRetry();
        return { outcome: "commit-failed", credentials: next, rejection: null };
      },
    );
  }

  return {
    read,
    readCommitted,
    async withCommittedLogin(visit) {
      await committedRead(null, visit);
    },
    rotateCommitted,
    observe,
    hasCredentialUndo,
    rotate: (args) => rotateLocked(args, "ordinary"),
    signIn: (credentials, preserveRefreshTokenIfBlank, signal) =>
      writeSignIn(credentials, preserveRefreshTokenIfBlank, signal, null),
    signInObserved: (credentials, onSaved) =>
      writeSignIn(credentials, false, null, onSaved),
    signOut,
    signOutIfToken: (expectedToken, signal) =>
      signOutIfToken(expectedToken, signal, null, null),
    signOutIfTokenObserved: (expectedToken, readPending, onUndo) =>
      signOutIfToken(expectedToken, null, readPending, onUndo),
    signOutIfAccount,
    drainQuarantine,
    updateProfile,
    guardedSignIn,
    migrateFirstWrite,
    hasPendingContinuation: () => pending !== null,
    dispose: () => {
      disposed = true;
      reserve.dispose();
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (quarantineRetryTimer !== null) {
        clearTimeout(quarantineRetryTimer);
        quarantineRetryTimer = null;
      }
    },
  };
}

function pendingCredentials(p: PendingContinuation): StoredCredentials {
  return p.kind === "pair" ? p.pair : p.credentials;
}

function nowIso(): string {
  return new Date().toISOString();
}
