import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import {
  readHostInstallRecordAtPath,
  type HostInstallRecord,
} from "@traycer/protocol/config/installation";
import { currentBootId } from "@traycer/protocol/config/boot-id";
import { executableState } from "../host-version/file-sha256";
import { encodeInstallGeneration } from "../host-version/install-generation";
import {
  advanceParkSequenceUnderLock,
  commitAttemptMutation,
  commitExecutorOnlyAttemptMutation,
  discardAttemptRecordForUninstall,
  discardCorruptAttemptRecord,
  pruneTerminalAttemptRecord,
  readUpdateAttemptRecord,
  readUpdateAttemptRecordProvingAbsence,
  type AttemptCommitOutcome,
  type AttemptDiscardOutcome,
  type AttemptMutationIntent,
  type ParkSequenceAdvanceOutcome,
  type PublicAttemptMutationIntent,
} from "./store";
import type { HostUpdateAttemptRead } from "./decode";
import type { HostUpdateAttemptVerification } from "./record";
import {
  acquireUpdateAttemptLock,
  probeAttemptHolder,
  verifyAttemptLockOwnership,
  rebindAttemptLockLiveness,
  type AttemptLockLivenessPublication,
  type LockMetadata,
  type UpdateAttemptLockHandle,
} from "./lock";
import { readLockHolder } from "../host-lock/cross-process-lock";
import {
  attemptIsFromAnotherBoot,
  deriveAttemptLiveness,
  RECOMMENDED_ATTEMPT_STALENESS_MS,
} from "./liveness";
import type {
  HostUpdateAttemptIdentity,
  HostUpdateAttemptRecord,
} from "./record";
import { attemptIdentityOf, sameAttemptIdentity } from "./record";
import { updateAttemptLockPath } from "./paths";
import {
  isHostHomeBlockedByFile,
  UpdateHostHomeUnusableError,
} from "./host-home-unusable";

/**
 * The only non-update paths allowed through the contender boundary.
 *
 * New names are intentionally a source change here, rather than an arbitrary
 * string at a caller. Every exemption must state what it does when a durable
 * nonterminal attempt exists; that keeps a future repair or prefetch from
 * silently becoming a parallel updater.
 */
export type UpdateMaintenanceExemption =
  | "stage-maintenance"
  /**
   * ONE STEP of an uninstall that is not itself a removal: the packaged-macOS
   * login-item bootout (`unregisterHostLoginItemWithAttempt`) that Desktop's
   * Settings uninstall and Danger-Zone remove run before streaming the CLI.
   *
   * It removes nothing and rewrites no record, so it has NO whole-product
   * argument and refuses over a durable nonterminal attempt. Admitting it
   * would unregister the login item and then, if the teardown that follows
   * failed, leave a host that will not relaunch beside a park nothing can
   * reach. The removal that DOES have the argument contends separately,
   * inside the CLI process, as `host-uninstall-maintenance`.
   */
  | "uninstall-maintenance"
  /**
   * `host uninstall` REMOVING the whole install: the CLI command, and the
   * teardown the internal scripts drive through the maintenance lease.
   *
   * It takes the install tree the record describes away and discards the
   * record with it, so a resumed holder has no end state left to disagree
   * about - the whole-product criterion documented on the `allow` arm in
   * `dispositionFor`. Deliberately distinct from `uninstall-maintenance`
   * above, which is only a login-item step and keeps refusing.
   */
  | "host-uninstall-maintenance"
  | "service-maintenance"
  | "desktop-activation-maintenance"
  /**
   * The internal cloud-install script REPLACING the whole desktop .app
   * bundle - `scripts/desktop-install-cloud.js`, the operation behind
   * `make install-desktop{,-staging,-production}`.
   *
   * Deliberately its own name rather than a widening of
   * `desktop-activation-maintenance`, which it used to share, and the split
   * is not cosmetic: that name is ALSO
   * `runLockedMacActivationCycle`'s, which backs `applyStaged` and
   * `activateInstalled`. Those two APPLY BYTES, so admitting them beside a
   * park would put a second actor on the work the park itself is waiting to
   * do. It is also `runPendingLoginItemRevisionCycle`'s, which stamps the
   * install generation inside the lock - the very field a park's `claim` is
   * validated against, the same hazard `supervisor-relaunch-maintenance`
   * documents for `host stamp-runtime`. Both must keep refusing.
   *
   * This operation does neither. It quits the app, stops an IDLE host
   * (`shouldBootoutHostForInstall` independently declines to touch a busy
   * one), boots out its LaunchAgent, writes a `{pending, writtenAt}` marker,
   * and swaps the bundle in `/Applications`. It never writes `install/`,
   * never promotes staged bytes, and never stamps an install identity - so
   * the record it steps over stays exactly as it was. Nothing reconciles it
   * on the next launch: no `host ensure` runs under `attempt-executor`. The
   * park stands for its own continuation, and the next launch's start of the
   * host it stopped is admitted as the supervisor's relaunch is
   * (`withSupervisorRelaunchContender`), from the desktop's packaged-macOS
   * `convergeReady` - so only a park that relaunch admits comes back up.
   *
   * **With a durable nonterminal attempt it therefore ALLOWS**, on the same
   * reasoning as `host-uninstall-maintenance` and stated in full on that arm
   * in `dispositionFor`: the criterion is IDEMPOTENCE, not the absence of a
   * live holder. Do not restate this as "a running update answers `busy`
   * first" - contention cannot exclude a holder that is alive but momentarily
   * outside the lock. It allows because replacing the whole product leaves a
   * resumed holder no end state to disagree about. Refusing it instead meant
   * one parked update - the ROUTINE outcome of updating a busy host - made a
   * developer machine un-reinstallable as well as un-uninstallable.
   */
  | "desktop-install-maintenance"
  | "runtime-repair-maintenance"
  /**
   * The supervisor's own relaunch: an OS service manager (or a crash
   * relaunch) running a plain `host start`. Deliberately its own name rather
   * than a widening of `runtime-repair-maintenance`, which it used to share:
   * that name is also `host stamp-runtime`'s, and stamping the runtime
   * identity while a park stands would move the very install generation the
   * park's claim is validated against.
   *
   * **With a durable nonterminal attempt it REFUSES**, exactly as
   * `runtime-repair-maintenance` does, with two parked exceptions where the
   * relaunch IS the attempt's own next step rather than a parallel updater:
   *
   *  - `waiting-for-work` - no bytes are placed, so what comes up is the
   *    currently installed host, the same one this park was created under.
   *    The reconciler resumes the park at the idle edge as it already does.
   *  - an activation park the restart already satisfied: a
   *    `waiting-to-activate` attempt whose target is the version already
   *    INSTALLED, and whose claim still matches that install. The park exists
   *    because a busy host deferred the restart, and a busy condition cannot
   *    survive the reboot that is asking for admission here.
   *
   *    Ticket 07's reconciler names the same state from the other side, as "a
   *    `waiting-to-activate` attempt whose target is the version this host is
   *    already running". The two vantage points are deliberate, not a drift:
   *    the reconciler compares the RUNNING version because it executes inside
   *    a live host; this admission compares the INSTALL RECORD because at
   *    admission time nothing is running - that is the condition it exists to
   *    resolve.
   *
   * ACTIVE records are judged by `supervisorRelaunchOverActive`: the
   * placed-byte shapes whose own next act is this start, and a pre-placement
   * (`downloading` / `preparing`) record whose updater died - stale and
   * unheld, the §1.5 `interrupted` verdict.
   *
   * It never creates, advances, or terminalizes a record - it holds no
   * capability that could - so the record is closed by the reconciler's
   * evidence pass, never from the supervisor.
   */
  | "supervisor-relaunch-maintenance"
  /**
   * Stop or unregister the installed host, or explicitly register the
   * same install again. A parked update has no live mutation to block
   * these actions. They do not replace installed bytes or the park.
   *
   * **With a durable nonterminal attempt it REFUSES**, with two parked
   * exceptions, and the exceptions are an upgrade applied by
   * `dispositionForAttempt`, never a different base answer:
   *
   *  - `waiting-for-work` ALLOWS, and `waiting-to-activate` allows exactly
   *    where `supervisor-relaunch-maintenance` would admit the start that
   *    brings the host back (`withLifecycleTeardownContender` requires the
   *    same install reader). A park has no holder mid-segment: resuming one
   *    is a claim that takes this same attempt lock, so while this contender
   *    holds it and reads a park, nobody is inside a swap. The existing
   *    install can still start through `supervisor-relaunch-maintenance`,
   *    with the park untouched for the host to resume. A park with no claim,
   *    no readable install, or an install that no longer matches is refused
   *    here too: stopping it would leave a host no start
   *    could ever bring back, while leaving it up is recoverable.
   *  - Every ACTIVE phase refuses, including the placed-byte ones a
   *    supervisor relaunch admits: these actions must never run inside a swap,
   *    and an active record may have a live holder momentarily outside the
   *    lock (see `supervisorRelaunchOverActive`).
   *
   * The criterion is the one `supervisor-relaunch-maintenance`'s parked arm
   * uses. A park's next act needs a claim that takes this same lock.
   */
  | "lifecycle-teardown-maintenance"
  /**
   * User-confirmed restart/doctor recovery. This performs only the existing
   * service/process recovery edge; it neither creates nor advances a v2
   * attempt and is deliberately distinct from Desktop activation.
   */
  | "recovery-maintenance";

/**
 * The local installation facts a supervisor relaunch is admitted against.
 *
 * `installGeneration` is the string `encodeInstallGeneration` returns, never
 * `installId` or any other single field, so it compares byte-equal with the
 * baseline a claim recorded.
 */
export interface SupervisorRelaunchInstalledIdentity {
  readonly installedVersion: string;
  readonly installGeneration: string;
  /** The installed executable is `whole`; reads the entire file. */
  readonly executableMatches: () => Promise<boolean>;
}

/**
 * Reads the live install record. Invoked UNDER the canonical attempt lock and
 * only when the record's phase could admit the relaunch, so the comparison is
 * against what is on disk at the moment of the decision rather than whatever
 * the supervisor happened to read before it contended.
 *
 * `null` when there is no readable install record: unverifiable, so refused.
 */
export type SupervisorRelaunchIdentityReader =
  () => Promise<SupervisorRelaunchInstalledIdentity | null>;

