import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  bumpMtimeAbove,
  errorCode,
  fileMtimeMsOrZero,
  isDiskFullError,
  recordCredentialsSave,
  recordCredentialsCommitFailure,
  writeJsonFileAtomic,
} from "./credentials-fs";
import {
  deleteCredentialsFile,
  serializeCredentials,
  writeCredentialsFile,
  type StoredCredentials,
} from "./credentials";
import { withCredentialsLock } from "./credentials-lock";
import { recordCredentialsSignOut } from "./credentials-sign-out";
import { readRegularFileBytesNoFollowSync } from "./host-update-attempt-fs";

/**
 * Write-ahead log for credentials mutations (credentials-file token-store tech
 * plan, §2). The sidecar `credentials.meta.json` is token-free and mutated only
 * under the lock. Every mutation runs prepare -> apply -> finalize, so any crash
 * between the credentials file and the sidecar is recoverable: the next lock
 * acquirer finds the `pending` record and either completes it (the apply
 * provably landed) or rolls it back (it did not).
 *
 * The sidecar also carries the sign-out tombstone (`lastMutation: "signOut"`)
 * and the mtime floor that keeps writes to the managed credentials file
 * advancing across deletion and recreation.
 */
export type MutationKind = "signIn" | "rotate" | "signOut" | "updateProfile";

export interface CredentialAccountRetirement {
  readonly accountHash: string;
  readonly emailHash?: string;
  readonly id: string;
  readonly epoch: number;
}

// The WAL needs only the most recent real sign-out for each named bucket.
const MAX_ACCOUNT_RETIREMENTS = 64;
const ACCOUNT_HASH_PATTERN = /^[a-f0-9]{16}$/;
const RETIREMENT_ID_PATTERN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function credentialAccountHash(accountId: string): string {
  return sha256Hex(accountId).slice(0, 16);
}

export interface PendingRecord {
  readonly op: MutationKind;
  // Epoch this mutation commits to (see nextEpochFor).
  readonly nextEpoch: number;
  // Digest of the credentials bytes the apply intends to land; `null` for a
  // sign-out (a delete has no target content).
  readonly targetDigest: string | null;
  readonly undoTokenDigest?: string;
  readonly accountRetirement?: CredentialAccountRetirement;
  // `max(prior floor, F mtime)` captured before any F mutation, carried so a
  // delete->recreate keeps the host owner cache strictly advancing.
  readonly floorCandidate: number;
}

export interface SidecarState {
  readonly epoch: number;
  // The last committed mutation kind; `null` on a fresh sidecar (never mutated).
  readonly lastMutation: MutationKind | null;
  readonly mtimeFloorMs: number;
  readonly pending: PendingRecord | null;
  // Identifies a conditional undo without retaining the bearer.
  readonly undoTokenDigest?: string;
  readonly accountRetirements?: readonly CredentialAccountRetirement[];
  /**
   * The newest epoch among receipts the cap has dropped. A reader that judged
   * receipts only through an older epoch may have missed a sign-out. Written
   * whenever the kept list is full, so a full list without it was last
   * written by an older writer, which keeps the list but not this.
   */
  readonly retirementsEvictedThrough?: number;
}

/** The sign-out receipts a WAL keeps, and how far its cap has dropped them. */
export interface CredentialRetirementHistory {
  readonly receipts: readonly CredentialAccountRetirement[];
  readonly evictedThrough: number;
}

export const EMPTY_RETIREMENT_HISTORY: CredentialRetirementHistory = {
  receipts: [],
  evictedThrough: 0,
};

export function retirementHistoryOf(
  state: SidecarState,
): CredentialRetirementHistory {
  return {
    receipts: state.accountRetirements ?? [],
    evictedThrough: state.retirementsEvictedThrough ?? 0,
  };
}

export type SidecarReadResult =
  | { readonly kind: "present"; readonly state: SidecarState }
  | { readonly kind: "missing" }
  | { readonly kind: "malformed" };

export interface CommitPaths {
  readonly credentialsPath: string;
  readonly metaPath: string;
}

