import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rm } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { isStrictlyNewerHostVersion } from "../host-version/compare-host-versions";
import { currentBootId } from "@traycer/protocol/config/boot-id";
import { renameWithWindowsRetry } from "@traycer/protocol/config/credentials-fs";
// The READ side of this record moved to `@traycer/protocol/config`, so
// `traycer-host` can project it into `host.status` without importing this
// package (see `./record` for the full reasoning). What stayed here is
// everything that WRITES - which is also what makes the host structurally
// incapable of writing: it imports a module with no writer in it.
//
// `classifyPath` and `errorCode` come back across that boundary because the
// write paths below use them too, and a symlink classifier duplicated between
// the reader and the writer of one file is how the two stop agreeing about
// what a symlink at the record path means.
import {
  classifyPath,
  errorCode,
  readRegularFileNoFollow,
  readUpdateAttemptRecordAtPath as readRecordAtPath,
} from "@traycer/protocol/config/host-update-attempt-fs";
// The writer's exact-byte round-trip runs its own output back through the
// canonical decoder before the bytes are allowed anywhere near disk, so it
// still needs the decoder itself - through `./decode`, which re-exports it.
import { decodeHostUpdateAttempt, type HostUpdateAttemptRead } from "./decode";
import {
  acquireAttemptMutationLease,
  verifyAttemptLockOwnership,
  type UpdateAttemptLockHandle,
} from "./lock";
import {
  HOST_UPDATE_ATTEMPT_PHASES,
  HOST_UPDATE_TRIGGERS,
  attemptIdentityOf,
  isActivePhase,
  isTerminalRetentionExpired,
  sameAttemptIdentity,
  type HostUpdateAttemptClaimBaseline,
  type HostUpdateAttemptContinuation,
  type HostUpdateAttemptError,
  type HostUpdateAttemptVerification,
  type HostUpdateAttemptIdentity,
  type HostUpdateAttemptPhase,
  type HostUpdateAttemptProgress,
  type HostUpdateAttemptRecovery,
  type HostUpdateAttemptRecord,
  type HostUpdateTrigger,
} from "./record";
import {
  advanceAttempt,
  advanceParkSequence,
  decideAttemptClaim,
  decideAttemptRecovery,
  retireParkedAttempt,
  type AttemptAdvance,
  type ParkSequenceTransition,
  type AttemptClaimRefresh,
  type AttemptClaimRequest,
  type AttemptRecoveryArtifactEvidence,
  type AttemptRecoveryEvidence,
  type AttemptRecoveryRequest,
  type AttemptRecoveryRunningEvidence,
} from "./transition";

// Filesystem side of `update-attempt.json` (§1.4).
//
// ============================================================================
// THERE IS NO RAW WRITE OR DELETE IN THIS MODULE'S PUBLIC SURFACE.
// ============================================================================
//
// `writeRecordAtomic` and `removeRecordFile` below are module-private and
// stay that way. The only public ways to change the canonical record are
// `commitAttemptMutation` / `pruneTerminalAttemptRecord` /
// `discardAttemptRecordForUninstall` / `discardCorruptAttemptRecord`. The executor channel
// is separately restricted by the architecture gate. The lifecycle contender
// uses the sequence-only park fence below.
// Every path takes a lock handle this module's sibling issued and, before
// touching anything:
//
//   1. verify the handle is genuine, unreleased, and STILL owns the lock
//      token on disk;
//   2. re-read canonical state from disk - never trusting the caller's copy;
//   3. check the caller's expected attempt/generation/sequence against what
//      was just read;
//   4. require the new record to be strictly ordered after it.
//
// An exported raw write is not a smaller version of this - it is the whole
// defect. A callback that closes over a record and runs after its segment
// released the lock will happily overwrite generation N+1 with its cached
// generation N, or delete a live attempt outright, and the identity checks in
// `advanceAttempt` cannot see it because they only compare two objects the
// caller supplied. The check has to happen at the point of the write, against
// disk, under a proven-live claim.
//
// Reads stay total and lock-free: a status projection must be able to read
// without contending, and must never be able to write.

/** 0600. The record names an in-flight update; no other local account reads it. */
const RECORD_MODE = 0o600;
/** 0700 on creation only - `mkdir` mode never touches an existing directory. */
const HOME_MODE = 0o700;

// ---- The read side, re-exported ---------------------------------------------
//
// These are the SAME function objects the protocol module defines, not
// wrappers around them. That matters for the three test seams: they toggle
// module-private state (the Windows missing-flag override, the swap-at-open
// hook), so a wrapper would give this package a second copy of that state and
// a test setting it here would leave the real reader untouched - passing while
// proving nothing.
export {
  __sameRecordFileIdentityForTest,
  __setBeforeRecordOpenHookForTest,
  __setRecordOpenPlatformForTest,
  readRegularFileNoFollow,
  readUpdateAttemptRecord,
  readUpdateAttemptRecordProvingAbsence,
} from "@traycer/protocol/config/host-update-attempt-fs";
export type { RegularFileNoFollowRead } from "@traycer/protocol/config/host-update-attempt-fs";

/**
 * Raised only after a successful `rename`, when the parent-directory sync
 * that would make that rename survive a crash could not be completed for a
 * reason this platform does not positively classify as "unsupported".
 *
 * The bytes are very likely in place. What is missing is the guarantee, so
 * the caller must not begin a side effect on the strength of them.
 */
export class AttemptRecordDurabilityError extends Error {
  readonly path: string;
  readonly cause: string;

  constructor(path: string, cause: string) {
    super(
      `Host update attempt record at ${path} is not durably placed: ${cause}`,
    );
    this.name = "AttemptRecordDurabilityError";
    this.path = path;
    this.cause = cause;
  }
}

// Mutation barriers are test-only scheduling seams. They are deliberately
// immediately adjacent to the irreversible rename/unlink operations so the
// release-overlap regression proves the capability lease, not merely a
// preflight check.
let beforeRecordRenameHook: (() => Promise<void>) | null = null;
let beforeRecordRemoveHook: (() => Promise<void>) | null = null;

export function __setBeforeRecordRenameHookForTest(
  hook: (() => Promise<void>) | null,
): void {
  beforeRecordRenameHook = hook;
}

export function __setBeforeRecordRemoveHookForTest(
  hook: (() => Promise<void>) | null,
): void {
  beforeRecordRemoveHook = hook;
}

// ---- Private mutation primitives -------------------------------------------

type RawWriteOutcome =
  | { readonly kind: "written" }
  | {
      readonly kind: "refused";
      readonly reason: "symlink" | "not-a-regular-file";
    };