/**
 * The identity every reader above returns, from an install record.
 *
 * ONE mapping for every client that admits a start over a park - the CLI's
 * supervisor relaunch and `host ensure`, and the desktop's packaged-macOS
 * start - so no two of them can disagree about whether the same record admits
 * the same start. `installGeneration` is the RECORD's encoding, never a
 * rebuilt literal: it is compared byte-for-byte with the baseline the park's
 * claim recorded, and a disagreement fails CLOSED, with nothing red anywhere.
 */
export function supervisorRelaunchInstalledIdentityOf(
  record: HostInstallRecord,
): SupervisorRelaunchInstalledIdentity {
  return {
    installedVersion: record.version,
    installGeneration: encodeInstallGeneration(record),
    executableMatches: async () =>
      (await executableState(
        record.executablePath,
        record.executableSha256,
      )) === "whole",
  };
}

/**
 * Read the install record at `installRecordPath` - the same schema read the
 * CLI makes - and map it with {@link supervisorRelaunchInstalledIdentityOf}.
 * `null` when there is no record; a malformed one throws, which refuses the
 * admission it was read for.
 */
export async function readSupervisorRelaunchInstalledIdentityAt(
  installRecordPath: string,
): Promise<SupervisorRelaunchInstalledIdentity | null> {
  const record = await readHostInstallRecordAtPath(installRecordPath);
  return record === null ? null : supervisorRelaunchInstalledIdentityOf(record);
}

/**
 * The compatibility bridge while legacy update execution remains selected.
 * It is deliberately distinct from a maintenance exemption: Ticket 03 must
 * remove this route when schema-v2 execution becomes eligible.
 */
export type UpdateContenderAdmission =
  | "legacy-update-shadow"
  /**
   * The Ticket 03 executor is the only non-legacy actor allowed to claim or
   * reconcile schema-v2 evidence. Its capability is still opaque; only the
   * capability-consuming executor mutation facade below can reach the core.
   */
  | "attempt-executor"
  | UpdateMaintenanceExemption;

export type ActiveAttemptDisposition = "yield" | "refuse" | "allow";

/**
 * A non-mutating policy fact supplied with a live contender capability.
 * Recovery callers must use this instead of re-reading a record after they
 * have decided to act: the action choice is therefore tied to the exact
 * durable attempt evidence admitted under the canonical lock.
 */
export type UpdateRecoveryAction = "restart-current" | "stop-only";

export interface UpdateContenderExecutionContext {
  readonly activeAttempt: HostUpdateAttemptRecord | null;
  readonly recoveryAction: UpdateRecoveryAction;
}

export interface WithUpdateContenderOptions {
  /** Canonical home for both update-attempt resources. */
  readonly hostHomeDir: string;
  /** Diagnostic lock reason. */
  readonly reason: string;
  readonly waitMs: number;
  readonly pollIntervalMs: number;
  /** Ends the wait early, as `busy`. See `AcquireLockOptions.stopWaiting`. */
  readonly stopWaiting?: () => Promise<boolean>;
  /** See `AcquireUpdateAttemptLockOptions.awaitInProcessHolder`. */
  readonly awaitInProcessHolder?: true;
  readonly admission: UpdateContenderAdmission;
}

/**
 * A proof that the callback currently owns the canonical attempt lock.
 *
 * It has no public constructor. Membership in `issuedCapabilities`, plus a
 * fresh token check, closes both object-literal forgery and stale/released
 * handle reuse. It conveys no raw lock handle or arbitrary record authority:
 * only an `attempt-executor` capability may consume it through
 * `commitExecutorAttemptMutation`, which remains canonical-read/recompute
 * bound inside the core.
 */
export interface UpdateMutationCapability {
  readonly hostHomeDir: string;
}

/**
 * One-shot parent-to-supervisor proof. It conveys no mutation authority to
 * the supervisor: it merely proves that the named parent still owns the
 * canonical lock while the OS service manager reaches `host start`.
 */
export interface UpdateMutationCapabilityAdoption {
  readonly hostHomeDir: string;
  readonly holder: LockMetadata;
}

/** Facts held only inside the CLI verifier's lexical completion callback. */
interface ExecutorCompletionObservation {
  readonly expected: {
    readonly attemptId: string;
    readonly generation: number;
    readonly sequence: number;
  };
  readonly targetVersion: string;
  readonly runningVersion: string;
  readonly runningOwner: "host-home-bound";
  /**
   * How the live verifier actually proved this host (Q1), carried on the
   * SEALED proof rather than reconstructed at the write.
   *
   * It travels here for the same reason every other fact on this observation
   * does: the verifier derived it under the inner CLI lock, and a value
   * re-derived at the durable edge would be a second opinion about a host
   * nobody is looking at any more. It is not normalizable from a serialized
   * intent either - see `normalizeAdvance` - so an intent that arrived as data
   * cannot claim a verification it never performed.
   */
  readonly verification: HostUpdateAttemptVerification;
  readonly nowIso: string;
}

declare const verifiedExecutorCompletionProofBrand: unique symbol;

/**
 * A single-use runtime-branded terminal proof. It remains private with its
 * facts in this module's `WeakMap`; no caller can manufacture, retain, or
 * consume it outside the immediate session-owned write.
 */
interface VerifiedExecutorCompletionProof {
  readonly [verifiedExecutorCompletionProofBrand]: true;
}

/**
 * Internal capability-scoped terminal writer supplied only to the CLI's
 * trusted executor bridge. It is intentionally absent from the public barrel;
 * architecture enforcement permits its direct import only in that bridge.
 */
export interface ExecutorCompletionSession {
  complete(
    observation: ExecutorCompletionObservation,
  ): Promise<AttemptCommitOutcome>;
  revoke(): Promise<void>;
}

/**
 * How a capability holds its authority.
 *
 * `held` owns the canonical lock through a handle. `adopted` owns nothing: it
 * carries only a one-shot proof that some OTHER live process holds the lock,
 * and it re-validates that proof against disk on every verification.
 *
 * Making these two arms of one union - rather than one shape with a nullable
 * handle - is what enforces Ruling 1 structurally. Every record writer below
 * reaches its handle through `heldCapabilityState`, so an adopted capability
 * cannot reach a writer at all: not by policy, but because there is no handle
 * on that arm to pass. The child also has no way to release, break, or rebind
 * the parent's lock for the same reason.
 */
type CapabilityState =
  | {
      readonly kind: "held";
      readonly handle: UpdateAttemptLockHandle;
      readonly hostHomeDir: string;
      readonly admission: UpdateContenderAdmission;
    }
  | {
      readonly kind: "adopted";
      readonly adoption: UpdateMutationCapabilityAdoption;
      readonly hostHomeDir: string;
      /**
       * `attempt-executor` is unrepresentable here. An adopted child performs
       * install-tree and service work under its parent's segment; the parent
       * remains the sole author of the durable record.
       */
      readonly admission: Exclude<UpdateContenderAdmission, "attempt-executor">;
    };

type HeldCapabilityState = Extract<CapabilityState, { readonly kind: "held" }>;

const issuedCapabilities = new WeakSet<UpdateMutationCapability>();
const capabilityStates = new WeakMap<
  UpdateMutationCapability,
  CapabilityState
>();
const verifiedExecutorCompletionProofs = new WeakMap<
  object,
  ExecutorCompletionObservation
>();

export type UpdateMutationCapabilityVerdict =
  | { readonly kind: "live" }
  | { readonly kind: "not-issued" }
  | { readonly kind: "wrong-host-home" }
  | { readonly kind: "released" }
  | { readonly kind: "lost" }
  | { readonly kind: "indeterminate"; readonly cause: string };

function heldCapabilityState(
  capability: UpdateMutationCapability,
): HeldCapabilityState | null {
  if (!issuedCapabilities.has(capability)) return null;
  const state = capabilityStates.get(capability);
  return state === undefined || state.kind !== "held" ? null : state;
}

/**
 * An adopted capability is live only on CONJUNCTIVE positive proof, re-taken
 * on every call:
 *
 *  1. the recorded holder identity still matches the lock on disk, token, pid,
 *     start time and start identity included; and
 *  2. that holder is still a LIVE process.
 *
 * (1) alone is the trap. A parent that died leaves its lock file behind, so
 * identity keeps matching a holder that no longer exists, and a child would
 * happily actuate on a segment nobody is running. (2) alone is not enough
 * either: a different process could hold the lock by then.
 *
 * The liveness probe is uncached (`cacheTtlMs: 0`) and that is not a
 * performance oversight. `probeAttemptHolder`'s cache exists so fleet status
 * polling does not spawn `tasklist` per host per read - it is sized for a
 * read-only projection. A cached positive verdict can outlive the parent's
 * death by its whole TTL, and authorizing an install-tree mutation on one
 * would be authorizing it on a memory of liveness rather than liveness.
 *
 * Every non-positive shape - no holder, indeterminate, unparseable lock,
 * token mismatch - resolves to not-live. There is no arm here that admits on
 * the absence of contrary evidence.
 */
async function verifyAdoptedCapability(
  state: Extract<CapabilityState, { readonly kind: "adopted" }>,
): Promise<UpdateMutationCapabilityVerdict> {
  const matches = await validateUpdateMutationCapabilityAdoption(
    state.adoption,
    state.hostHomeDir,
  );
  if (!matches) return { kind: "lost" };
  const holder = await probeAttemptHolder({
    hostHomeDir: state.hostHomeDir,
    nowMs: Date.now(),
    cacheTtlMs: 0,
  });
  if (holder.kind === "no-holder") return { kind: "lost" };
  if (holder.kind === "indeterminate") {
    return { kind: "indeterminate", cause: holder.cause };
  }
  const token = state.adoption.holder.token;
  return token !== null && holder.holder.token === token
    ? { kind: "live" }
    : { kind: "lost" };
}

/**
 * Re-check capability ownership at the final mutation/restart boundary.
 * Callers must use this immediately before their injected install-tree or
 * service actuator, not merely when they first planned the operation.
 */