export type WalTarget =
  | { readonly kind: "write"; readonly credentials: StoredCredentials }
  | {
      readonly kind: "delete";
      readonly undoTokenDigest?: string;
      readonly retirementAccountHash?: string;
      readonly retirementEmailHash?: string;
    };

export type CommitOutcome =
  | {
      readonly kind: "committed";
      readonly state: SidecarState;
      readonly mtimeMs: number | null;
    }
  | { readonly kind: "commit-failed"; readonly error: unknown };

export type InitGateResult = "ready" | "recovery-deferred" | "unavailable";

// Token-free, but kept owner-only for tidiness alongside the credentials file.
const SIDECAR_MODE = 0o600;
// Bounded in-place retry of the local WAL chain within a single lock hold
// (pure filesystem work). Exhaustion -> `commit-failed`.
const COMMIT_ATTEMPTS = 3;
const COMMIT_RETRY_DELAY_MS = 20;

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Digest of the exact bytes the write primitive lands for `credentials`. */
export function digestCredentials(credentials: StoredCredentials): string {
  return sha256Hex(serializeCredentials(credentials));
}

// A released writer treats the epoch as a single integer. Its plus-one
// interactive mutation stays in the same range unless it exhausts that range.
const EPOCHS_PER_SIGN_OUT_GENERATION = 2 ** 24;

export function credentialsSignOutGeneration(epoch: number): number {
  return Math.floor(epoch / EPOCHS_PER_SIGN_OUT_GENERATION);
}

/**
 * A fresh epoch fences an older first-write continuation. Sign-out advances
 * the range as well, so a subsequent sign-in preserves its invalidation.
 */
function nextEpochFor(op: MutationKind, currentEpoch: number): number {
  let nextEpoch = currentEpoch;
  if (op === "signOut") {
    nextEpoch =
      (credentialsSignOutGeneration(currentEpoch) + 1) *
      EPOCHS_PER_SIGN_OUT_GENERATION;
  } else if (op === "signIn") {
    nextEpoch += 1;
  }
  if (!isEpoch(nextEpoch)) throw new RangeError("credentials epoch exhausted");
  return nextEpoch;
}

/**
 * The epoch a committed sign-out at `epoch` stands at once its range has
 * advanced: unchanged when a current writer already began a range with it.
 */
function signedOutRangeEpoch(epoch: number): number {
  return epoch % EPOCHS_PER_SIGN_OUT_GENERATION === 0
    ? epoch
    : nextEpochFor("signOut", epoch);
}

/** The state to assume when the sidecar is absent (fresh machine / upgrade). */
export function defaultSidecarState(fMtimeMs: number): SidecarState {
  return {
    epoch: 0,
    lastMutation: null,
    mtimeFloorMs: fMtimeMs,
    pending: null,
  };
}

/** A committed *or pending* sign-out both count as a tombstone for every guard. */
export function hasTombstone(state: SidecarState): boolean {
  return state.lastMutation === "signOut" || state.pending?.op === "signOut";
}

export async function readSidecar(
  metaPath: string,
): Promise<SidecarReadResult> {
  let raw: string;
  try {
    raw = await readFile(metaPath, "utf8");
  } catch (err) {
    if (errorCode(err) === "ENOENT") return { kind: "missing" };
    throw err;
  }
  const state = parseSidecar(raw);
  return state === null ? { kind: "malformed" } : { kind: "present", state };
}

/** Read the committed epoch without recovery. Missing and unreadable files
 * are distinct, so the host can detect when the observed WAL is lost.
 */
export function readCommittedCredentialsEpoch(
  metaPath: string,
): number | null | undefined {
  try {
    const read = readRegularFileBytesNoFollowSync(metaPath, undefined);
    if (read.kind === "absent") return undefined;
    if (read.kind !== "bytes") return null;
    const state = parseSidecar(read.bytes.toString("utf8"));
    return state?.epoch ?? null;
  } catch {
    return null;
  }
}

export async function writeSidecarState(
  metaPath: string,
  state: SidecarState,
): Promise<void> {
  await writeJsonFileAtomic(metaPath, state, SIDECAR_MODE);
}