async function writeRecordAtomic(
  recordPath: string,
  bytes: string,
): Promise<RawWriteOutcome> {
  const dir = dirname(recordPath);
  await mkdir(dir, { recursive: true, mode: HOME_MODE });

  // `rename` does not follow a destination symlink, so the write itself is
  // safe either way. Refusing is still right: a link at this path is an
  // anomaly worth surfacing, not something to silently overwrite.
  const existing = await classifyPath(recordPath);
  if (existing.kind === "symlink")
    return { kind: "refused", reason: "symlink" };
  if (existing.kind === "other") {
    return { kind: "refused", reason: "not-a-regular-file" };
  }

  // Same-directory unique temp created with `wx` (so a pre-planted temp path
  // can never be followed or clobbered) at 0600 -> write -> fsync the file ->
  // rename. The file sync is what makes the rename meaningful: without it the
  // rename can be durable while the bytes it points at are not, which is
  // precisely the torn record §1.4 requires to fail closed.
  const tmp = `${recordPath}.${randomUUID()}.tmp`;
  try {
    const handle = await open(tmp, "wx", RECORD_MODE);
    try {
      await handle.writeFile(bytes, { encoding: "utf8" });
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (beforeRecordRenameHook !== null) await beforeRecordRenameHook();
    await renameWithWindowsRetry(tmp, recordPath, 0);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
  await syncDirectory(dir, recordPath);
  return { kind: "written" };
}

// Directory-sync error codes that positively mean "this platform or
// filesystem does not support fsync on a directory" - the only cases it is
// honest to ignore.
//
// Everything else - EIO above all - is a REAL durability failure and is
// propagated. Swallowing it reported a durable claim on a rename whose
// directory entry a crash can still lose, resurrecting the previous attempt
// underneath a caller that has already started downloading.
const UNSUPPORTED_DIR_FSYNC_CODES: ReadonlySet<string> = new Set([
  "EINVAL",
  "ENOTSUP",
  "EOPNOTSUPP",
]);

// Test seam: replaces the real directory open+fsync. A genuine EIO on a
// directory cannot be provoked from a test, and the behaviour that matters -
// which failures are ignorable and which must surface as
// `durability-unverified` - is exactly the part worth proving. The hook
// throws an errno-shaped error and the real classification below runs on it
// unchanged. Never set in production.
type DirectorySyncStage = "open" | "sync";

let directorySyncHook:
  | ((dir: string, stage: DirectorySyncStage) => Promise<void>)
  | null = null;

export function __setDirectorySyncHookForTest(
  hook: ((dir: string, stage: DirectorySyncStage) => Promise<void>) | null,
): void {
  directorySyncHook = hook;
}

async function syncDirectory(dir: string, recordPath: string): Promise<void> {
  // Windows cannot open a directory as a file at all, and its rename is
  // already atomic. Known-unsupported, so not a failure.
  if (process.platform === "win32") return;
  if (directorySyncHook !== null) {
    try {
      await directorySyncHook(dir, "open");
    } catch (err) {
      // A directory OPEN failure (including EACCES/EPERM) cannot establish
      // anything about fsync support. The rename has happened but is not
      // durably verified.
      throw new AttemptRecordDurabilityError(
        recordPath,
        errorCode(err) ?? String(err),
      );
    }
    try {
      await directorySyncHook(dir, "sync");
      return;
    } catch (err) {
      const code = errorCode(err);
      if (code !== null && UNSUPPORTED_DIR_FSYNC_CODES.has(code)) return;
      throw new AttemptRecordDurabilityError(recordPath, code ?? String(err));
    }
  }
  let handle: FileHandle;
  try {
    handle = await open(dir, constants.O_RDONLY);
  } catch (err) {
    throw new AttemptRecordDurabilityError(
      recordPath,
      errorCode(err) ?? String(err),
    );
  }
  try {
    await handle.sync();
  } catch (err) {
    const code = errorCode(err);
    if (code !== null && UNSUPPORTED_DIR_FSYNC_CODES.has(code)) return;
    throw new AttemptRecordDurabilityError(recordPath, code ?? String(err));
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function removeRecordFile(
  recordPath: string,
  beforeRemove: (() => Promise<boolean>) | null,
): Promise<boolean> {
  const kind = await classifyPath(recordPath);
  if (kind.kind === "symlink" || kind.kind === "other") return false;
  try {
    if (beforeRecordRemoveHook !== null) await beforeRecordRemoveHook();
    if (beforeRemove !== null && !(await beforeRemove())) return false;
    await rm(recordPath, { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Only a fresh executor may retire a corrupt record. There is no trustworthy
 * attempt identity to compare, so recheck both the decode and lock ownership
 * at removal. A newer schema or a failed read is never evidence of corruption.
 */
export async function discardCorruptAttemptRecord(
  handle: UpdateAttemptLockHandle,
): Promise<boolean> {
  const acquired = acquireAttemptMutationLease(handle);
  if (acquired.kind !== "leased") return false;
  const { lease } = acquired;
  try {
    if ((await ownershipRejection(handle)) !== null) return false;
    return await removeRecordFile(lease.recordPath, async () => {
      const current = await readRecordAtPath(lease.recordPath);
      return (
        current.kind === "corrupt" &&
        (await ownershipRejection(handle)) === null
      );
    });
  } finally {
    lease.release();
  }
}

// ---- Canonical, intent-bound mutation --------------------------------------

/**
 * The only legal mutations of the canonical record. The caller supplies an
 * intent, never a next record: under the handle lease this module re-reads
 * the canonical bytes and asks the pure transition algebra to derive the
 * exact output. Only the executor can publish a direct parked-target change,
 * derived from the same supersede, create and advance transitions.
 */
export type AttemptMutationIntent =
  | { readonly kind: "create"; readonly request: AttemptClaimRequest }
  | { readonly kind: "resume"; readonly request: AttemptClaimRequest }
  | ParkStagedApplyMutationIntent
  | RetireParkMutationIntent
  | {
      readonly kind: "supersede";
      readonly request: AttemptClaimRequest;
      /**
       * Present only when recovery decided a target change applies. The
       * resulting terminal write still travels through this one canonical
       * supersede intent and its shared transition primitive.
       */
      readonly recovery?: AttemptRecoveryRequest;
    }
  | {
      readonly kind: "advance";
      readonly held: HostUpdateAttemptIdentity;
      readonly advance: AttemptAdvance;
    }
  | { readonly kind: "recover"; readonly recovery: AttemptRecoveryRequest };

/**
 * Intent surface available to ordinary holders of a public attempt lock.
 * Recovery is deliberately excluded: its evidence is only meaningful after
 * the executor has observed it under its inner CLI lock.
 */
type AdvanceMutationIntent = Extract<
  AttemptMutationIntent,
  { readonly kind: "advance" }
>;
type RetireParkMutationIntent = {
  readonly kind: "retire-park";
  readonly expected: HostUpdateAttemptIdentity;
  readonly continuation: Exclude<HostUpdateAttemptContinuation, null>;
  readonly installGeneration: string;
  readonly nowIso: string;
};
type ParkStagedApplyMutationIntent =
  | {
      readonly kind: "park-staged-apply";
      readonly request: AttemptClaimRequest;
    }
  | {
      readonly kind: "replace-automatic-park";
      readonly request: AttemptClaimRequest;
    };
type SupersedeMutationIntent = Extract<
  AttemptMutationIntent,
  { readonly kind: "supersede" }
>;

export type PublicAttemptMutationIntent =
  | Extract<AttemptMutationIntent, { readonly kind: "create" | "resume" }>
  | {
      readonly kind: "supersede";
      readonly request: AttemptClaimRequest;
    }
  | {
      readonly kind: "advance";
      readonly held: HostUpdateAttemptIdentity;
      readonly advance: Omit<AttemptAdvance, "phase"> & {
        readonly phase: Exclude<HostUpdateAttemptPhase, "complete">;
      };
    };

export type ExecutorOnlyAttemptMutationIntent =
  | Extract<AttemptMutationIntent, { readonly kind: "recover" }>
  | ParkStagedApplyMutationIntent
  | RetireParkMutationIntent
  | (Omit<AdvanceMutationIntent, "advance"> & {
      readonly advance: Omit<AttemptAdvance, "phase"> & {
        readonly phase: "complete";
      };
    })
  | (Omit<SupersedeMutationIntent, "recovery"> & {
      readonly recovery: AttemptRecoveryRequest;
    });

export type AttemptMutationRejection =
  | "handle-not-issued"
  | "handle-released"
  | "lock-lost"
  | "lock-indeterminate"
  | "record-path-refused"
  | "record-fail-closed"
  // The TypeScript surface is not a trust boundary. A JS/plugin caller can
  // still hand us an empty id, an invented action, or an object whose JSON
  // view differs from the values the transition evaluated. Those inputs are
  // refused before they can reach the temp file.
  | "intent-invalid"
  | "intent-not-legal";

export type AttemptCommitOutcome =
  | {
      readonly kind: "committed";
      readonly record: HostUpdateAttemptRecord;
      readonly identity: HostUpdateAttemptIdentity;
    }
  | {
      readonly kind: "rejected";
      readonly reason: AttemptMutationRejection;
      readonly canonical: HostUpdateAttemptRead;
    }
  | {
      readonly kind: "durability-unverified";
      readonly cause: string;
      readonly canonical: HostUpdateAttemptRead;
    };

export interface CommitAttemptMutationOptions {
  readonly handle: UpdateAttemptLockHandle;
  readonly intent: PublicAttemptMutationIntent;
}

/**
 * Direct-module-only recovery channel. It is intentionally absent from the
 * host-update barrel; the contender boundary admits only the executor-owned
 * CLI recovery bridge to this operation.
 */
export interface CommitExecutorOnlyAttemptMutationOptions {
  readonly handle: UpdateAttemptLockHandle;
  readonly intent: ExecutorOnlyAttemptMutationIntent;
}

const CLAIM_ACTIONS: ReadonlySet<string> = new Set([
  "start",
  "resume-apply",
  "activate",
  "force",
  "continue",
  "defer",
]);
const TRIGGERS: ReadonlySet<string> = new Set(HOST_UPDATE_TRIGGERS);
const PHASES: ReadonlySet<string> = new Set(HOST_UPDATE_ATTEMPT_PHASES);

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isExecutorOnlyMutationIntent(
  intent: AttemptMutationIntent,
): intent is ExecutorOnlyAttemptMutationIntent {
  return (
    intent.kind === "recover" ||
    intent.kind === "park-staged-apply" ||
    intent.kind === "replace-automatic-park" ||
    intent.kind === "retire-park" ||
    (intent.kind === "advance" && intent.advance.phase === "complete") ||
    (intent.kind === "supersede" && intent.recovery !== undefined)
  );
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function positiveSafeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

function nullableFiniteNumber(value: unknown): number | null | "invalid" {
  if (value === null) return null;
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : "invalid";
}

// Caller objects are not written directly. Apart from avoiding a caller's
// `toJSON`, this gives the transition a one-time primitive snapshot: a Proxy
// that changes its shape during serialization cannot make the committed
// bytes differ from the decision that authorized them.
function isSerializableInputObject(
  value: unknown,
): value is Record<string, unknown> {
  return (
    isObjectRecord(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null) &&
    !("toJSON" in value)
  );
}

// Read a descriptor, not `source[key]`: accessors are executable caller
// code and a Proxy can return a different value on its later serialization
// access. A descriptor snapshot gives the writer an owned primitive value or
// rejects the input before any disk mutation.
function dataProperty(
  source: Record<string, unknown>,
  key: string,
): unknown | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(source, key);
  if (descriptor === undefined || !("value" in descriptor)) return undefined;
  return descriptor.value;
}

function normalizeIdentity(value: unknown): HostUpdateAttemptIdentity | null {
  if (!isSerializableInputObject(value)) return null;
  const attemptId = nonEmptyString(dataProperty(value, "attemptId"));
  const generation = positiveSafeInteger(dataProperty(value, "generation"));
  const sequence = positiveSafeInteger(dataProperty(value, "sequence"));
  if (attemptId === null || generation === null || sequence === null)
    return null;
  return { attemptId, generation, sequence };
}

function normalizeProgress(
  value: unknown,
): HostUpdateAttemptProgress | "invalid" {
  if (value === null) return null;
  if (!isSerializableInputObject(value)) return "invalid";
  const percent = nullableFiniteNumber(dataProperty(value, "percent"));
  const bytes = nullableFiniteNumber(dataProperty(value, "bytes"));
  const totalBytes = nullableFiniteNumber(dataProperty(value, "totalBytes"));
  if (
    percent === "invalid" ||
    bytes === "invalid" ||
    totalBytes === "invalid"
  ) {
    return "invalid";
  }
  return { percent, bytes, totalBytes };
}

function normalizeError(value: unknown): HostUpdateAttemptError | "invalid" {
  if (value === null) return null;
  if (!isSerializableInputObject(value)) return "invalid";
  const code = dataProperty(value, "code");
  const message = dataProperty(value, "message");
  const phase = dataProperty(value, "phase");
  if (
    typeof code !== "string" ||
    typeof message !== "string" ||
    typeof phase !== "string"
  ) {
    return "invalid";
  }
  return { code, message, phase };
}

// The claim baseline and the park refresh are RECONSTRUCTED here, field by
// field, for the same reason every other input is: the record this store
// writes is derived from what these functions return, so a field the
// allowlist does not name is a field the committed record silently loses.
// `claim` in particular authorizes a later resume - losing it would turn an
// authorized park into an unverifiable one at the next write.
function normalizeClaimBaseline(
  value: unknown,
): HostUpdateAttemptClaimBaseline | null | "invalid" {
  if (value === null) return null;
  if (!isSerializableInputObject(value)) return "invalid";
  const installedVersion = nonEmptyString(
    dataProperty(value, "installedVersion"),
  );
  const installGeneration = nonEmptyString(
    dataProperty(value, "installGeneration"),
  );
  const stageFingerprint = normalizeStageFingerprint(
    dataProperty(value, "stageFingerprint"),
  );
  const allowDowngrade = dataProperty(value, "allowDowngrade");
  // Absent is `false`, exactly as the protocol decoder reads it: the key was
  // added after claims were first written, and a claim that never recorded
  // this consent never had it. Present and not a boolean is invalid like any
  // other malformed key.
  const acceptStoreFormatLossRaw = dataProperty(value, "acceptStoreFormatLoss");
  const acceptStoreFormatLoss =
    acceptStoreFormatLossRaw === undefined ? false : acceptStoreFormatLossRaw;
  if (
    installedVersion === null ||
    installGeneration === null ||
    stageFingerprint === "invalid" ||
    typeof allowDowngrade !== "boolean" ||
    typeof acceptStoreFormatLoss !== "boolean"
  ) {
    return "invalid";
  }
  return {
    installedVersion,
    installGeneration,
    stageFingerprint,
    allowDowngrade,
    acceptStoreFormatLoss,
  };
}

function normalizeStageFingerprint(value: unknown): string | null | "invalid" {
  if (value === null) return null;
  return nonEmptyString(value) ?? "invalid";
}

function normalizeClaimRefresh(
  value: unknown,
): AttemptClaimRefresh | null | "invalid" {
  if (value === null) return null;
  if (!isSerializableInputObject(value)) return "invalid";
  const installedVersion = nonEmptyString(
    dataProperty(value, "installedVersion"),
  );
  const installGeneration = nonEmptyString(
    dataProperty(value, "installGeneration"),
  );
  const stageFingerprint = normalizeStageFingerprint(
    dataProperty(value, "stageFingerprint"),
  );
  if (
    installedVersion === null ||
    installGeneration === null ||
    stageFingerprint === "invalid"
  ) {
    return "invalid";
  }
  return { installedVersion, installGeneration, stageFingerprint };
}

function normalizeClaimRequest(value: unknown): AttemptClaimRequest | null {
  if (!isSerializableInputObject(value)) return null;
  const targetVersion = nonEmptyString(dataProperty(value, "targetVersion"));
  const trigger = dataProperty(value, "trigger");
  const action = dataProperty(value, "action");
  const newAttemptId = nonEmptyString(dataProperty(value, "newAttemptId"));
  const initialPhase = dataProperty(value, "initialPhase");
  const initialContinuation = dataProperty(value, "initialContinuation");
  const claim = normalizeClaimBaseline(dataProperty(value, "claim"));
  const nowIso = nonEmptyString(dataProperty(value, "nowIso"));
  const expected = dataProperty(value, "expected");
  if (
    targetVersion === null ||
    newAttemptId === null ||
    nowIso === null ||
    typeof trigger !== "string" ||
    !TRIGGERS.has(trigger) ||
    typeof action !== "string" ||
    !CLAIM_ACTIONS.has(action) ||
    typeof initialPhase !== "string" ||
    !PHASES.has(initialPhase) ||
    !isActivePhase(initialPhase as HostUpdateAttemptPhase) ||
    (initialContinuation !== null && initialContinuation !== "activate") ||
    claim === "invalid"
  ) {
    return null;
  }
  const normalizedExpected =
    expected === null ? null : normalizeIdentity(expected);
  if (normalizedExpected === null && expected !== null) return null;
  const phase = initialPhase as AttemptClaimRequest["initialPhase"];
  const base = {
    targetVersion,
    trigger: trigger as HostUpdateTrigger,
    action: action as AttemptClaimRequest["action"],
    expected: normalizedExpected,
    newAttemptId,
    claim,
    nowIso,
  };
  // The birth phase and the birth continuation are dependent, and this is the
  // one entry where the type that says so has already disappeared - the
  // intent arrives at `commitAttemptMutation` as a plain JavaScript value, so
  // an `as` cast, a plugin, or plain JS could hand over a pair the type makes
  // unconstructible. `createdRecord` writes both verbatim: `downloading` +
  // `activate` is born durably ACTIVE and refused by
  // `continuationPhaseOrderRejected` on every advance, and `applying` +
  // `activate` can park `waiting-to-activate` over bytes that were never
  // placed. Rejecting here is the decoder's ordinary answer for malformed
  // input, not a new claim refusal: `decideAttemptClaim` gains no reason and
  // no consumer switch changes.
  if (initialContinuation === "activate") {
    if (phase !== "preparing") return null;
    return { ...base, initialPhase: phase, initialContinuation };
  }
  return { ...base, initialPhase: phase, initialContinuation };
}

function normalizeAdvance(value: unknown): AttemptAdvance | null {
  if (!isSerializableInputObject(value)) return null;
  const phase = dataProperty(value, "phase");
  const continuation = dataProperty(value, "continuation");
  const nowIso = nonEmptyString(dataProperty(value, "nowIso"));
  const progress = normalizeProgress(dataProperty(value, "progress"));
  const error = normalizeError(dataProperty(value, "error"));
  const claimRefresh = normalizeClaimRefresh(
    dataProperty(value, "claimRefresh"),
  );
  const verification = normalizeVerification(
    dataProperty(value, "verification"),
  );
  if (
    typeof phase !== "string" ||
    !PHASES.has(phase) ||
    (continuation !== null &&
      continuation !== "resume-apply" &&
      continuation !== "activate") ||
    nowIso === null ||
    progress === "invalid" ||
    error === "invalid" ||
    claimRefresh === "invalid" ||
    verification === "invalid"
  ) {
    return null;
  }
  return {
    phase: phase as HostUpdateAttemptPhase,
    continuation: continuation as HostUpdateAttemptContinuation,
    progress,
    error,
    claimRefresh,
    verification,
    nowIso,
  };
}

/**
 * Normalize the completion verification an advance carries (Q1).
 *
 * `null` is the ordinary case - every advance except the terminal completion.
 * Anything present must be exactly one of the two known shapes, on the same
 * terms as `normalizeClaimRefresh`: this value lands on a durable record that
 * a decoder validates, so accepting a half-shape here would push a CORRUPT
 * record onto disk rather than reject the intent that asked for it.
 *
 * This normalizer is NOT what stops a caller fabricating a verification. Two
 * other things do, and both are structural: a public intent cannot carry a
 * `complete` phase at all (`PublicAttemptMutationIntent` excludes it by type),
 * and `advanceAttempt` refuses a verification on any other phase. What reaches
 * here from the executor came off a sealed, single-use proof.
 */
function normalizeVerification(
  value: unknown,
): HostUpdateAttemptVerification | null | "invalid" {
  if (value === null || value === undefined) return null;
  if (!isSerializableInputObject(value)) return "invalid";
  const mode = dataProperty(value, "mode");
  if (mode === "identity") return { mode: "identity" };
  if (mode !== "version-only") return "invalid";
  const reason = dataProperty(value, "reason");
  const floor = nonEmptyString(dataProperty(value, "floor"));
  if (reason !== "pid-start-stamp-missing" || floor === null) return "invalid";
  return { mode: "version-only", reason: "pid-start-stamp-missing", floor };
}

function normalizeRecoveryArtifactEvidence(
  value: unknown,
): AttemptRecoveryArtifactEvidence | null {
  if (!isSerializableInputObject(value)) return null;
  const kind = dataProperty(value, "kind");
  if (kind === "absent" || kind === "unreadable") return { kind };
  if (kind !== "verified" && kind !== "missing") return null;
  const version = nonEmptyString(dataProperty(value, "version"));
  return version === null ? null : { kind, version };
}

function normalizeRecoveryRunningEvidence(
  value: unknown,
): AttemptRecoveryRunningEvidence | null {
  if (!isSerializableInputObject(value)) return null;
  const kind = dataProperty(value, "kind");
  if (kind === "absent" || kind === "unreadable") return { kind };
  // PRESERVED as `foreign`, never lowered to `unbound` here. This normalizer
  // sanitizes LIVE recovery inputs for the recomputed `decideAttemptRecovery`
  // below, and `foreign` vs `unbound` is a different DECISION, not a different
  // encoding: at the record's own target version, `foreign` is activation debt
  // (`resume-new-generation / activate`) while `unbound` is an evidence
  // contradiction (`terminalize-failed`). Lowering here would leave the
  // executor's chosen continuation and the record this store writes in
  // disagreement about the same evidence. The lowering belongs to
  // `recoverySummary`, which runs when a terminal record is PERSISTED.
  if (kind === "foreign") {
    const runtimeIdentity = nonEmptyString(
      dataProperty(value, "runtimeIdentity"),
    );
    return runtimeIdentity === null ? null : { kind, runtimeIdentity };
  }
  const version = nonEmptyString(dataProperty(value, "version"));
  if (version === null) return null;
  if (kind === "unbound") return { kind, version };
  if (
    kind !== "verified" ||
    dataProperty(value, "owner") !== "host-home-bound"
  ) {
    return null;
  }
  return { kind, version, owner: "host-home-bound" };
}

function normalizeRecoveryEvidence(
  value: unknown,
): AttemptRecoveryEvidence | null {
  if (!isSerializableInputObject(value)) return null;
  const installed = normalizeRecoveryArtifactEvidence(
    dataProperty(value, "installed"),
  );
  const staged = normalizeRecoveryArtifactEvidence(
    dataProperty(value, "staged"),
  );
  const running = normalizeRecoveryRunningEvidence(
    dataProperty(value, "running"),
  );
  if (installed === null || staged === null || running === null) return null;
  return { installed, staged, running };
}

function normalizeRecoveryRequest(
  value: unknown,
): AttemptRecoveryRequest | null {
  if (!isSerializableInputObject(value)) return null;
  const expected = normalizeIdentity(dataProperty(value, "expected"));
  const requestedTargetVersion = nonEmptyString(
    dataProperty(value, "requestedTargetVersion"),
  );
  const action = dataProperty(value, "action");
  const evidence = normalizeRecoveryEvidence(dataProperty(value, "evidence"));
  const nowIso = nonEmptyString(dataProperty(value, "nowIso"));
  if (
    expected === null ||
    requestedTargetVersion === null ||
    typeof action !== "string" ||
    !CLAIM_ACTIONS.has(action) ||
    evidence === null ||
    nowIso === null
  ) {
    return null;
  }
  return {
    expected,
    requestedTargetVersion,
    action: action as AttemptRecoveryRequest["action"],
    evidence,
    nowIso,
  };
}

function normalizeMutationIntent(value: unknown): AttemptMutationIntent | null {
  // A plugin can hand this public boundary a Proxy whose `has`/`get` trap
  // throws. That is malformed input, not a reason for the writer to throw
  // halfway through an authority check. All source-object inspection stays
  // inside this catch; the returned intent contains only copied primitives.
  try {
    return normalizeMutationIntentUnchecked(value);
  } catch {
    return null;
  }
}

function normalizeMutationIntentUnchecked(
  value: unknown,
): AttemptMutationIntent | null {
  if (!isSerializableInputObject(value)) return null;
  const kind = dataProperty(value, "kind");
  if (kind === "retire-park") {
    const expected = normalizeIdentity(dataProperty(value, "expected"));
    const continuation = dataProperty(value, "continuation");
    const installGeneration = nonEmptyString(
      dataProperty(value, "installGeneration"),
    );
    const nowIso = nonEmptyString(dataProperty(value, "nowIso"));
    return expected === null ||
      installGeneration === null ||
      nowIso === null ||
      (continuation !== "resume-apply" && continuation !== "activate")
      ? null
      : { kind, expected, continuation, installGeneration, nowIso };
  }
  if (kind === "advance") {
    const held = normalizeIdentity(dataProperty(value, "held"));
    const advance = normalizeAdvance(dataProperty(value, "advance"));
    return held === null || advance === null ? null : { kind, held, advance };
  }
  if (kind === "recover") {
    const recovery = normalizeRecoveryRequest(dataProperty(value, "recovery"));
    return recovery === null ? null : { kind, recovery };
  }
  if (
    kind === "create" ||
    kind === "resume" ||
    kind === "park-staged-apply" ||
    kind === "replace-automatic-park"
  ) {
    const request = normalizeClaimRequest(dataProperty(value, "request"));
    return request === null ? null : { kind, request };
  }
  if (kind === "supersede") {
    const request = normalizeClaimRequest(dataProperty(value, "request"));
    const rawRecovery = dataProperty(value, "recovery");
    const recovery =
      rawRecovery === undefined
        ? undefined
        : normalizeRecoveryRequest(rawRecovery);
    if (request === null || recovery === null) return null;
    return recovery === undefined
      ? { kind, request }
      : { kind, request, recovery };
  }
  return null;
}

function sameNullableProgress(
  a: HostUpdateAttemptProgress,
  b: HostUpdateAttemptProgress,
): boolean {
  if (a === null || b === null) return a === b;
  return (
    Object.is(a.percent, b.percent) &&
    Object.is(a.bytes, b.bytes) &&
    Object.is(a.totalBytes, b.totalBytes)
  );
}

function sameNullableError(
  a: HostUpdateAttemptError,
  b: HostUpdateAttemptError,
): boolean {
  if (a === null || b === null) return a === b;
  return a.code === b.code && a.message === b.message && a.phase === b.phase;
}

function sameRecovery(
  a: HostUpdateAttemptRecovery | undefined,
  b: HostUpdateAttemptRecovery | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.recoveredBy === b.recoveredBy &&
    a.outcome === b.outcome &&
    a.evidence.installed.kind === b.evidence.installed.kind &&
    a.evidence.installed.version === b.evidence.installed.version &&
    a.evidence.staged.kind === b.evidence.staged.kind &&
    a.evidence.staged.version === b.evidence.staged.version &&
    a.evidence.running.kind === b.evidence.running.kind &&
    a.evidence.running.version === b.evidence.running.version &&
    a.evidence.running.ownerBound === b.evidence.running.ownerBound &&
    // Compared, not assumed: this equality is what the write-side round trip
    // uses to prove the decoder read back exactly the record the transition
    // authorized. Leaving the key out here would let a summary whose
    // `runtimeIdentity` the decoder dropped still compare EQUAL, which is the
    // one thing the round trip exists to catch.
    a.evidence.running.runtimeIdentity === b.evidence.running.runtimeIdentity
  );
}

function sameClaimBaseline(
  a: HostUpdateAttemptClaimBaseline | undefined,
  b: HostUpdateAttemptClaimBaseline | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.installedVersion === b.installedVersion &&
    a.installGeneration === b.installGeneration &&
    a.stageFingerprint === b.stageFingerprint &&
    a.allowDowngrade === b.allowDowngrade &&
    a.acceptStoreFormatLoss === b.acceptStoreFormatLoss
  );
}

/**
 * Compared for the same reason `sameRecovery` compares `runtimeIdentity`: this
 * equality is what proves the record handed back is the one on disk, and a key
 * left out of it is a key whose divergence the check silently blesses.
 *
 * ### Which caller can actually make it differ, and which cannot
 *
 * NOT the write-side gate in `encodeValidatedRecord`. `normalizeVerification`
 * (above) runs on every channel - `commitAttemptMutationInternal` normalizes
 * the intent before `recomputeIntent`, executor callers included - and it
 * RECONSTRUCTS the value from the keys it knows, exactly as the decoder's
 * `parseVerification` does. An unknown mode is already rejected there as
 * `intent-invalid`, and an extra property is already stripped there. By the
 * time a record reaches the encode gate its verification is canonical on both
 * sides, so no input any caller can present makes that comparison fail. This
 * function does not defend that seam and must not be read as if it did.
 *
 * The seam it DOES defend is the post-write re-read: a foreign writer that
 * lands between our rename and our read-back. Those bytes are not ours and
 * were never normalized by us, so all three arms below are live there:
 *
 *  - a mode this build cannot read is DROPPED by the decoder ("a newer
 *    writer's vocabulary. Drop the key, keep the record"), which is correct
 *    for a reader and fatal here - `verification`'s absence is DEFINED to mean
 *    "a writer that predates the key", so a dropped mode is indistinguishable
 *    from a completion that was never verified;
 *  - a different mode, or a `version-only` with a different `reason` or
 *    `floor`, is a foreign conclusion about how the host was proved. Accepting
 *    it would report `committed` on a record we did not write.
 *
 * Extra properties are deliberately NOT compared by key count: both sides of
 * every live comparison are decoder or normalizer output, so a count check
 * could never fire, and an unpinnable mechanism here would invite the next
 * reader to trust it.
 */
function sameVerification(
  a: HostUpdateAttemptVerification | undefined,
  b: HostUpdateAttemptVerification | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.mode !== b.mode) return false;
  if (a.mode === "version-only" && b.mode === "version-only") {
    return a.reason === b.reason && a.floor === b.floor;
  }
  return true;
}

// Do not reduce this to a JSON-string comparison. We need to compare the
// transition's semantic value to the decoder's canonical value, not merely
// prove that a second serializer happens to emit the same representation.
//
// EVERY additive optional key belongs here. `recovery`, `claim` and
// `verification` are each droppable or reshapeable by the decoder, and a key
// left out is a key whose divergence this check silently blesses.
function sameRecord(
  a: HostUpdateAttemptRecord,
  b: HostUpdateAttemptRecord,
): boolean {
  return (
    a.schemaVersion === b.schemaVersion &&
    sameAttemptIdentity(attemptIdentityOf(a), attemptIdentityOf(b)) &&
    a.trigger === b.trigger &&
    a.targetVersion === b.targetVersion &&
    a.phase === b.phase &&
    a.execution === b.execution &&
    a.continuation === b.continuation &&
    sameNullableProgress(a.progress, b.progress) &&
    a.startedAt === b.startedAt &&
    a.updatedAt === b.updatedAt &&
    a.completedAt === b.completedAt &&
    sameNullableError(a.error, b.error) &&
    sameRecovery(a.recovery, b.recovery) &&
    sameClaimBaseline(a.claim, b.claim) &&
    sameVerification(a.verification, b.verification) &&
    a.bootId === b.bootId
  );
}

type EncodedRecord = {
  readonly bytes: string;
  readonly record: HostUpdateAttemptRecord;
};

function encodeValidatedRecord(
  record: HostUpdateAttemptRecord,
  source: Readonly<Record<string, unknown>> | null,
): EncodedRecord | null {
  let bytes: string;
  try {
    const value =
      source === null ? record : { ...source, sequence: record.sequence };
    bytes = `${JSON.stringify(value, null, 2)}\n`;
  } catch {
    return null;
  }
  const decoded = decodeHostUpdateAttempt({ kind: "bytes", text: bytes });
  if (decoded.kind !== "valid" || !sameRecord(record, decoded.value)) {
    return null;
  }
  return { bytes, record: decoded.value };
}

/**
 * Commit one transition-derived record to the handle's canonical
 * `update-attempt.json`. A public parked-target change takes two
 * writes: commit `supersede`, then make a separate `create` claim over the
 * terminal evidence. A crash between them therefore cannot erase the old
 * target's durable outcome.
 */
export async function commitAttemptMutation(
  options: CommitAttemptMutationOptions,
): Promise<AttemptCommitOutcome> {
  // Types disappear at the JavaScript boundary. Keep evidence-bound writes
  // behind the executor even for structural JavaScript input.
  const normalized = normalizeMutationIntent(options.intent);
  if (normalized === null) return rejectedWithoutRead("intent-invalid");
  if (isExecutorOnlyMutationIntent(normalized)) {
    return rejectedWithoutRead("intent-not-legal");
  }
  return commitAttemptMutationInternal({
    handle: options.handle,
    intent: normalized,
  });
}

/**
 * Direct-module executor-only mutation channel. Its importer boundary is
 * enforced by the contender architecture gate, while the executor facade
 * supplies the live capability and evidence ownership for recoveries,
 * recovery-derived supersedes, and exact terminal completion.
 */
export async function commitExecutorOnlyAttemptMutation(
  options: CommitExecutorOnlyAttemptMutationOptions,
): Promise<AttemptCommitOutcome> {
  return commitAttemptMutationInternal(options);
}

async function commitAttemptMutationInternal(options: {
  readonly handle: UpdateAttemptLockHandle;
  readonly intent: AttemptMutationIntent;
}): Promise<AttemptCommitOutcome> {
  const leaseOutcome = acquireAttemptMutationLease(options.handle);
  if (leaseOutcome.kind !== "leased") {
    return rejectedWithoutRead(
      leaseOutcome.kind === "not-issued"
        ? "handle-not-issued"
        : "handle-released",
    );
  }

  const { lease } = leaseOutcome;
  try {
    const preOwnership = await ownershipRejection(options.handle);
    if (preOwnership !== null) return rejectedWithoutRead(preOwnership);

    const intent = normalizeMutationIntent(options.intent);
    if (intent === null) return rejectedWithoutRead("intent-invalid");

    const canonical = await readRecordAtPath(lease.recordPath);
    if (
      canonical.kind === "corrupt" ||
      canonical.kind === "unreadable" ||
      canonical.kind === "unsupported-version"
    ) {
      return { kind: "rejected", reason: "record-fail-closed", canonical };
    }
    const next = recomputeIntent(canonical, intent);
    if (next === null) {
      return { kind: "rejected", reason: "intent-not-legal", canonical };
    }
    // Serialize once, then make the decoder validate THOSE exact bytes before
    // the rename. The bytes subsequently fsynced and renamed are therefore
    // exactly the record the transition authorized, not a second invocation
    // of a caller-controlled serializer.
    const encoded = encodeValidatedRecord(
      writtenInBoot(next, await currentBootId()),
      null,
    );
    if (encoded === null) {
      return { kind: "rejected", reason: "intent-invalid", canonical };
    }

    return await commitEncodedRecord(
      options.handle,
      lease.recordPath,
      canonical,
      encoded,
    );
  } finally {
    lease.release();
  }
}

/** `record` as this boot writes it, whichever boot the one before it was from. */
function writtenInBoot(
  record: HostUpdateAttemptRecord,
  bootId: string | null,
): HostUpdateAttemptRecord {
  const { bootId: _previous, ...rest } = record;
  return bootId === null ? rest : { ...rest, bootId };
}

async function commitEncodedRecord(
  handle: UpdateAttemptLockHandle,
  recordPath: string,
  canonical: HostUpdateAttemptRead,
  encoded: EncodedRecord,
): Promise<AttemptCommitOutcome> {
  // The lease prevents our release from removing this lock after this check
  // but before rename. A stale-break by another process is still detected
  // here by token ownership, so both independent authority failures close.
  const postOwnership = await ownershipRejection(handle);
  if (postOwnership !== null) {
    return { kind: "rejected", reason: postOwnership, canonical };
  }

  let written: RawWriteOutcome;
  try {
    written = await writeRecordAtomic(recordPath, encoded.bytes);
  } catch (err) {
    if (err instanceof AttemptRecordDurabilityError) {
      return {
        kind: "durability-unverified",
        cause: err.cause,
        canonical: await readRecordAtPath(recordPath),
      };
    }
    // Every other throw out of `writeRecordAtomic` (mkdir, temp open/write/
    // fsync, the rename itself) happened BEFORE a durable rename could
    // land, so the canonical record is unchanged — but the callers of
    // `deps.commit` await an outcome and switch on `kind`; a raw rejection
    // here would bypass their activation-result handling entirely. Fold it
    // into the same conservative arm: do not proceed, evidence attached.
    return {
      kind: "durability-unverified",
      cause: `record-write-failed:${errorCode(err) ?? String(err)}`,
      canonical: await readRecordAtPath(recordPath),
    };
  }
  if (written.kind === "refused") {
    return { kind: "rejected", reason: "record-path-refused", canonical };
  }
  const reread = await readRecordAtPath(recordPath);
  if (reread.kind !== "valid" || !sameRecord(encoded.record, reread.value)) {
    // The rename completed, but returning success would authorize a caller
    // to act on a record we cannot positively prove is the exact canonical
    // value just validated. This is the same operational posture as an
    // unverifiable directory sync: preserve the evidence, do not proceed.
    return {
      kind: "durability-unverified",
      cause: "post-write-roundtrip-mismatch",
      canonical: reread,
    };
  }
  return {
    kind: "committed",
    record: reread.value,
    identity: attemptIdentityOf(reread.value),
  };
}

type ParkSequenceRefusal = Extract<ParkSequenceTransition, { kind: "refused" }>;

export type ParkSequenceAdvanceOutcome =
  | Extract<ParkSequenceTransition, { kind: "advanced" }>
  | {
      readonly kind: "refused";
      readonly reason:
        | ParkSequenceRefusal["reason"]
        | "not-admitted"
        | "lock-not-live"
        | "record-unavailable"
        | "io-error";
    };

const pendingParkAdvances = new WeakMap<
  UpdateAttemptLockHandle,
  Promise<ParkSequenceAdvanceOutcome>
>();

/** Internal store channel for the lifecycle teardown capability. */
export async function advanceParkSequenceUnderLock(
  handle: UpdateAttemptLockHandle,
  expected: HostUpdateAttemptIdentity,
): Promise<ParkSequenceAdvanceOutcome> {
  let normalized: HostUpdateAttemptIdentity | null;
  try {
    normalized = normalizeIdentity(expected);
  } catch {
    normalized = null;
  }
  const position = normalized;
  if (position === null)
    return { kind: "refused", reason: "position-mismatch" };

  // A lease pins the holder until release. Serializing its calls also makes
  // two concurrent fences of the same position compare against different reads.
  const previous = pendingParkAdvances.get(handle) ?? Promise.resolve();
  const pending = previous.then(() => commitParkSequence(handle, position));
  pendingParkAdvances.set(handle, pending);
  try {
    return await pending;
  } finally {
    if (pendingParkAdvances.get(handle) === pending) {
      pendingParkAdvances.delete(handle);
    }
  }
}

async function commitParkSequence(
  handle: UpdateAttemptLockHandle,
  expected: HostUpdateAttemptIdentity,
): Promise<ParkSequenceAdvanceOutcome> {
  const leaseOutcome = acquireAttemptMutationLease(handle);
  if (leaseOutcome.kind !== "leased") {
    return { kind: "refused", reason: "lock-not-live" };
  }
  const { lease } = leaseOutcome;
  try {
    if ((await ownershipRejection(handle)) !== null) {
      return { kind: "refused", reason: "lock-not-live" };
    }
    const opened = await readRegularFileNoFollow(lease.recordPath);
    if (opened.kind !== "text") {
      return { kind: "refused", reason: "record-unavailable" };
    }
    const canonical = decodeHostUpdateAttempt({
      kind: "bytes",
      text: opened.text,
    });
    if (canonical.kind !== "valid") {
      return { kind: "refused", reason: "record-unavailable" };
    }
    const next = advanceParkSequence(canonical.value, expected);
    if (next.kind === "refused") return next;

    // Preserve even fields this version of the decoder does not recognize.
    const source: unknown = JSON.parse(opened.text);
    if (!isObjectRecord(source)) {
      return { kind: "refused", reason: "record-unavailable" };
    }
    const encoded = encodeValidatedRecord(next.record, source);
    if (encoded === null) return { kind: "refused", reason: "io-error" };
    const commit = await commitEncodedRecord(
      handle,
      lease.recordPath,
      canonical,
      encoded,
    );
    if (commit.kind === "rejected" && commit.reason !== "record-path-refused") {
      return { kind: "refused", reason: "lock-not-live" };
    }
    return commit.kind === "committed"
      ? { kind: "advanced", record: commit.record }
      : { kind: "refused", reason: "io-error" };
  } finally {
    lease.release();
  }
}

export type AttemptPruneRejection =
  | AttemptMutationRejection
  | "not-terminal"
  | "not-expired"
  | "expectation-mismatch"
  | "remove-failed";

export type AttemptDiscardOutcome =
  | { readonly kind: "discarded" }
  | {
      readonly kind: "rejected";
      readonly reason: AttemptMutationRejection | "remove-failed";
    };

export type AttemptPruneOutcome =
  | { readonly kind: "pruned" }
  | {
      readonly kind: "rejected";
      readonly reason: AttemptPruneRejection;
      readonly canonical: HostUpdateAttemptRead;
    };

export interface PruneTerminalAttemptRecordOptions {
  readonly handle: UpdateAttemptLockHandle;
  /** The exact retained terminal record the caller intends to drop. */
  readonly expected: HostUpdateAttemptIdentity;
  /** The caller controls only observation time, never retention policy. */
  readonly nowMs: number;
}

/** Retention cleanup is an explicit, handle-bound `prune` mutation intent. */
export async function pruneTerminalAttemptRecord(
  options: PruneTerminalAttemptRecordOptions,
): Promise<AttemptPruneOutcome> {
  const leaseOutcome = acquireAttemptMutationLease(options.handle);
  if (leaseOutcome.kind !== "leased") {
    return rejectedPruneWithoutRead(
      leaseOutcome.kind === "not-issued"
        ? "handle-not-issued"
        : "handle-released",
    );
  }

  const { lease } = leaseOutcome;
  try {
    const preOwnership = await ownershipRejection(options.handle);
    if (preOwnership !== null) return rejectedPruneWithoutRead(preOwnership);

    const canonical = await readRecordAtPath(lease.recordPath);
    if (canonical.kind !== "valid") {
      return { kind: "rejected", reason: "record-fail-closed", canonical };
    }
    if (
      !sameAttemptIdentity(attemptIdentityOf(canonical.value), options.expected)
    ) {
      return { kind: "rejected", reason: "expectation-mismatch", canonical };
    }
    if (canonical.value.execution !== "terminal") {
      return { kind: "rejected", reason: "not-terminal", canonical };
    }
    if (!isTerminalRetentionExpired(canonical.value, options.nowMs)) {
      return { kind: "rejected", reason: "not-expired", canonical };
    }

    const postOwnership = await ownershipRejection(options.handle);
    if (postOwnership !== null) {
      return { kind: "rejected", reason: postOwnership, canonical };
    }
    return (await removeRecordFile(lease.recordPath, null))
      ? { kind: "pruned" }
      : { kind: "rejected", reason: "remove-failed", canonical };
  } finally {
    lease.release();
  }
}

export interface DiscardAttemptRecordForUninstallOptions {
  readonly handle: UpdateAttemptLockHandle;
}

/**
 * Drop the canonical record because the install it describes is being REMOVED.
 *
 * This is the uninstall's counterpart to `pruneTerminalAttemptRecord`, and it
 * exists so `host uninstall` does not need a raw `rm` on the record path. The
 * banner at the top of this module is the whole reason: a caller that unlinks
 * the record itself performs no check AT THE POINT OF THE WRITE, and the gap
 * is real rather than theoretical - a handle can outlive its lock without
 * anyone releasing it, because a contender that positively proved the
 * PUBLISHED holder dead breaks the lock and takes it, and nothing notifies the
 * original holder (see `lock.ts`). An uninstall that lost its lock that way and
 * then unlinked would delete the NEW owner's live attempt.
 *
 * "Published holder" rather than "this process" is the load-bearing
 * distinction, and it is what made the race reachable rather than academic:
 * under the root maintenance lease the published identity is the supervisor
 * CHILD (and its actuator group), while the uninstall itself runs inline in the
 * CLI. Death of that child is therefore proof about an identity that is not the
 * one doing the work, so the lock could be broken while this process was very
 * much alive and mid-uninstall. The lease now publishes the executing process
 * for the duration of an in-process action, which is what closes it; see
 * `handleRootExecutorRequest` in the CLI's `host-maintenance-lease.ts`.
 *
 * So it takes the mutation lease and re-verifies ownership immediately before
 * the unlink, exactly like every other mutation here. What it deliberately
 * does NOT require is what `pruneTerminalAttemptRecord` requires - terminal
 * execution, elapsed retention, a matching expected identity - because an
 * uninstall is not retention policy: whatever the record says, the tree it
 * describes is going away, and the caller cannot know the identity of a park
 * some earlier invocation wrote.
 *
 * ## What this does NOT close
 *
 * The ownership check and the unlink are still not one atomic step:
 * `removeRecordFile` awaits `classifyPath` (and the removal barrier) before
 * `rm`, so a takeover landing inside those awaits would still have its fresh
 * record deleted. What has changed is that no caller can now REACH that
 * window: a break requires positive proof the published holder is dead, and
 * every route into this function publishes the process running it. The
 * residual is a shape, not a reachable path, and it is a property of this
 * module rather than of this function - `pruneTerminalAttemptRecord` has the
 * identical check-then-unlink structure.
 *
 * Two consequences worth keeping in view. Prune is guarded by an
 * expected-identity, terminal and retention check where this is not, so if a
 * future caller did reopen the window, losing the race costs more here.
 * And the guarantee is upheld by the CALLER's publication discipline, not by
 * this module - an atomic compare-and-unlink primitive would make it local,
 * and that work is tracked separately.
 *
 * An unreadable or already-absent record is `discarded`, not a rejection:
 * removal is the goal, and a record that cannot be parsed is exactly what an
 * uninstall should be free to clear.
 */
export async function discardAttemptRecordForUninstall(
  options: DiscardAttemptRecordForUninstallOptions,
): Promise<AttemptDiscardOutcome> {
  const leaseOutcome = acquireAttemptMutationLease(options.handle);
  if (leaseOutcome.kind !== "leased") {
    return {
      kind: "rejected",
      reason:
        leaseOutcome.kind === "not-issued"
          ? "handle-not-issued"
          : "handle-released",
    };
  }

  const { lease } = leaseOutcome;
  try {
    // ONE check, immediately before the unlink. `pruneTerminalAttemptRecord`
    // checks on both sides because it reads and compares canonical identity
    // in between; this operation deliberately reads nothing (it needs no
    // identity - the tree is going away whatever the record says), so a
    // second check with nothing between the two would add a failure mode
    // (`lock-indeterminate` on either read) without adding safety. What the
    // banner demands is a check AT the point of the write, and this is it.
    const ownership = await ownershipRejection(options.handle);
    if (ownership !== null) return { kind: "rejected", reason: ownership };
    return (await removeRecordFile(lease.recordPath, null))
      ? { kind: "discarded" }
      : { kind: "rejected", reason: "remove-failed" };
  } finally {
    lease.release();
  }
}

function recomputeIntent(
  canonical: HostUpdateAttemptRead,
  intent: AttemptMutationIntent,
): HostUpdateAttemptRecord | null {
  if (intent.kind === "retire-park") {
    if (canonical.kind !== "valid") return null;
    return retireParkedAttempt(
      canonical.value,
      intent.expected,
      intent.continuation,
      intent.installGeneration,
      intent.nowIso,
    );
  }
  if (intent.kind === "advance") {
    if (canonical.kind !== "valid") return null;
    const result = advanceAttempt(canonical.value, intent.held, intent.advance);
    return result.kind === "advanced" ? result.record : null;
  }

  if (intent.kind === "recover") {
    if (canonical.kind !== "valid") return null;
    const decision = decideAttemptRecovery({
      current: canonical.value,
      request: intent.recovery,
      // The handle was freshly ownership-checked immediately before this
      // canonical read. `acquireUpdateAttemptLock` grants it only after a
      // positive no-live-holder outcome; an indeterminate prior holder never
      // reaches this mutation path.
      holder: { kind: "recovery-lock-held" },
    });
    return decision.kind === "refuse" || decision.kind === "supersede"
      ? null
      : decision.record;
  }

  if (intent.kind === "supersede" && intent.recovery !== undefined) {
    if (canonical.kind !== "valid") return null;
    if (
      intent.recovery.requestedTargetVersion !== intent.request.targetVersion ||
      intent.recovery.action !== intent.request.action
    ) {
      return null;
    }
    const recovery = decideAttemptRecovery({
      current: canonical.value,
      request: intent.recovery,
      holder: { kind: "recovery-lock-held" },
    });
    return recovery.kind === "supersede" ? recovery.record : null;
  }

  let current = canonical;
  let request = intent.request;
  if (intent.kind === "replace-automatic-park") {
    // The previous attempt must remain resumable until the new park is
    // durable. Derive the normal supersede and create without publishing
    // either intermediate record.
    if (canonical.kind !== "valid") return null;
    const previous = canonical.value;
    const { claim, expected, targetVersion } = request;
    if (
      previous.trigger !== "automatic" ||
      previous.phase !== "waiting-for-work" ||
      previous.continuation !== "resume-apply" ||
      previous.claim === undefined ||
      expected === null ||
      !sameAttemptIdentity(attemptIdentityOf(previous), expected) ||
      request.trigger !== "automatic" ||
      claim === null ||
      claim.allowDowngrade ||
      claim.acceptStoreFormatLoss ||
      claim.stageFingerprint === previous.claim.stageFingerprint ||
      claim.installGeneration !== previous.claim.installGeneration ||
      claim.installedVersion !== previous.claim.installedVersion ||
      !isStrictlyNewerHostVersion(targetVersion, previous.targetVersion) ||
      !isStrictlyNewerHostVersion(targetVersion, claim.installedVersion)
    ) {
      return null;
    }
    request = { ...request, expected: null };
    const superseded = decideAttemptClaim({
      current,
      request,
      holder: { kind: "held-by-self" },
    });
    if (superseded.kind !== "supersede") return null;
    current = { ...canonical, value: superseded.record };
  }

  const decision = decideAttemptClaim({
    current,
    request,
    holder: { kind: "held-by-self" },
  });
  if (
    intent.kind === "park-staged-apply" ||
    intent.kind === "replace-automatic-park"
  ) {
    if (
      decision.kind !== "create" ||
      request.action !== "start" ||
      (intent.kind === "park-staged-apply" && request.trigger !== "manual") ||
      request.expected !== null ||
      request.initialPhase !== "preparing" ||
      request.initialContinuation !== null ||
      request.claim === null ||
      request.claim.stageFingerprint === null
    )
      return null;
    const parked = advanceAttempt(
      decision.record,
      attemptIdentityOf(decision.record),
      {
        phase: "waiting-for-work",
        continuation: "resume-apply",
        progress: null,
        error: null,
        claimRefresh: null,
        verification: null,
        nowIso: intent.request.nowIso,
      },
    );
    // Publish just the resulting park. An interrupted write cannot expose a
    // preparing attempt with no actuator to recover.
    return parked.kind === "advanced" ? parked.record : null;
  }
  if (decision.kind !== intent.kind) return null;
  return decision.record;
}

function rejectedWithoutRead(
  reason: AttemptMutationRejection,
): AttemptCommitOutcome {
  return {
    kind: "rejected",
    reason,
    canonical: { kind: "unreadable", cause: "not-read" },
  };
}

function rejectedPruneWithoutRead(
  reason: AttemptMutationRejection,
): AttemptPruneOutcome {
  return {
    kind: "rejected",
    reason,
    canonical: { kind: "unreadable", cause: "not-read" },
  };
}

async function ownershipRejection(
  handle: UpdateAttemptLockHandle,
): Promise<AttemptMutationRejection | null> {
  const ownership = await verifyAttemptLockOwnership(handle);
  switch (ownership.kind) {
    case "owned":
      return null;
    case "not-issued":
      return "handle-not-issued";
    case "released":
      return "handle-released";
    case "lost":
      return "lock-lost";
    case "indeterminate":
      return "lock-indeterminate";
  }
}