export async function verifyUpdateMutationCapability(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
): Promise<UpdateMutationCapabilityVerdict> {
  if (!issuedCapabilities.has(capability)) return { kind: "not-issued" };
  const state = capabilityStates.get(capability);
  if (state === undefined) return { kind: "not-issued" };
  if (state.hostHomeDir !== resolve(hostHomeDir)) {
    return { kind: "wrong-host-home" };
  }

  if (state.kind === "adopted") return verifyAdoptedCapability(state);

  const ownership = await verifyAttemptLockOwnership(state.handle);
  switch (ownership.kind) {
    case "owned":
      return { kind: "live" };
    case "not-issued":
      return { kind: "not-issued" };
    case "released":
      return { kind: "released" };
    case "lost":
      return { kind: "lost" };
    case "indeterminate":
      return { kind: "indeterminate", cause: ownership.cause };
  }
}

/** Internal supervisor hook; does not mint or transfer capability authority. */
export async function rebindUpdateMutationCapabilityLiveness(
  capability: UpdateMutationCapability,
  pid: number,
  publication: AttemptLockLivenessPublication,
): Promise<void> {
  if (!issuedCapabilities.has(capability)) {
    throw new Error("update mutation capability was not issued");
  }
  const state = heldCapabilityState(capability);
  if (state === null) {
    throw new Error("update mutation capability state was unavailable");
  }
  await rebindAttemptLockLiveness(state.handle, pid, publication);
}

/**
 * The record-write boundary for an executor that holds a capability but no
 * lock handle - which is every executor outside this package, because
 * `withUpdateContender` deliberately hands out the former and never the
 * latter.
 *
 * ## Why it takes `PublicAttemptMutationIntent` and nothing wider
 *
 * The three executor-only intents (`recover`, `advance -> complete`, and a
 * recovery-provenance `supersede`) are absent from this signature by
 * construction, not by a runtime check that a future edit could soften. Each
 * of them is legal only against evidence gathered under an inner lock by the
 * actor that owns the verification segment, and each is reachable only through
 * the two facades below.
 *
 * That split is what lets a second executor exist without a second terminal
 * writer. A packaged-macOS Desktop segment can claim, advance, park and fail
 * its own attempt through here; the terminal states remain the property of an
 * executor that has done the evidence work, and stay unreachable from this
 * entry no matter which admission a caller holds.
 *
 * `attempt-executor` admission is still required: a maintenance or legacy
 * capability must not become a record writer merely because the intent it
 * carries happens to be a public one.
 */
export async function commitAttemptMutationWithCapability(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
  intent: PublicAttemptMutationIntent,
): Promise<AttemptCommitOutcome> {
  if (!issuedCapabilities.has(capability)) {
    throw new Error("update executor capability was not issued");
  }
  const state = heldCapabilityState(capability);
  if (state === null || state.admission !== "attempt-executor") {
    throw new Error("update executor capability was not admitted");
  }
  const verdict = await verifyUpdateMutationCapability(capability, hostHomeDir);
  if (verdict.kind !== "live") {
    throw new Error(`update executor capability is not live (${verdict.kind})`);
  }
  // The public store channel, never the executor-only one. The core still
  // re-reads canonical bytes under the handle lease and recomputes the record
  // from the intent, so this facade contributes the live-capability check and
  // nothing else - it cannot widen what the intent is allowed to express.
  return commitAttemptMutation({ handle: state.handle, intent });
}

/**
 * Discard the canonical record as part of REMOVING the install it describes.
 *
 * The uninstall's one write, and it is a write, which is why it is here and
 * handle-bound rather than an `rm` at the call site: `store.ts`'s banner
 * forbids a raw delete precisely because an unlink performs no check at the
 * point of the write, and a handle can outlive its lock without anyone
 * releasing it. This facade contributes the live-capability check; the core
 * checks ownership once, immediately before the unlink. It reads no canonical
 * bytes and compares no identity - unlike `pruneTerminalAttemptRecord`, which
 * checks on both sides precisely BECAUSE it reads and compares in between.
 *
 * Restricted to `host-uninstall-maintenance` - the admission whose whole
 * justification is that it removes the product. In particular
 * `uninstall-maintenance`, the Desktop login-item STEP, cannot reach it: that
 * operation removes nothing and has no business dropping the record.
 */
export async function discardAttemptRecordWithCapability(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
): Promise<AttemptDiscardOutcome> {
  if (!issuedCapabilities.has(capability)) {
    throw new Error("update uninstall capability was not issued");
  }
  const state = heldCapabilityState(capability);
  if (state === null || state.admission !== "host-uninstall-maintenance") {
    throw new Error("update uninstall capability was not admitted");
  }
  const verdict = await verifyUpdateMutationCapability(capability, hostHomeDir);
  if (verdict.kind !== "live") {
    throw new Error(
      `update uninstall capability is not live (${verdict.kind})`,
    );
  }
  return discardAttemptRecordForUninstall({ handle: state.handle });
}

/** Fence the exact park after a teardown has proved the addressed process gone. */
export async function advanceParkSequenceWithCapability(
  capability: UpdateMutationCapability,
  expected: HostUpdateAttemptIdentity,
): Promise<ParkSequenceAdvanceOutcome> {
  const state = heldCapabilityState(capability);
  if (state === null || state.admission !== "lifecycle-teardown-maintenance") {
    return { kind: "refused", reason: "not-admitted" };
  }
  return advanceParkSequenceUnderLock(state.handle, expected);
}

/**
 * Capability-consuming durable mutation boundary for the schema-v2 executor.
 *
 * This is intentionally narrower than `commitAttemptMutation`: callers never
 * receive the lock handle and maintenance/legacy capabilities cannot turn
 * into record writers. The core rechecks ownership and recomputes the intent
 * from canonical bytes; this facade supplies the final live-capability check
 * that binds that write to the executor's outer segment.
 */
export async function commitExecutorAttemptMutation(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
  intent: Exclude<AttemptMutationIntent, { readonly kind: "recover" }>,
): Promise<AttemptCommitOutcome> {
  if (!issuedCapabilities.has(capability)) {
    throw new Error("update executor capability was not issued");
  }
  const state = heldCapabilityState(capability);
  if (state === null || state.admission !== "attempt-executor") {
    throw new Error("update executor capability was not admitted");
  }
  const verdict = await verifyUpdateMutationCapability(capability, hostHomeDir);
  if (verdict.kind !== "live") {
    throw new Error(`update executor capability is not live (${verdict.kind})`);
  }
  if (intent.kind === "advance") {
    if (intent.advance.phase === "complete") {
      throw new Error(
        "executor completion requires exact running-version verification",
      );
    }
    return commitAttemptMutation({
      handle: state.handle,
      intent: {
        kind: "advance",
        held: intent.held,
        advance: {
          ...intent.advance,
          phase: intent.advance.phase,
        },
      },
    });
  }
  if (intent.kind === "supersede") {
    if (intent.recovery !== undefined) {
      return commitExecutorOnlyAttemptMutation({
        handle: state.handle,
        intent: {
          kind: "supersede",
          request: intent.request,
          recovery: intent.recovery,
        },
      });
    }
    return commitAttemptMutation({
      handle: state.handle,
      intent: { kind: "supersede", request: intent.request },
    });
  }
  if (
    intent.kind === "park-staged-apply" ||
    intent.kind === "replace-automatic-park" ||
    intent.kind === "retire-park"
  ) {
    return commitExecutorOnlyAttemptMutation({ handle: state.handle, intent });
  }
  return commitAttemptMutation({ handle: state.handle, intent });
}

/**
 * Internal recovery writer. It deliberately stays out of the public barrel:
 * only the CLI executor's verifier-owned bridge may submit the evidence-bound
 * `recover` intent after its inner CLI-lock observation.
 */
export async function commitExecutorRecoveryMutation(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
  intent: Extract<AttemptMutationIntent, { readonly kind: "recover" }>,
): Promise<AttemptCommitOutcome> {
  if (!issuedCapabilities.has(capability)) {
    throw new Error("update executor capability was not issued");
  }
  const state = heldCapabilityState(capability);
  if (state === null || state.admission !== "attempt-executor") {
    throw new Error("update executor capability was not admitted");
  }
  const verdict = await verifyUpdateMutationCapability(capability, hostHomeDir);
  if (verdict.kind !== "live") {
    throw new Error(`update executor capability is not live (${verdict.kind})`);
  }
  return commitExecutorOnlyAttemptMutation({ handle: state.handle, intent });
}

/**
 * Seal facts that the live CLI verifier just derived under its inner CLI lock.
 * The opaque result contains no readable evidence and is valid exactly once
 * for the same issued executor capability/host-home pair.
 */
async function sealVerifiedExecutorCompletion(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
  evidence: ExecutorCompletionObservation,
): Promise<VerifiedExecutorCompletionProof> {
  if (!issuedCapabilities.has(capability)) {
    throw new Error("update executor capability was not issued");
  }
  const state = heldCapabilityState(capability);
  if (state === null || state.admission !== "attempt-executor") {
    throw new Error("update executor capability was not admitted");
  }
  const verdict = await verifyUpdateMutationCapability(capability, hostHomeDir);
  if (verdict.kind !== "live") {
    throw new Error(`update executor capability is not live (${verdict.kind})`);
  }
  if (
    evidence.runningVersion !== evidence.targetVersion ||
    evidence.runningOwner !== "host-home-bound"
  ) {
    throw new Error("executor completion evidence was not exact");
  }
  const proof = Object.freeze({}) as VerifiedExecutorCompletionProof;
  verifiedExecutorCompletionProofs.set(proof, evidence);
  return proof;
}

/**
 * The sole normal-completion writer. It consumes a proof sealed by the live
 * verifier above, so structural literals and casts cannot supply terminal
 * evidence. It still rechecks the capability and canonical record at the
 * durable write edge.
 */