/**
 * Runs prepare -> apply -> finalize for one mutation, all under a lock the
 * caller already holds. Returns `committed` with the new sidecar state, or
 * `commit-failed` after a bounded in-place retry of the local chain (the minted
 * pair, if any, stays with the caller for the continuation retry). A finalize
 * that never lands is not lost data: the apply already put the target on disk,
 * so recovery replays the finalize on the next acquisition.
 */
export async function commitMutation(args: {
  readonly paths: CommitPaths;
  readonly op: MutationKind;
  readonly target: WalTarget;
  readonly currentState: SidecarState;
}): Promise<CommitOutcome> {
  const { paths, op, target, currentState } = args;
  let floorCandidate: number;
  let targetDigest: string | null;
  let nextEpoch: number;
  try {
    // Floor captured before any F mutation; digest of the intended bytes.
    floorCandidate = Math.max(
      currentState.mtimeFloorMs,
      await fileMtimeMsOrZero(paths.credentialsPath),
    );
    targetDigest =
      target.kind === "write" ? digestCredentials(target.credentials) : null;
    nextEpoch = nextEpochFor(op, currentState.epoch);
  } catch (err) {
    recordCredentialsCommitFailure(err);
    return { kind: "commit-failed", error: err };
  }
  const undoTokenDigest =
    target.kind === "delete" ? target.undoTokenDigest : undefined;
  const undo = undoTokenDigest === undefined ? {} : { undoTokenDigest };
  const accountRetirement =
    op === "signOut" &&
    target.kind === "delete" &&
    target.undoTokenDigest === undefined &&
    target.retirementAccountHash !== undefined &&
    ACCOUNT_HASH_PATTERN.test(target.retirementAccountHash)
      ? {
          accountHash: target.retirementAccountHash,
          ...(typeof target.retirementEmailHash === "string" &&
          ACCOUNT_HASH_PATTERN.test(target.retirementEmailHash)
            ? { emailHash: target.retirementEmailHash }
            : {}),
          id: randomUUID(),
          epoch: nextEpoch,
        }
      : undefined;
  const pending: PendingRecord = {
    op,
    nextEpoch,
    targetDigest,
    floorCandidate,
    ...undo,
    ...(accountRetirement === undefined ? {} : { accountRetirement }),
  };

  let lastError: unknown = null;
  for (let attempt = 0; attempt < COMMIT_ATTEMPTS; attempt += 1) {
    try {
      // 1. Prepare: record the intent (committed fields unchanged).
      await writeSidecarState(paths.metaPath, {
        ...currentState,
        pending,
      });
      // 2. Apply: mutate F.
      if (target.kind === "delete") {
        await deleteCredentialsFile(paths.credentialsPath);
        const state = await finalizeSignOut(paths, {
          epoch: nextEpoch,
          lastMutation: op,
          mtimeFloorMs: floorCandidate,
          pending: null,
          ...undo,
          ...retirementHistory(currentState, accountRetirement),
        });
        return { kind: "committed", state, mtimeMs: null };
      }
      const { mtimeMs } = await writeCredentialsFile(
        paths.credentialsPath,
        target.credentials,
        floorCandidate,
      );
      // 3. Finalize: the committed state.
      const finalState: SidecarState = {
        epoch: nextEpoch,
        lastMutation: op,
        mtimeFloorMs: Math.max(floorCandidate, mtimeMs),
        pending: null,
        ...retirementHistory(currentState, undefined),
      };
      await writeSidecarState(paths.metaPath, finalState);
      recordCredentialsSave();
      return { kind: "committed", state: finalState, mtimeMs };
    } catch (err) {
      if (isDiskFullError(err)) {
        recordCredentialsCommitFailure(err);
        return { kind: "commit-failed", error: err };
      }
      lastError = err;
      await sleep(COMMIT_RETRY_DELAY_MS);
    }
  }
  recordCredentialsCommitFailure(lastError);
  return { kind: "commit-failed", error: lastError };
}

/**
 * Completes or rolls back a `pending` record deterministically (§2). Must be
 * called under the lock, with a state whose `pending` is non-null. Returns the
 * recovered committed state.
 *
 *   - pending signOut       -> complete the delete (ENOENT-tolerant), finalize
 *                              the tombstone including the floor candidate.
 *   - pending write + F     -> if F matches the target digest, the apply landed:
 *     matches digest           replay the mtime bump and finalize.
 *   - pending write + F      -> the apply never landed: roll back (clear pending,
 *     absent/mismatch          keep the committed state); the caller retries.
 */