async function commitVerifiedExecutorCompletion(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
  proof: VerifiedExecutorCompletionProof,
): Promise<AttemptCommitOutcome> {
  const evidence = verifiedExecutorCompletionProofs.get(proof);
  if (evidence === undefined) {
    throw new Error("executor completion proof was not issued");
  }
  // Consume before any effect. A retry must obtain fresh live evidence; it
  // can never reuse a proof observed before a crash or lock loss.
  verifiedExecutorCompletionProofs.delete(proof);
  if (!issuedCapabilities.has(capability)) {
    throw new Error("update executor capability was not issued");
  }
  const state = heldCapabilityState(capability);
  if (state === null || state.admission !== "attempt-executor") {
    throw new Error("update executor capability was not admitted");
  }
  const verdict = await verifyUpdateMutationCapability(capability, hostHomeDir);
  if (verdict.kind !== "live") {
    throw new Error(`update executor capability is not live (${verdict.kind})`);
  }
  const canonical = await readUpdateAttemptRecord(state.hostHomeDir);
  if (
    canonical.kind !== "valid" ||
    canonical.value.phase !== "verifying" ||
    !sameAttemptIdentity(
      attemptIdentityOf(canonical.value),
      evidence.expected,
    ) ||
    canonical.value.targetVersion !== evidence.targetVersion ||
    evidence.runningVersion !== evidence.targetVersion ||
    evidence.runningOwner !== "host-home-bound"
  ) {
    return {
      kind: "rejected",
      reason: "intent-not-legal",
      canonical,
    };
  }
  return commitExecutorOnlyAttemptMutation({
    handle: state.handle,
    intent: {
      kind: "advance",
      held: evidence.expected,
      advance: {
        phase: "complete",
        continuation: null,
        progress: canonical.value.progress,
        error: null,
        // The attempt is over: there is no later resume for a baseline to
        // authorize, so this write carries whatever the record already had.
        claimRefresh: null,
        // The one advance that carries a verification. It came off the sealed
        // proof, so it is what the live verifier observed and not what any
        // caller asked for.
        verification: evidence.verification,
        nowIso: evidence.nowIso,
      },
    },
  });
}

export async function createUpdateMutationCapabilityAdoption(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
): Promise<UpdateMutationCapabilityAdoption> {
  const verdict = await verifyUpdateMutationCapability(capability, hostHomeDir);
  if (verdict.kind !== "live") {
    throw new Error(`update mutation capability is not live (${verdict.kind})`);
  }
  const state = heldCapabilityState(capability);
  if (state === null) {
    throw new Error("update mutation capability state was unavailable");
  }
  const holder = await readLockHolder(state.handle.path);
  const token = state.handle.metadata.token;
  if (
    holder.kind !== "held" ||
    token === null ||
    holder.holder.token !== token
  ) {
    throw new Error(
      "update mutation capability lost ownership before adoption",
    );
  }
  return { hostHomeDir: state.hostHomeDir, holder: holder.holder };
}

/** Validate a consumed supervisor proof against the live canonical holder. */
export async function validateUpdateMutationCapabilityAdoption(
  adoption: UpdateMutationCapabilityAdoption,
  hostHomeDir: string,
): Promise<boolean> {
  if (resolve(adoption.hostHomeDir) !== resolve(hostHomeDir)) return false;
  const holder = await readLockHolder(
    updateAttemptLockPath(resolve(adoption.hostHomeDir)),
  );
  if (holder.kind !== "held") return false;
  return (
    holder.holder.token !== null &&
    holder.holder.token === adoption.holder.token &&
    holder.holder.pid === adoption.holder.pid &&
    holder.holder.processStartedAtMs === adoption.holder.processStartedAtMs &&
    JSON.stringify(holder.holder.processStartIdentity) ===
      JSON.stringify(adoption.holder.processStartIdentity)
  );
}

export type UpdateContenderOutcome<T> =
  | { readonly kind: "ran"; readonly result: T }
  | { readonly kind: "busy"; readonly holder: LockMetadata | null }
  | { readonly kind: "held-in-process"; readonly holder: LockMetadata }
  | {
      /**
       * `allow` is deliberately not representable here. An admission that
       * allows an active attempt does not produce this outcome at all - it
       * runs the callback (see the `disposition !== "allow"` gate in
       * `withUpdateContenderInternal`) - so a caller that had to handle an
       * `allow` arm would be writing a branch this module can never take, and
       * would have to invent a meaning for it.
       *
       * Stating the narrowing on the type is what lets a consumer exhaust
       * `yield | refuse` honestly instead of widening its own union to keep
       * the compiler quiet.
       */
      readonly kind: "nonterminal-attempt";
      readonly disposition: Exclude<ActiveAttemptDisposition, "allow">;
      readonly admission: UpdateContenderAdmission;
      readonly record: HostUpdateAttemptRecord;
    }
  | {
      readonly kind: "record-fail-closed";
      readonly admission: UpdateContenderAdmission;
      readonly record: Exclude<
        HostUpdateAttemptRead,
        { readonly kind: "valid" } | { readonly kind: "absent" }
      >;
    }
  | {
      readonly kind: "lock-not-live";
      readonly verdict: Exclude<
        UpdateMutationCapabilityVerdict,
        { readonly kind: "live" }
      >;
    };

/** The executor-only option shape intentionally cannot select another admission. */
export type WithUpdateExecutorCompletionSegmentOptions = Omit<
  WithUpdateContenderOptions,
  "admission"
> & {
  /** Only a fresh update supplies this check. A stale dispatcher must refuse before removal. */
  readonly authorizeCorruptAttemptRepair?: (() => Promise<void>) | null;
};

/**
 * The shared enforcement/shadow boundary for all current contenders.
 *
 * It acquires update-attempt before a caller can acquire the existing
 * `cli-lock`, reads durable attempt evidence under that lock, and passes an
 * opaque live capability to the admitted operation. With no schema-v2
 * executor selected, absence and terminal evidence preserve the legacy path;
 * nonterminal or faulted evidence never gets silently replaced by a legacy
 * mutation.
 */
export async function withUpdateContender<T>(
  options: WithUpdateContenderOptions,
  run: (
    capability: UpdateMutationCapability,
    context: UpdateContenderExecutionContext,
  ) => Promise<T>,
): Promise<UpdateContenderOutcome<T>> {
  return withUpdateContenderInternal(
    options,
    (capability, context) => run(capability, context),
    null,
    null,
  );
}

/**
 * The supervisor's own relaunch admission - a plain `host start` asking
 * whether it may spawn the host while a durable attempt stands.
 *
 * A dedicated entry point rather than an admission a caller can name, for the
 * reason `withUpdateExecutorCompletionSegment` is one: the exemption is only
 * sound while it is decided against a live install record, so the reader is
 * required HERE and the admission is unreachable without it. A caller cannot
 * select this exemption and forget the evidence it rests on.
 */
export async function withSupervisorRelaunchContender<T>(
  options: Omit<WithUpdateContenderOptions, "admission"> & {
    readonly readInstalledIdentity: SupervisorRelaunchIdentityReader;
    /** Proves the restart writer died and the installed generation is safe to start. */
    readonly recoverInterruptedStart?: (
      record: HostUpdateAttemptRecord,
    ) => Promise<boolean>;
  },
  run: (
    capability: UpdateMutationCapability,
    context: UpdateContenderExecutionContext,
  ) => Promise<T>,
): Promise<UpdateContenderOutcome<T>> {
  return withUpdateContenderInternal(
    { ...options, admission: "supervisor-relaunch-maintenance" },
    (capability, context) => run(capability, context),
    options.readInstalledIdentity,
    null,
  );
}

/**
 * Whether the supervisor's own relaunch would be admitted over the record
 * standing now - the question a start that found that supervisor alive has
 * to answer before it leaves the host to it. A live supervisor re-admits
 * each relaunch under `supervisor-relaunch-maintenance`, and one refused
 * exits with no host, so "a supervisor is alive" alone is not "the host is
 * coming back".
 *
 * Read under the lock `capability` proves the caller holds (its own segment,
 * or the parent segment an adopted child works inside), so no contender
 * changes the record between this answer and the caller's next act. An
 * absent or terminal record admits; a faulted one, or a capability that is
 * not live, does not.
 */
export async function supervisorRelaunchAdmitsStandingRecord(
  capability: UpdateMutationCapability,
  readInstalledIdentity: SupervisorRelaunchIdentityReader,
): Promise<boolean> {
  if (!issuedCapabilities.has(capability)) return false;
  const state = capabilityStates.get(capability);
  if (state === undefined) return false;
  const live = await verifyUpdateMutationCapability(
    capability,
    state.hostHomeDir,
  );
  if (live.kind !== "live") return false;
  const record = await readUpdateAttemptRecord(state.hostHomeDir);
  if (record.kind === "absent") return true;
  if (record.kind !== "valid") return false;
  if (record.value.execution === "terminal") return true;
  return (
    (await dispositionForAttempt(
      "supervisor-relaunch-maintenance",
      record.value,
      readInstalledIdentity,
    )) === "allow"
  );
}

/**
 * The safe-park admission for lifecycle teardown and explicit registration
 * of installed bytes (`lifecycleTeardownDisposition`).
 *
 * Its own entry point for the reason {@link withSupervisorRelaunchContender}
 * is one: over `waiting-to-activate` the action is admitted only where that
 * relaunch would be, which is decided against the live install record, so
 * the reader is required HERE. Through `withUpdateContender` the reader is
 * `null`, and a `null` reader only ever refuses.
 */
export async function withLifecycleTeardownContender<T>(
  options: Omit<WithUpdateContenderOptions, "admission"> & {
    readonly readInstalledIdentity: SupervisorRelaunchIdentityReader;
  },
  run: (
    capability: UpdateMutationCapability,
    context: UpdateContenderExecutionContext,
  ) => Promise<T>,
): Promise<UpdateContenderOutcome<T>> {
  return withUpdateContenderInternal(
    { ...options, admission: "lifecycle-teardown-maintenance" },
    (capability, context) => run(capability, context),
    options.readInstalledIdentity,
    null,
  );
}

/**
 * Internal executor bridge. It forces executor admission and hands the
 * revocable completion closure only to the trusted CLI bridge; generic shadow
 * and maintenance callers cannot obtain it through the public barrel.
 */
export async function withUpdateExecutorCompletionSegment<T>(
  options: WithUpdateExecutorCompletionSegmentOptions,
  run: (
    capability: UpdateMutationCapability,
    context: UpdateContenderExecutionContext,
    completion: ExecutorCompletionSession,
  ) => Promise<T>,
): Promise<UpdateContenderOutcome<T>> {
  return withUpdateContenderInternal(
    { ...options, admission: "attempt-executor" },
    async (capability, context, completion) => {
      if (completion === null) {
        throw new Error("attempt executor completion session was unavailable");
      }
      try {
        return await run(capability, context, completion);
      } finally {
        // AsyncLocalStorage propagates to detached work. An explicit revocable
        // session instead makes a completion callback unusable the instant the
        // admitted executor callback settles, before the outer lock releases.
        await completion.revoke();
      }
    },
    null,
    options.authorizeCorruptAttemptRepair ?? null,
  );
}

/**
 * Run work under a proof that ANOTHER live process holds the canonical lock.
 *
 * This is the second half of Ruling 1. The packaged-macOS executor holds the
 * attempt lock for its whole segment, but the byte-placement steps it needs -
 * `host apply --no-service`, `host install`, `host stamp-runtime` - are
 * bundled-CLI children that each call `withUpdateContender` themselves. A
 * child that tries to ACQUIRE deadlocks against its own parent, waits out the
 * lock timeout, and fails the segment that spawned it.
 *
 * So the child validates instead of acquiring. What it gets is a capability
 * that behaves identically at every consumer - the same
 * `verifyUpdateMutationCapability`, the same facades, the same architecture
 * gates - and differs only in how it proves liveness. Adoption is another way
 * to HOLD authority, never a way to bypass the checks that authority gates.
 *
 * Two things it deliberately cannot do, both structural rather than policed:
 *
 *  - **Write the record.** Its admission cannot be `attempt-executor`, and the
 *    record writers reach their handle through `heldCapabilityState`, which
 *    has nothing to return on this arm. The parent stays the sole author.
 *  - **Touch the parent's lock.** No handle is ever constructed here, so there
 *    is no release, no break, and no liveness rebind to call.
 *
 * A caller with no proof keeps `withUpdateContender` and today's
 * acquire-or-refuse behaviour, unchanged.
 */
export async function withUpdateContenderAdoption<T>(
  adoption: UpdateMutationCapabilityAdoption,
  options: Omit<WithUpdateContenderOptions, "admission"> & {
    readonly admission: Exclude<UpdateContenderAdmission, "attempt-executor">;
  },
  run: (capability: UpdateMutationCapability) => Promise<T>,
): Promise<UpdateContenderOutcome<T>> {
  const hostHomeDir = resolve(options.hostHomeDir);
  if (resolve(adoption.hostHomeDir) !== hostHomeDir) {
    return { kind: "lock-not-live", verdict: { kind: "wrong-host-home" } };
  }
  const capability: UpdateMutationCapability = { hostHomeDir };
  issuedCapabilities.add(capability);
  capabilityStates.set(capability, {
    kind: "adopted",
    adoption,
    hostHomeDir,
    admission: options.admission,
  });

  // Verified before the callback and again after it, exactly as the acquiring
  // path does. The parent can die mid-segment, and a child that reported
  // success on work it finished after that would be reporting success for a
  // segment that no longer existed to own it.
  //
  // The `finally` is the LIFETIME BOUNDARY, and it was missing.
  //
  // The acquiring path loses authority when its lock handle releases in its own
  // `finally`; the adopted path had no equivalent, so the capability stayed in
  // `capabilityStates` after the callback returned. A callback that captured it
  // and scheduled work outliving the segment could then re-verify `live` - the
  // parent's lock is still held, which is exactly what the adopted verdict
  // checks - and enter an install or service actuator *outside* the segment and
  // without the inner CLI lock that was meant to serialize it against
  // mixed-version CLI work.
  //
  // No current callback detaches work, so this closes a future/accidental
  // trigger rather than an observed escape. That is the right time to close an
  // authority hole: the alternative is discovering it from the one caller who
  // eventually does.
  try {
    const before = await verifyUpdateMutationCapability(
      capability,
      hostHomeDir,
    );
    if (before.kind !== "live") {
      return { kind: "lock-not-live", verdict: before };
    }
    const result = await run(capability);
    const after = await verifyUpdateMutationCapability(capability, hostHomeDir);
    if (after.kind !== "live") {
      return { kind: "lock-not-live", verdict: after };
    }
    return { kind: "ran", result };
  } finally {
    // Authority ends with the segment, on every exit path - return, refusal,
    // or throw. An escaped capability verifies dead from here on.
    capabilityStates.delete(capability);
    issuedCapabilities.delete(capability);
  }
}

async function withUpdateContenderInternal<T>(
  options: WithUpdateContenderOptions & {
    readonly recoverInterruptedStart?: (
      record: HostUpdateAttemptRecord,
    ) => Promise<boolean>;
  },
  run: (
    capability: UpdateMutationCapability,
    context: UpdateContenderExecutionContext,
    completion: ExecutorCompletionSession | null,
  ) => Promise<T>,
  // Supplied only by `withSupervisorRelaunchContender`, whose admission is the
  // only one that consults it. `null` everywhere else, and a `null` reader can
  // only ever refuse - there is no arm where its absence widens an admission.
  readInstalledIdentity: SupervisorRelaunchIdentityReader | null,
  authorizeCorruptAttemptRepair: (() => Promise<void>) | null,
): Promise<UpdateContenderOutcome<T>> {
  // The attempt lock lives directly under the canonical host home. First-run
  // install and Desktop activation legitimately contend before a legacy
  // installer has created that directory, so establish only this parent
  // before taking the outer lock. No install/stage record is created here.
  try {
    await mkdir(options.hostHomeDir, { recursive: true });
  } catch (error) {
    if (isHostHomeBlockedByFile(error)) {
      throw new UpdateHostHomeUnusableError(error);
    }
    throw error;
  }
  const acquisition = await acquireUpdateAttemptLock({
    hostHomeDir: options.hostHomeDir,
    reason: options.reason,
    waitMs: options.waitMs,
    pollIntervalMs: options.pollIntervalMs,
    ...(options.stopWaiting === undefined
      ? {}
      : { stopWaiting: options.stopWaiting }),
    ...(options.awaitInProcessHolder === undefined
      ? {}
      : { awaitInProcessHolder: options.awaitInProcessHolder }),
  });
  if (acquisition.kind === "busy") return acquisition;
  if (acquisition.kind === "held-in-process") return acquisition;

  try {
    const capability = issueCapability(acquisition.handle, options.admission);
    const live = await verifyUpdateMutationCapability(
      capability,
      options.hostHomeDir,
    );
    if (live.kind !== "live") return { kind: "lock-not-live", verdict: live };

    let record = await readUpdateAttemptRecord(options.hostHomeDir);
    // Repair only at open. A fault appearing later must still stop a mutation
    // selected against different evidence, even within this same segment.
    if (record.kind === "corrupt" && authorizeCorruptAttemptRepair !== null) {
      await authorizeCorruptAttemptRepair();
      if (await discardCorruptAttemptRecord(acquisition.handle)) {
        record = await readUpdateAttemptRecordProvingAbsence(
          options.hostHomeDir,
        );
      }
    }
    if (record.kind !== "absent" && record.kind !== "valid") {
      return {
        kind: "record-fail-closed",
        admission: options.admission,
        record,
      };
    }
    const activeAttempt =
      record.kind === "valid" && record.value.execution !== "terminal"
        ? record.value
        : null;
    // Retention cleanup runs HERE, at attempt-store open, and this is the only
    // place it can run. `pruneTerminalAttemptRecord` is handle-bound by design,
    // and a handle exists at a lock acquisition and nowhere on the read paths -
    // so `host.status`, which is what surfaces the stale record, is structurally
    // unable to expire it. Without this call `TERMINAL_ATTEMPT_RETENTION_MS` was
    // dead policy: a terminal attempt that no newer attempt replaced projected
    // forever, and the Overview kept showing an old failure with no expiry.
    //
    // Per acquisition rather than on a timer: bounded, deterministic, and it
    // adds no scheduling to a module whose whole contract is explicit
    // lock-scoped mutation. A terminal record cannot be an `activeAttempt`
    // (that requires `execution !== "terminal"`), so this never interacts with
    // the disposition gate below.
    //
    // The expiry decision is deliberately NOT made here. `prune` re-reads under
    // its own lease and applies `isTerminalRetentionExpired` itself; this
    // caller supplies only observation time, which is the boundary
    // `PruneTerminalAttemptRecordOptions` documents ("the caller controls only
    // observation time, never retention policy"). Gating on `terminal` alone is
    // a cheap read of data already in hand and keeps policy in one place.
    //
    // Best-effort by intent: a rejection - lost ownership, a racing writer, a
    // record that changed under the lease - must never fail an admission that
    // was otherwise granted. The record simply survives to the next
    // acquisition, which is the same eventual outcome one tick later.
    if (record.kind === "valid" && record.value.execution === "terminal") {
      await pruneTerminalAttemptRecord({
        handle: acquisition.handle,
        expected: attemptIdentityOf(record.value),
        nowMs: Date.now(),
      });
    }
    if (activeAttempt !== null) {
      const disposition = await dispositionForAttempt(
        options.admission,
        activeAttempt,
        readInstalledIdentity,
      );
      // Update state is not a global host-action mutex. A direct, confirmed
      // recovery restart/doctor action remains available while a logical
      // update is active or parked, provided this contender won the physical
      // execution lock. It is a legacy service/process edge only: no record
      // transition, promotion, or parked-byte activation is authorized here.
      const interruptedStart =
        options.admission === "supervisor-relaunch-maintenance" &&
        activeAttempt.execution === "active" &&
        (activeAttempt.phase === "preparing" ||
          activeAttempt.phase === "applying" ||
          activeAttempt.phase === "restarting" ||
          activeAttempt.phase === "verifying") &&
        (await options.recoverInterruptedStart?.(activeAttempt));
      if (disposition !== "allow" && !interruptedStart) {
        return {
          kind: "nonterminal-attempt",
          disposition,
          admission: options.admission,
          record: activeAttempt,
        };
      }
    }
    // `readUpdateAttemptRecord` can perform I/O, so the capability used to
    // admit the callback must be freshly live at the mutation boundary, not
    // merely at lock acquisition. Adapters repeat this check after their
    // inner cli-lock acquisition as well.
    const beforeRun = await verifyUpdateMutationCapability(
      capability,
      options.hostHomeDir,
    );
    if (beforeRun.kind !== "live") {
      return { kind: "lock-not-live", verdict: beforeRun };
    }
    const completion =
      options.admission === "attempt-executor"
        ? executorCompletionSession(capability, options.hostHomeDir)
        : null;
    const result = await run(
      capability,
      {
        activeAttempt,
        recoveryAction: recoveryActionFor(activeAttempt),
      },
      completion,
    );
    // A callback is allowed to contain lengthy, non-actuating work. It must
    // nevertheless not be able to report success after the evidence it was
    // admitted on has disappeared. Concrete mutation facades perform the
    // same check immediately before their rename/service call; this final
    // check closes the return-value half of a lock-loss race as well.
    const afterRun = await verifyUpdateMutationCapability(
      capability,
      options.hostHomeDir,
    );
    if (afterRun.kind !== "live") {
      return { kind: "lock-not-live", verdict: afterRun };
    }
    return { kind: "ran", result };
  } finally {
    await acquisition.handle.release();
  }
}