export async function recoverPending(args: {
  readonly paths: CommitPaths;
  readonly state: SidecarState;
}): Promise<SidecarState> {
  const { paths, state } = args;
  const pending = state.pending;
  if (pending === null) return state;

  if (pending.op === "signOut") {
    await deleteCredentialsFile(paths.credentialsPath);
    // A sign-out prepared by a released writer still commits an invalidation.
    const epoch = Math.max(
      pending.nextEpoch,
      nextEpochFor(pending.op, state.epoch),
    );
    return finalizeSignOut(paths, {
      epoch,
      lastMutation: "signOut",
      mtimeFloorMs: pending.floorCandidate,
      pending: null,
      ...(pending.undoTokenDigest === undefined
        ? {}
        : { undoTokenDigest: pending.undoTokenDigest }),
      ...retirementHistory(
        state,
        pending.accountRetirement === undefined
          ? undefined
          : { ...pending.accountRetirement, epoch },
      ),
    });
  }

  const raw = await readFileRaw(paths.credentialsPath);
  const applyLanded =
    raw !== null &&
    pending.targetDigest !== null &&
    sha256Hex(raw) === pending.targetDigest;
  if (applyLanded) {
    const mtimeMs = await bumpMtimeAbove(
      paths.credentialsPath,
      pending.floorCandidate,
    );
    const recovered = await finalize(paths.metaPath, {
      epoch: pending.nextEpoch,
      lastMutation: pending.op,
      mtimeFloorMs: Math.max(pending.floorCandidate, mtimeMs),
      pending: null,
      ...retirementHistory(state, undefined),
    });
    recordCredentialsSave();
    return recovered;
  }

  // A mismatching file over a committed sign-out is not a landed write.
  // Restore absence before any write. The existing tombstone also makes an
  // absent-file retry retain the sign-out generation when clearing the pending write.
  if (state.lastMutation === "signOut") {
    await deleteCredentialsFile(paths.credentialsPath);
    // A released writer's sign-out left its epoch inside the range; this one
    // advances it. A current writer's already did, and one sign-out is one
    // advance. The write that never landed added no receipt, and the
    // sign-out's own receipt moves with its epoch so it stays the current one.
    const active = currentAccountRetirement(state);
    const epoch = signedOutRangeEpoch(state.epoch);
    return finalizeSignOut(paths, {
      ...state,
      epoch,
      mtimeFloorMs: Math.max(state.mtimeFloorMs, pending.floorCandidate),
      pending: null,
      ...(active === undefined
        ? {}
        : retirementHistory(state, { ...active, epoch })),
    });
  }
  return finalize(paths.metaPath, { ...state, pending: null });
}

/**
 * Commit `signedOut` whole: the sign-out, its account's receipt and the
 * watermark. Then publish the marker for marker-only hosts, best-effort: a
 * marker that cannot be written loses neither the sign-out nor its receipt.
 */
async function finalizeSignOut(
  paths: CommitPaths,
  signedOut: SidecarState,
): Promise<SidecarState> {
  const state = await finalize(paths.metaPath, signedOut);
  await recordCredentialsSignOut(paths.credentialsPath);
  return state;
}

/**
 * Store-initialization gate (§2). Acquires the lock and completes any pending
 * recovery, resolving:
 *   - `ready`             -> lock acquired, recovery done (or nothing pending).
 *   - `recovery-deferred` -> a live holder kept the lock within the bounded
 *                            wait; reads proceed lock-free, mutations recover at
 *                            their own acquisition, a background retry re-runs.
 *   - `unavailable`       -> an I/O failure; the store surfaces unavailable.
 */