/**
 * Created inside one admitted executor callback only. The closure captures
 * the issued capability and canonical home rather than accepting either from
 * a future caller, so it becomes unusable immediately after the outer lock
 * releases even if somebody retains the session object.
 */
function executorCompletionSession(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
): ExecutorCompletionSession {
  let state: "active" | "completing" | "closed" = "active";
  let completionSettled: Promise<void> | null = null;
  return {
    async complete(
      observation: ExecutorCompletionObservation,
    ): Promise<AttemptCommitOutcome> {
      if (state !== "active") {
        throw new Error(
          "executor terminal completion was called outside its session",
        );
      }
      state = "completing";
      const completionDeferred = {
        settle(): void {},
      };
      completionSettled = new Promise<void>((resolve) => {
        completionDeferred.settle = resolve;
      });
      try {
        const proof = await sealVerifiedExecutorCompletion(
          capability,
          hostHomeDir,
          observation,
        );
        return await commitVerifiedExecutorCompletion(
          capability,
          hostHomeDir,
          proof,
        );
      } finally {
        state = "closed";
        completionDeferred.settle();
      }
    },
    async revoke(): Promise<void> {
      if (state === "active") {
        state = "closed";
        return;
      }
      if (completionSettled !== null) await completionSettled;
    },
  };
}

function recoveryActionFor(
  activeAttempt: HostUpdateAttemptRecord | null,
): UpdateRecoveryAction {
  if (activeAttempt === null) return "restart-current";
  // `applying` is the durable write-ahead checkpoint for byte placement. A
  // crash can leave it recorded after the canonical swap but before the
  // executor publishes `waiting-to-activate`, whether it was a fresh apply
  // (`null`) or a resumed apply (`resume-apply`). A generic `host start`
  // would resolve those possibly-new bytes and activate them outside the
  // attempt's continuation, so an independent recovery may only stop.
  if (activeAttempt.phase === "applying") return "stop-only";
  // A resumed packaged-Mac activation deliberately returns to
  // `preparing/activate` after bytes are placed, while it performs the final
  // drain before the sole legal restart edge.  Restarting the generic
  // supervisor here would activate those bytes outside that continuation.
  // `preparing/resume-apply` has not reached the placed-byte handoff.
  if (
    activeAttempt.phase === "preparing" &&
    activeAttempt.continuation === "activate"
  ) {
    return "stop-only";
  }
  // This parked checkpoint proves the same fact explicitly: bytes are placed
  // and activation belongs only to the named continuation. In contrast a
  // `verifying/activate` record has already crossed the restart boundary, so
  // user-confirmed recovery may restart the current installed target.
  return activeAttempt.phase === "waiting-to-activate"
    ? "stop-only"
    : "restart-current";
}

function issueCapability(
  handle: UpdateAttemptLockHandle,
  admission: UpdateContenderAdmission,
): UpdateMutationCapability {
  const capability: UpdateMutationCapability = {
    hostHomeDir: handle.hostHomeDir,
  };
  issuedCapabilities.add(capability);
  capabilityStates.set(capability, {
    kind: "held",
    handle,
    hostHomeDir: handle.hostHomeDir,
    admission,
  });
  return capability;
}

function dispositionFor(
  admission: UpdateContenderAdmission,
): ActiveAttemptDisposition {
  switch (admission) {
    case "legacy-update-shadow":
    case "stage-maintenance":
      return "yield";
    case "service-maintenance":
    case "desktop-activation-maintenance":
    // Two shipped Desktop sites take this to unregister the login item as
    // one STEP of an uninstall (`host-controller.ts#uninstallHost`,
    // `#removeTraycer`). That step removes nothing, so it has no
    // whole-product claim and keeps refusing; the removal itself contends
    // separately, inside the CLI, under `host-uninstall-maintenance`.
    case "uninstall-maintenance":
    case "runtime-repair-maintenance":
    // The BASE answer, and the one every non-parked record keeps. The parked
    // exceptions are an upgrade applied by `supervisorRelaunchDisposition`
    // below, never a different answer here: a disposition keyed on admission
    // alone cannot see a phase, and flipping this arm to `allow` would admit
    // a relaunch into an ACTIVE segment - the crash-during-activation case,
    // which is exactly what must keep refusing.
    case "supervisor-relaunch-maintenance":
    // The same shape: refuse is the base, and `lifecycleTeardownDisposition`
    // upgrades the two parked phases only.
    case "lifecycle-teardown-maintenance":
      return "refuse";
    // ## The two WHOLE-PRODUCT admissions
    //
    // The criterion here is the same one `supervisorRelaunchOverActive`
    // reaches for below, and for the same reason: **not** "is there a live
    // holder", but "if the holder IS alive and resumes, does admitting this
    // change the DELIVERED END STATE?".
    //
    // Do not reach for the no-live-holder argument. Contention looks like it
    // proves that - a live executor segment holds this same attempt lock for
    // its whole span, so a running update answers `busy` from
    // `withUpdateContenderInternal` before any disposition is consulted - but
    // it does not, and the paragraph on `supervisorRelaunchOverActive` says
    // why: what contention CANNOT exclude is a holder that is alive but
    // momentarily outside the lock. The packaged-macOS executor releases
    // between its swap span and its CLI verification span by design
    // (`clients/desktop/.../update-executor.ts`), so a `restarting` record
    // with a live owner mid-flight reaches this function legitimately.
    //
    // These two admissions are sound anyway, because they do not race that
    // holder - they REMOVE or REPLACE the whole product it would resume
    // into. An update exists to deliver a version of an install; when the
    // install itself is being taken away or overwritten wholesale, there is
    // no end state left for a resumed attempt to disagree about. Whatever the
    // holder would have done next, the delivered result is the same.
    //
    // That is why this is deliberately NOT `uninstall-maintenance`, which two
    // shipped Desktop sites also take (`host-controller.ts` - Settings
    // uninstall and Danger-Zone remove). There the in-lock operation is
    // `unregisterHostLoginItemWithAttempt`: a login-item bootout that removes
    // NOTHING and rewrites no record. It has no whole-product argument, so it
    // keeps refusing - admitting it would unregister the login item and then
    // leave a park nothing can reach if the teardown that follows fails.
    //
    // Refusing the whole-product cases used to leave a machine that could not
    // be uninstalled - or reinstalled, since the surviving park refused the
    // install too - for as long as ONE update was parked, and a park is the
    // ROUTINE outcome of updating a busy host (`parkForWork` in
    // `traycer-cli`'s `host/update-run.ts`).
    //
    // `host uninstall`, which removes the install tree the record describes
    // and discards the record with it.
    case "host-uninstall-maintenance":
    // The install counterpart: the cloud-install script replacing the whole
    // .app bundle - see the type above for why it is NOT
    // `desktop-activation-maintenance`.
    case "desktop-install-maintenance":
    case "recovery-maintenance":
    case "attempt-executor":
      return "allow";
  }
}

/**
 * The admission a nonterminal record actually gets, which for two exemptions
 * depends on the record rather than only on the name.
 *
 * Everything else is `dispositionFor` unchanged, evaluated first, so this
 * function can only ever narrow the set of records that refuse - never widen
 * what another admission may do.
 */
async function dispositionForAttempt(
  admission: UpdateContenderAdmission,
  activeAttempt: HostUpdateAttemptRecord,
  readInstalledIdentity: SupervisorRelaunchIdentityReader | null,
): Promise<ActiveAttemptDisposition> {
  const base = dispositionFor(admission);
  if (admission === "lifecycle-teardown-maintenance") {
    return hostActionOverParkDisposition(activeAttempt, readInstalledIdentity);
  }
  if (admission !== "supervisor-relaunch-maintenance") return base;
  return supervisorRelaunchDisposition(activeAttempt, readInstalledIdentity);
}

/**
 * Whether a host action may proceed with a park standing, or with a record
 * another boot left active. An action that replaces the install also has to
 * bind the exact record and generation.
 *
 * Over a record of another boot the answer is the relaunch's, in every phase:
 * a registration is how a freshly booted machine gets its host, and one that
 * refused where the start was admitted would leave the machine without it.
 *
 * The two phases are spelled out rather than read through `isParkedPhase`,
 * so a future parked phase does not silently join this exemption - it has to
 * make its own case here.
 *
 * `waiting-to-activate` is judged by the relaunch's own arm, with the same
 * install reader. Teardown and registration leave the park's bytes, claim
 * and baseline untouched. A teardown must leave an install that can start
 * again because the reconciler runs inside the host. `waiting-for-work`
 * needs no read: the relaunch admits it outright.
 */
export async function hostActionOverParkDisposition(
  record: HostUpdateAttemptRecord,
  readInstalledIdentity: SupervisorRelaunchIdentityReader | null,
): Promise<ActiveAttemptDisposition> {
  if (record.phase === "waiting-for-work") return "allow";
  if (
    record.phase !== "waiting-to-activate" &&
    !(await activeSinceAnotherBoot(record))
  ) {
    return "refuse";
  }
  return supervisorRelaunchDisposition(record, readInstalledIdentity);
}