export async function runInitGate(args: {
  readonly paths: CommitPaths;
  readonly lockPath: string;
  readonly waitMs: number;
  readonly pollIntervalMs: number;
}): Promise<InitGateResult> {
  try {
    const result = await withCredentialsLock(
      {
        lockPath: args.lockPath,
        reason: "init-recover",
        waitMs: args.waitMs,
        pollIntervalMs: args.pollIntervalMs,
        signal: null,
      },
      async () => {
        const read = await readSidecar(args.paths.metaPath);
        // A missing sidecar is fresh/pre-refactor; a malformed one is left for
        // fail-closed handling at mutation time. Only a readable pending record
        // is recovered here.
        if (read.kind === "present" && read.state.pending !== null) {
          await recoverPending({ paths: args.paths, state: read.state });
        }
      },
    );
    return result.acquired ? "ready" : "recovery-deferred";
  } catch {
    return "unavailable";
  }
}

function retirementHistory(
  state: SidecarState,
  added: CredentialAccountRetirement | undefined,
): Pick<SidecarState, "accountRetirements" | "retirementsEvictedThrough"> {
  const existing = state.accountRetirements;
  const kept =
    added === undefined
      ? existing
      : [
          // A newer receipt for the same account supersedes, and loses nothing.
          ...(existing ?? []).filter(
            (receipt) => receipt.accountHash !== added.accountHash,
          ),
          added,
        ];
  return {
    ...(kept === undefined
      ? {}
      : { accountRetirements: kept.slice(-MAX_ACCOUNT_RETIREMENTS) }),
    ...evictionWatermark(state.retirementsEvictedThrough, kept ?? []),
  };
}

/** The watermark after the cap drops the oldest of `receipts`. */
function evictionWatermark(
  previous: number | undefined,
  receipts: readonly CredentialAccountRetirement[],
): Pick<SidecarState, "retirementsEvictedThrough"> {
  const dropped = receipts.slice(
    0,
    Math.max(0, receipts.length - MAX_ACCOUNT_RETIREMENTS),
  );
  const through = Math.max(
    previous ?? 0,
    ...dropped.map((receipt) => receipt.epoch),
  );
  return through === 0 && receipts.length < MAX_ACCOUNT_RETIREMENTS
    ? {}
    : { retirementsEvictedThrough: through };
}

/**
 * An older writer keeps the receipts, oldest first and capped, but not the
 * watermark. The list never shrinks, so a full one may have dropped any
 * receipt older than its oldest: the newest epoch that can have been dropped
 * is the one before it.
 */
function watermarkFromList(
  receipts: readonly CredentialAccountRetirement[],
): number | undefined {
  const oldestKept = receipts.at(-MAX_ACCOUNT_RETIREMENTS);
  return receipts.length < MAX_ACCOUNT_RETIREMENTS || oldestKept === undefined
    ? undefined
    : oldestKept.epoch - 1;
}

/** Receipt in a committed removal or in an intent recovery will finish. */
export function currentAccountRetirement(
  state: SidecarState,
): CredentialAccountRetirement | undefined {
  if (state.pending?.op === "signOut") return state.pending.accountRetirement;
  if (state.lastMutation !== "signOut") return undefined;
  const latest = state.accountRetirements?.at(-1);
  return latest?.epoch === state.epoch ? latest : undefined;
}

async function finalize(
  metaPath: string,
  state: SidecarState,
): Promise<SidecarState> {
  await writeSidecarState(metaPath, state);
  return state;
}

async function readFileRaw(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if (errorCode(err) === "ENOENT") return null;
    throw err;
  }
}

function parseSidecar(raw: string): SidecarState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  // Range-validate the numeric fields, not just `typeof number`: a corrupt
  // sidecar with a huge/NaN epoch or floor must be classified malformed here
  // (fail-closed before any spend, rebuildable by an interactive sign-in), never
  // returned `present` only to break later at `utimes` as a post-spend fault.
  if (
    !isEpoch(obj.epoch) ||
    !isMtimeMs(obj.mtimeFloorMs) ||
    !isMutationKindOrNull(obj.lastMutation)
  ) {
    return null;
  }
  const pending = parsePending(obj.pending);
  if (pending === "invalid") return null;
  const parsedReceipts: CredentialAccountRetirement[] = [];
  for (const entry of Array.isArray(obj.accountRetirements)
    ? obj.accountRetirements
    : []) {
    const receipt = parseAccountRetirement(entry);
    if (receipt !== undefined && receipt.epoch <= obj.epoch) {
      parsedReceipts.push(receipt);
    }
  }
  const accountRetirements = parsedReceipts.slice(-MAX_ACCOUNT_RETIREMENTS);
  const recordedWatermark =
    isEpoch(obj.retirementsEvictedThrough) &&
    obj.retirementsEvictedThrough <= obj.epoch
      ? obj.retirementsEvictedThrough
      : watermarkFromList(parsedReceipts);
  return {
    epoch: obj.epoch,
    lastMutation: obj.lastMutation,
    mtimeFloorMs: obj.mtimeFloorMs,
    pending,
    ...(accountRetirements.length === 0 ? {} : { accountRetirements }),
    ...evictionWatermark(recordedWatermark, parsedReceipts),
    ...(typeof obj.undoTokenDigest === "string" &&
    obj.lastMutation === "signOut"
      ? { undoTokenDigest: obj.undoTokenDigest }
      : {}),
  };
}

function parsePending(value: unknown): PendingRecord | null | "invalid" {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") return "invalid";
  const obj = value as Record<string, unknown>;
  if (
    !isMutationKind(obj.op) ||
    !isEpoch(obj.nextEpoch) ||
    !isMtimeMs(obj.floorCandidate)
  ) {
    return "invalid";
  }
  // Op/target coupling: a sign-out deletes (no digest); every write op must
  // carry a non-empty digest. Anything else is corruption, not a live intent.
  let targetDigest: string | null;
  if (obj.op === "signOut") {
    if (obj.targetDigest !== null) return "invalid";
    targetDigest = null;
  } else {
    if (typeof obj.targetDigest !== "string" || obj.targetDigest.length === 0) {
      return "invalid";
    }
    targetDigest = obj.targetDigest;
  }
  const retirement =
    obj.op === "signOut" && obj.undoTokenDigest === undefined
      ? parseAccountRetirement(obj.accountRetirement)
      : undefined;
  return {
    op: obj.op,
    nextEpoch: obj.nextEpoch,
    targetDigest,
    floorCandidate: obj.floorCandidate,
    ...(retirement?.epoch === obj.nextEpoch
      ? { accountRetirement: retirement }
      : {}),
    ...(typeof obj.undoTokenDigest === "string" && obj.op === "signOut"
      ? { undoTokenDigest: obj.undoTokenDigest }
      : {}),
  };
}

function parseAccountRetirement(
  value: unknown,
): CredentialAccountRetirement | undefined {
  if (value === null || typeof value !== "object") return undefined;
  if (
    "accountHash" in value &&
    typeof value.accountHash === "string" &&
    ACCOUNT_HASH_PATTERN.test(value.accountHash) &&
    "id" in value &&
    typeof value.id === "string" &&
    RETIREMENT_ID_PATTERN.test(value.id) &&
    "epoch" in value &&
    isEpoch(value.epoch)
  ) {
    return {
      accountHash: value.accountHash,
      id: value.id,
      epoch: value.epoch,
      ...("emailHash" in value &&
      typeof value.emailHash === "string" &&
      ACCOUNT_HASH_PATTERN.test(value.emailHash)
        ? { emailHash: value.emailHash }
        : {}),
    };
  }
  return undefined;
}

function isMutationKind(value: unknown): value is MutationKind {
  return (
    value === "signIn" ||
    value === "rotate" ||
    value === "signOut" ||
    value === "updateProfile"
  );
}

function isMutationKindOrNull(value: unknown): value is MutationKind | null {
  return value === null || isMutationKind(value);
}

// The largest mtime floor we accept from the sidecar. Bounded by the maximum
// valid JS Date MINUS headroom for the largest post-parse bump (`bumpMtimeAbove`
// escalates up to 16s for coarse clocks; the write path adds +1ms), so a
// validated floor can never make `floor + bump` overflow Date and fault at
// `utimes` AFTER a spend. A floor above this parses malformed (fail-closed
// before any spend) rather than surfacing later as a post-spend commit fault.
const MAX_MTIME_FLOOR_MS = 8_640_000_000_000_000 - 16_000;

function isEpoch(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  );
}

function isMtimeMs(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= MAX_MTIME_FLOOR_MS
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