/**
 * Whether a plain supervisor relaunch may proceed with this record standing.
 *
 * The refusal this narrows is not hypothetical tidiness: a refused supervisor
 * start exits 0, and both service managers relaunch only on a NON-zero exit,
 * so a reboot while an update is parked leaves the host down with nothing left
 * to bring it back. On a CLI-only install that is an indefinite silent outage,
 * because the reconciler that would resume the park lives inside the host that
 * is not running.
 *
 * What makes the two parked shapes safe is that neither asks this supervisor
 * to do anything the attempt did not already authorize:
 *
 *  - `waiting-for-work` has placed no bytes, and that is a TABLE fact rather
 *    than a property of the current writer: `LEGAL_SUCCESSORS`
 *    (`transition.ts`) admits `waiting-for-work` only from `downloading` and
 *    `preparing`, and `applying`'s successor set excludes it. `applying` is
 *    the phase that places bytes, so no record that can exist reached this
 *    park through one. Starting the installed host is therefore what the
 *    machine did before the attempt began, and the park survives to be
 *    resumed at the idle edge. The executor also publishes a complete work
 *    park on the Desktop path only after the apply refuses as busy.
 *
 *    CROSS-PACKAGE, so no test in this module can watch it: add
 *    `applying -> waiting-for-work` to that map and this arm becomes unsafe
 *    with nothing here reddening. The authority is `LEGAL_SUCCESSORS`; the
 *    pin has to live beside it.
 *  - `waiting-to-activate` has placed the target's bytes and is waiting for a
 *    restart to run them. When the installed version IS the target and the
 *    claim still matches that install, this relaunch is that restart. The
 *    equality is what turns `recoveryActionFor`'s "possibly-new bytes" into
 *    "exactly the bytes this attempt placed"; without it a relaunch would be
 *    activating an install nobody in this attempt vouched for.
 *
 *    The arm is not confined to activation-debt parks, which is what makes it
 *    worth having: `parkForActivation` refreshes the baseline at park time
 *    (`readClaimRefresh` re-reads the live install record), so an ordinary
 *    apply -> busy -> park attempt carries the POST-apply install identity and
 *    matches here. A reader who assumes the baseline is the pre-apply one
 *    would wrongly conclude this arm is dead code.
 *
 * `stageFingerprint` is deliberately NOT in the comparison, and not merely
 * because the bytes are installed rather than staged: at `waiting-to-activate`
 * a stage may LEGITIMATELY hold a different, later version - `parkForActivation`
 * says so in as many words, and the refresh records that unrelated stage into
 * the baseline. Comparing it would refuse perfectly good parks over an artifact
 * that says nothing about the installed bytes.
 *
 * A claim-less park is REFUSED, deliberately, and it is the same answer a
 * bound `host.update.activate` gives it (`refused-unverifiable`): with no
 * baseline there is nothing to prove the installed generation is the one the
 * claimant placed, and version equality alone cannot tell this attempt's bytes
 * from a different install that happens to carry the same version.
 *
 * That refusal is NOT the codebase's single answer to a missing claim, and the
 * difference is deliberate in all three places. Do not "make them consistent"
 * without reading why each one differs:
 *
 *  | site | missing claim | why |
 *  | ---- | ------------- | --- |
 *  | here (parked relaunch) | REFUSE — fails closed | the supervisor is being asked to activate bytes; with no baseline nothing vouches for them |
 *  | `readClaimRefresh` (Q5, `host/update-run.ts`) | proceed — fails OPEN | it is refreshing a baseline, not authorizing an activation; refusing there would strand attempts over a read |
 *  | the Q9 active arm | never asks | deliberate: post-swap the record's baseline is STALE, so a claim test there would compare against the pre-swap install and refuse correct relaunches |
 *
 * The third row is the one that gets misread, and its cell was rewritten once
 * for exactly that reason (cold review B). It used to LEAD with "post-swap the
 * record's baseline is STALE", which post-Q12 is false of any record a current
 * CLI wrote: `applyArm` / `downgradeArm` refresh across `applying ->
 * restarting`, so that baseline names the swapped install. Staleness is now
 * the RESIDUAL reason - true of a pre-Q12 record and of one whose swap-time
 * read failed - and it is kept as the additional reason, not the headline.
 *
 * The durable reason is entitlement, and it does not decay: this arm is not
 * authorizing an activation, so it has no business consulting an
 * authorization. That holds for every record, including one whose baseline is
 * perfectly fresh. The Q9 arm is therefore not "failing open" either - it does
 * not consult the claim at all, and `RW-Q6` reddens if someone adds a test.
 * Q12 fixed what the baseline SAYS; it never touched whether this arm may ask.
 *
 * The ordering inside the cell is the point, not pedantry. A table is what a
 * reader trusts first, and this one exists to stop someone "making the three
 * consistent" - so a cell leading with a reason that has since become
 * conditional invites exactly the edit the table was built to prevent.
 *
 * A park whose baseline could not be REFRESHED is inadmissible for the same
 * reason, and today it is so silently. `readClaimRefresh` returns
 * `refresh: null` when the install record is unreadable at park time, which
 * "carries the record's prior baseline unchanged" - for an apply-born attempt
 * that prior baseline is the PRE-apply install, so `installedVersion` no
 * longer matches afterwards and this function refuses. Rare and fail-closed,
 * but worth naming: the exemption is off for that park, and the reason is a
 * read that failed at park time rather than anything about this relaunch.
 */
async function supervisorRelaunchDisposition(
  record: HostUpdateAttemptRecord,
  readInstalledIdentity: SupervisorRelaunchIdentityReader | null,
): Promise<ActiveAttemptDisposition> {
  // The decoder refuses a park whose continuation is not its phase's own
  // (`continuationLegalFor`), so the phase alone identifies the shape here.
  if (record.phase === "waiting-for-work") return "allow";
  if (record.phase !== "waiting-to-activate") {
    return supervisorRelaunchOverActive(record, readInstalledIdentity);
  }
  const claim = record.claim;
  // TWO DIFFERENT NULLS, and they are not the same failure:
  //
  //  - `readInstalledIdentity === null` means no reader was SUPPLIED. It is
  //    structurally unreachable from the public entry point, which requires
  //    one, and holds only for the admissions that never reach this function.
  //    Written as a refusal rather than an assertion so that a caller which
  //    cannot read the install record can never be treated as one that read
  //    it and found agreement.
  //  - `installed === null` (the next line) means the reader ran and there is
  //    no readable install record. Unverifiable, so also refused.
  if (claim === undefined || readInstalledIdentity === null) return "refuse";
  const installed = await readInstalledIdentity();
  return parkedActivationMatchesInstall(record, installed) ? "allow" : "refuse";
}

/**
 * Whether a `waiting-to-activate` park describes EXACTLY the bytes installed
 * right now - the predicate that makes a relaunch of the installed host the
 * activation restart the park is waiting for, rather than an activation of
 * bytes nobody in the attempt vouched for. The arm above is the supervisor's
 * use, and through it every start admitted as that relaunch is (`host
 * ensure`, `host service start`, the desktop's packaged-macOS start, the
 * lifecycle teardown's parked arm); `host restart` asks the same question
 * before it relaunches over a park instead of stopping and leaving the
 * machine hostless.
 *
 * ONE function for both, deliberately. The two used to agree by construction
 * because only one existed; a second copy of the three comparisons is how the
 * supervisor and the restart command would come to admit different parks.
 *
 * `false` for anything that is not a claimed `waiting-to-activate` park, and
 * for a `null` install identity: unverifiable is refused, never admitted.
 */
export function parkedActivationMatchesInstall(
  record: HostUpdateAttemptRecord,
  installed: SupervisorRelaunchInstalledIdentity | null,
): boolean {
  if (record.phase !== "waiting-to-activate") return false;
  const claim = record.claim;
  if (claim === undefined || installed === null) return false;
  return (
    installed.installedVersion === record.targetVersion &&
    installed.installedVersion === claim.installedVersion &&
    installed.installGeneration === claim.installGeneration
  );
}

/**
 * A NON-parked record: the interrupted-attempt half of the same admission.
 *
 * ## Why refusing all of these was its own outage
 *
 * A CLI killed after its swap leaves `restarting` with `execution: "active"`,
 * the host stopped for that swap and never brought back. Refusing here exits
 * 0, no service manager relaunches on a zero exit, and the box stays down -
 * the parked outage this admission already fixes, one phase over, and the
 * shape the Linux matrix wedged on. It is the worse half: a park at least has
 * a reconciler that would resume it, while the reconciler for this record
 * lives inside the host that is not running.
 *
 * ## The criterion is IDEMPOTENCE, not whole bytes
 *
 * The tempting test - "is the install directory a complete tree of a known
 * version" - is necessary and not sufficient, and the case it cannot see is
 * the one that matters. A LIVE `applying` segment between lock spans may have
 * finished its swap and be about to restart the host itself: the directory is
 * whole, the version is known, and admitting here puts two actors on the same
 * activation.
 *
 * A supervisor cannot rule that out, and it does not try. What it DOES have,
 * and what stands in for a liveness probe here, is the lock it is already
 * holding: a live executor segment holds this same attempt lock for its whole
 * span - `withCliAttemptExecutorCompletion` wraps `execute` in
 * `traycer-cli`'s `host/update-executor.ts` - and the supervisor contends for
 * it, so a holder that outlasts the bounded wait returns `busy` from
 * `withUpdateContenderInternal` before any disposition is consulted.
 *
 * That is why this function must NOT probe the holder itself. By the time it
 * runs, this contender owns the lock, so `probeAttemptHolder` would observe
 * US and report `holder-live` - a probe that refuses everything while looking
 * like a safety check. The contention IS the read, and it happens earlier and
 * proves more.
 *
 * What contention cannot exclude is a holder that is alive but momentarily
 * outside the lock, which is what `decideAttemptRecovery`'s
 * `holder-not-proven-absent` exists for. An active record is a claim that
 * someone means to come back, and nothing available here can falsify it -
 * hence a criterion that does not need it falsified.
 *
 * So the question is not "is the holder gone" but: **if the holder IS alive
 * and resumes, does this supervisor having started the host change the
 * DELIVERED END STATE?** Where the answer is no, admitting is safe without
 * proving anything about the holder at all.
 *
 * "Delivered end state", not "outcome", and the difference decides a real
 * row. Admitting `preparing`/`activate` can change the record's terminal
 * LABEL: the resuming segment may find the target already installed and
 * running, never write `restarting`, fail `canReachVerifying` (which for an
 * `activate` continuation requires `restarting` or `verifying`), and settle
 * `superseded` at exit 0 instead of `complete`. The update is still
 * DELIVERED - target installed, target running - so nothing the machine
 * needed was left undone. The refusals below are the opposite case: work not
 * done at all.
 *
 * ## Which phases answer no, and why each one does
 *
 * Only the shapes whose own next act IS starting the host:
 *
 *  - `restarting` - the record has placed the target's bytes and stopped the
 *    host for them; the holder's next act is the relaunch. Supervisor and
 *    holder are performing the same act on the same bytes and it does not
 *    matter which wins.
 *  - `verifying` - the bytes are placed and the record is waiting for the
 *    host to come up. Starting it is what the verification is waiting FOR, so
 *    a supervisor start converges the record rather than racing it.
 *  - `preparing` with an `activate` continuation - the recovery-resume shape.
 *    `resumedRecord` normalizes every recovery resume to `preparing`, so the
 *    phase alone cannot tell this from a fresh start; the continuation is what
 *    still says "bytes are already placed, do not re-apply". Same act as
 *    `restarting`, wearing the phase a resume was normalized to.
 *
 * Everything else refuses, and the refusals are not symmetry:
 *
 *  - `applying` is the phase that MOVES bytes. A live holder is between
 *    `rename(install -> trash)` and `rename(stage -> install)`, and a host
 *    started from that directory is one the swap then renames out from under
 *    (or fails against, on Windows). Nothing about a whole directory makes
 *    that safe, which is the whole reason the criterion above is idempotence.
 *    A record of another boot has no holder left to do that. It is admitted
 *    once the installed executable is proven whole, whichever of the two
 *    versions it is, since the boot may have cost the install its bytes.
 *  - `downloading`, and `preparing` with a `null` or `resume-apply`
 *    continuation, have placed nothing. Starting the host is not this
 *    record's next act - its next act is to STOP the host and swap - so a
 *    supervisor start can turn an update that would have applied into one
 *    that hits a busy host and parks. That is a changed DELIVERED state -
 *    bytes that would have been placed are not - which is what the criterion
 *    forbids, and it is the distinction that separates these from the
 *    relabelled `preparing`/`activate` case above. So they refuse while the
 *    updater may be alive - EXCEPT once it is provably gone.
 *
 * ## The one pre-placement admission: the updater is dead
 *
 * This arm used to refuse those phases outright, on the premise that they
 * are "the phases where the host is normally still up". That premise is false
 * once the updater is dead: `host update` stops the host BEFORE it writes
 * `applying` (the pre-swap stop, recorded with reason `stop`, so the
 * supervisor exits 0 and nothing relaunches it), and a CLI killed in that
 * window - Ctrl-C, a closed terminal, a crash, or a process-group signal from
 * the agent it was launched inside - leaves `preparing`/active with the host
 * DOWN. Every automatic start (the desktop's packaged-macOS start, `host
 * service start`, `host ensure`, a relaunched supervisor) is this admission,
 * so refusing it left the machine hostless until a person ran `host restart`
 * (RCA `forced-host-update-stuck-restart-rca`, field 2026-10-09).
 *
 * The delivered-state argument above assumes a holder that resumes. When the
 * shared §1.5 derivation calls the record `interrupted` - no live holder AND
 * no write for `RECOMMENDED_ATTEMPT_STALENESS_MS`, or none in this boot -
 * there is none to
 * resume, so the end state with or without this start is the same: the
 * attempt stands until `host update` recovers it, and the only difference is
 * whether a host runs meanwhile. The start runs the INSTALLED bytes, which for
 * a record that placed nothing are the pre-attempt ones, and it leaves the
 * record exactly as it is. `interruptedBeforePlacement` says how the holder
 * half is established without probing (we hold the lock) and why the
 * staleness half covers a live updater outside the lock. A record written
 * inside the window, or a lock a live executor holds (`busy`, before this
 * runs), answers exactly what it answered before.
 *
 * ## The identity test differs from the parked arm's, and must
 *
 * The parked arm proves the install is the attempt's own by matching the
 * claim baseline, which `parkForActivation` refreshed at the park. This arm
 * cannot lean on the same thing - but the reason has NARROWED rather than
 * gone away, and the paragraph that used to say "nothing refreshes it across
 * `applying -> restarting`" is no longer true as written.
 *
 * Q12 made the swap record what it installed: `phaseWrite` took a required
 * `claimRefresh`, and `applyArm` / `downgradeArm` refresh the baseline across
 * that edge. A record written by a current CLI, whose claim exists and whose
 * post-swap read succeeded, does now carry a baseline naming its own install.
 *
 * The comparison still cannot become unconditional here, because three kinds
 * of record reaching this arm carry a PRE-swap baseline and are
 * indistinguishable from one another at the record:
 *
 *  - the claim PREDATES Q12 - an attempt started by an older CLI;
 *  - there is NO claim - `refreshedClaimBaseline` ignores a refresh with no
 *    prior claim, because a legacy continuation cannot gain an authorization
 *    nobody ever granted it;
 *  - Q12 RAN AND ITS READ FAILED - `generationWrittenBySwap` fails open, so an
 *    unreadable install record at `afterSwap` leaves the prior baseline
 *    standing, and no reader can tell that from the first case.
 *
 * Comparing generations against any of those refuses a genuine post-swap
 * record - the E6L wedge above all. `installedByThisAttempt` in
 * `host/update-run.ts` forgives exactly this staleness on the executor side,
 * and must stay for exactly these cases.
 *
 * So the target-version equality carries it alone, and this arm remains
 * knowingly weaker than the parked one: a foreign install that happens to
 * land the same version is admitted as if it were this attempt's. Only the
 * residual moved - it is no longer "nothing records the generation the swap
 * wrote" but "the claim predates Q12, or there is none, or its read failed".
 * What is admitted is still a complete, signed install of the version this
 * record is trying to reach, being started on a machine whose supervisor
 * asked for a host; the alternative is leaving that machine down.
 */
async function supervisorRelaunchOverActive(
  record: HostUpdateAttemptRecord,
  readInstalledIdentity: SupervisorRelaunchIdentityReader | null,
): Promise<ActiveAttemptDisposition> {
  if (record.phase === "applying") {
    // Which of the two versions `install/` holds does not matter, since both
    // are complete installs. What the boot may have cost it are its bytes.
    if (readInstalledIdentity === null) return "refuse";
    if (!(await activeSinceAnotherBoot(record))) return "refuse";
    const placed = await readInstalledIdentity();
    return placed !== null && (await placed.executableMatches())
      ? "allow"
      : "refuse";
  }
  if (!startsWhatThisRecordPlaced(record)) {
    if (!(await interruptedBeforePlacement(record, Date.now()))) {
      return "refuse";
    }
    // The installed bytes are what this start runs, so they have to exist:
    // the same two nulls as below, refused for the same reasons. No version
    // test - nothing was placed, so the install is the pre-attempt one and
    // never the target.
    if (readInstalledIdentity === null) return "refuse";
    return (await readInstalledIdentity()) === null ? "refuse" : "allow";
  }
  // The same two nulls, refused for the same two reasons as the parked arm.
  // `installed === null` also happens to be the swap's absent window - the
  // instant between the two renames when there is no install directory at all
  // - so the one state a torn read could produce is refused before the
  // version test ever runs.
  if (readInstalledIdentity === null) return "refuse";
  const installed = await readInstalledIdentity();
  if (installed === null) return "refuse";
  return installed.installedVersion === record.targetVersion
    ? "allow"
    : "refuse";
}

/**
 * Is starting the host this record's OWN next act?
 *
 * CROSS-PACKAGE, and no test in this module can watch it: `LEGAL_SUCCESSORS`
 * (`transition.ts`) is what makes `restarting` and `verifying` mean "the
 * target's bytes are placed". Both are reachable only from `preparing`,
 * `applying` or `waiting-to-activate`, each of which has placed them. Admit a
 * pre-placement phase into either successor set and this predicate silently
 * starts a host from bytes nobody placed, with nothing here reddening.
 *
 * The set `{restarting, verifying}` also equals `POST_TOMBSTONE_PHASES` in
 * `compatibility-fence.ts`, and that is a COINCIDENCE worth naming rather than
 * an alias worth taking. Both sets mean "the record has promised a return",
 * but they use it with opposite polarity - there, past the tombstone means a
 * record can no longer walk back to a park and must terminalize; here, it
 * means a supervisor start is the promised act and may proceed. Sharing the
 * constant would let an edit made for one rule silently change the other.
 */
function startsWhatThisRecordPlaced(record: HostUpdateAttemptRecord): boolean {
  if (record.phase === "restarting" || record.phase === "verifying") {
    return true;
  }
  return record.phase === "preparing" && record.continuation === "activate";
}

/**
 * Is this a PRE-placement record whose updater is gone?
 *
 * Only `downloading` and `preparing` (whose `activate` continuation never
 * reaches here: `startsWhatThisRecordPlaced` admits it first) - the phases
 * that have placed nothing, so starting the installed host runs exactly what
 * the machine ran before the attempt began. `applying` is deliberately absent:
 * it MOVES bytes, and no age makes starting from a directory mid-swap safe.
 * Only another boot does, once the bytes are checked, and its caller asks.
 *
 * Interrupted is the shared §1.5 verdict, `deriveAttemptLiveness`, never a
 * second reading of it. Its holder input is `no-holder` because this contender
 * owns the attempt lock right now, which it could not if a live executor held
 * it: contention is the holder probe here, for the reason the paragraph above
 * gives (`probeAttemptHolder` would observe US). The staleness clause is what
 * covers a live updater momentarily outside the lock: every writer of these
 * two phases holds the attempt lock from its claim through `applying` (the
 * CLI's `runAttemptExecutorSegment` and the desktop's activation segment each
 * write and keep working inside one lock span), so a holder-free gap on a
 * record written within `RECOMMENDED_ATTEMPT_STALENESS_MS` is not trusted to
 * mean anything. A record of another boot has no such writer left, at any age.
 */
async function interruptedBeforePlacement(
  record: HostUpdateAttemptRecord,
  nowMs: number,
): Promise<boolean> {
  if (record.phase !== "downloading" && record.phase !== "preparing") {
    return false;
  }
  return (
    deriveAttemptLiveness({
      current: { kind: "valid", value: record, version: record.schemaVersion },
      holder: { kind: "no-holder" },
      nowMs,
      stalenessMs: RECOMMENDED_ATTEMPT_STALENESS_MS,
      bootId: await currentBootId(),
    }).kind === "interrupted"
  );
}

/**
 * Whether the machine went down with this record's writer. Asked under the
 * attempt lock, so no other holder can be at work on the record either.
 */
export async function activeSinceAnotherBoot(
  record: HostUpdateAttemptRecord,
): Promise<boolean> {
  return (
    record.execution === "active" &&
    attemptIsFromAnotherBoot(record, await currentBootId())
  );
}
