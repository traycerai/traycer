import { isTaskRefusal } from "../task-access";
import type {
  EpicArtifactSync,
  EpicConversionLoss,
} from "@traycer/protocol/host/epic/status-subscribe";
import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  EpicCloudFreshness,
  EpicCloudSyncStatus,
  EpicDurabilityPauseReasonV15,
  EpicDurabilityStatusV15,
  EpicLocalProtection,
  EpicPromotionState,
} from "@traycer/protocol/host/epic/subscribe";
import type { EpicCloudSyncDurability } from "@traycer-clients/shared/epic/epic-status";
import { remoteCodeForLog } from "@traycer/protocol/framework/remote-code-for-log";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type {
  ClassFreshness,
  ProjectionSink,
  Replica,
  ReplicaApplyOutcome,
  ReplicaResetCause,
  RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import { isUnavailableEpicCode } from "@/lib/epics/unavailable-epic";
import { EMPTY_ARTIFACT_ROOM_DIRTY } from "../types";
import type {
  EpicControlEvent,
  EpicMigrationEvent,
} from "./epic-runtime-events";
import type {
  EpicControlProjection,
  EpicMigrationStatus,
  SnapshotFetchError,
} from "./epic-runtime-projection";
import {
  ERROR_MIGRATION_SLICE,
  IDLE_MIGRATION_SLICE,
  INITIAL_CONTROL_PROJECTION,
  NO_REFUSED_CHANGES,
  NOT_ALLOWED_MIGRATION_SLICE,
} from "./epic-runtime-projection";
import type { EpicSessionFacts } from "./session-facts";
import {
  deriveConnectionStatus,
  isWritablePermissionRole,
} from "./session-facts";
import { deriveClassFreshness } from "./plane-freshness";
import {
  applyChatMigrationChange,
  EMPTY_CHAT_MIGRATION_SLICE,
} from "./chat-migration-slice";

const PREPARING_MIGRATION = {
  status: "running",
  phase: "prepare",
  chunksDone: 0,
  chunksTotal: 1,
} as const;

export const EPIC_CONTROL_PLANE_ID = "epic-control";

type FatalStreamCloseReason = Extract<
  StreamCloseReason,
  { readonly kind: "fatalError" }
>;

function isFatalClose(
  status: StreamConnectionStatus,
  reason: StreamCloseReason | null,
): reason is FatalStreamCloseReason {
  return status === "closed" && reason !== null && reason.kind === "fatalError";
}

// Preserve the transport verdict for normal sign-in recovery. Only a task
// waiting for a committed move interprets an admitted stream's rejection.
function signInFailure(
  reason: FatalStreamCloseReason,
  admitted: boolean,
): SnapshotFetchError {
  const { details } = reason;
  const failure = snapshotFetchErrorFrom(details);
  if (
    !admitted ||
    reason.signInVerdict !== null ||
    details.retryable ||
    failure.hostAccessRevoked
  )
    return failure;
  return { ...failure, rejectedAfterAdmission: true };
}

function isUnavailableFatal(details: FatalErrorDetails): boolean {
  return isUnavailableEpicCode(details.code);
}

// Older hosts can put internal lookup details in a sign-in refusal.
function terminalCloseMessage(details: FatalErrorDetails): string {
  switch (details.code) {
    case "FORBIDDEN":
    case "EPIC_ACCESS_DENIED":
      return "You no longer have access to this task.";
    case "UNAUTHORIZED":
      return "This computer couldn't verify your sign-in. Try again.";
    case "ROOM_UNINITIALIZED":
      return "This task cannot be opened because its collaboration room was never initialized.";
    default:
      return details.reason;
  }
}

function snapshotFetchErrorFrom(
  details: FatalErrorDetails,
): SnapshotFetchError {
  return {
    code: details.code,
    message: terminalCloseMessage(details),
    ...(details.code === "UNAUTHORIZED" &&
    details.reason === "Host access was revoked"
      ? { hostAccessRevoked: true as const }
      : {}),
    upgradeGuidance: details.upgradeGuidance,
    clientCompatibilityRequirement: details.clientCompatibilityRequirement,
    localStoreRemedy: details.localStoreRemedy,
  };
}

/**
 * The cross-plane work a control frame triggers.
 *
 * Every member is something the control plane does not own: a queue on the
 * records plane, a queue on the doc plane, a re-subscribe. Naming them keeps
 * `apply` synchronous and total while leaving the sequencing where the shared
 * contract puts it - with the runtime.
 */
export interface EpicControlEffects {
  /**
   * Permission was lost entirely: fail every local write path closed AND
   * discard host coverage. A client with no role cannot claim the host holds
   * anything for it, so the coverage doc that would otherwise seed the next
   * reattach offer goes with it.
   */
  clearLocalWritePaths(): void;
  /**
   * A cloud-status frame landed: drain writes after the transport opens
   * and the current cycle has its snapshot.
   */
  drainWritePathsAfterReconnect(): void;
}

export interface EpicControlReplicaSources {
  readonly epicId: string;
  readonly environment: RuntimeEnvironment;
  readonly sink: ProjectionSink<EpicControlProjection>;
  /**
   * The cross-plane follow-ups, supplied by the runtime because the runtime is
   * what sequences planes against each other. Called in the exact order the
   * closure called them, which is the part of this that is not free to move: a
   * queue cleared after the role has already been published is a queue that was
   * briefly drainable under the new role.
   */
  readonly effects: EpicControlEffects;
  /**
   * Wired to `AuthService.revalidateCurrentContext()` so a stale bearer is
   * either confirmed-valid (transient host failure) or evicted with a sign-out
   * cascade. `null` in tests that do not exercise the auth-recovery path.
   */
  readonly onAuthError: (() => void) | null;
  readonly isDisposed: () => boolean;
  /**
   * Whether this connection's status snapshot is under the epoch the host last
   * named. Unlike the write gate's freshness it outlives a change of access,
   * after which the host owes no new snapshot.
   */
  readonly holdsStatusSnapshot: () => boolean;
}

export interface EpicControlReplica extends Replica<
  EpicControlEvent,
  EpicControlProjection
> {
  /** The read-only view every other plane holds. */
  readonly facts: EpicSessionFacts;
  /**
   * Adopt the AUTHORITATIVE role from a landed root snapshot and mark this open
   * cycle's snapshot fresh. Separate from the `permission-changed` frame
   * because the snapshot's role is the one that gates writes: it factors in
   * team memberships, which the early/cloud projection does not.
   */
  adoptSnapshotRole(role: PermissionRole | null): void;
  noteControlSnapshot(): void;
  /**
   * Publish everything a landed snapshot settles on the control plane: the
   * role, the access-lost clear, the cleared fetch error, and the return to
   * `idle` that IS the "migration succeeded" signal on this line.
   */
  noteSnapshotLanded(role: PermissionRole | null): void;
  /**
   * Lower the role a reconnect keeps in force to one the computer stated
   * before both lanes joined: `null` when it refused this task's lane
   * outright (access is not marked lost: only an explicit loss does that),
   * or a demotion from owner. A grant still waits for the join.
   */
  lowerConfirmedRole(role: PermissionRole | null): void;
  /**
   * Move to a fresh subscription cycle: transport back to `connecting`, cloud
   * back to its optimistic default, the connected-once latch cleared, this
   * cycle's durability proof and snapshot freshness reset, and migration back
   * to idle.
   *
   * Only for a cycle that REDIALS (`requestFreshSnapshot`): the legs go back
   * to `connecting` on the promise that the reopened sessions report `open`
   * again. A reset that keeps its sockets must use
   * {@link beginAuthorityReplacementCycle} instead.
   *
   * Retaining admission keeps local edits and the refusal visible while status
   * and records rejoin. Both proofs are required to clear the refusal and send.
   */
  beginFreshCycle(retainAdmittedRole: boolean): void;
  /**
   * Move to a fresh cycle over sockets that STAY OPEN: an authority-side
   * replacement (`authority-epoch-changed`, `security-epoch-changed`,
   * `migration-completed`) reached through `resetAllPlanes`.
   *
   * Resets the same per-cycle state as {@link beginFreshCycle} - durability
   * proof, snapshot freshness and migration back to idle -
   * but keeps both transport legs, the aggregate, the cloud status and the
   * connected-once latch exactly as the sessions last reported them. A
   * `StreamSession` never reports `connecting` and an already-open one never
   * re-reports `open`, so a leg this method reset to `connecting` would have
   * nothing left to move it: the pill read "Still reconnecting…" over a
   * healthy link for hours (staging, 2026-09-04).
   *
   * `rowsAlreadyFromIt`: the rows held already belong to the state this cycle
   * begins, so it starts no new {@link EpicControlProjection.statusCycle}. The
   * status lane has dialled anew by then, which started one.
   */
  beginAuthorityReplacementCycle(rowsAlreadyFromIt: boolean): void;
  /** The runtime owns this fact; the control projection carries it. */
  publishStatusAuthority(authorityEpoch: string | null): void;
  /** Reset this cycle's snapshot freshness without touching anything else. */
  clearRootSnapshotFreshness(): void;
  /**
   * Optimistically show a retry as running, and return the token that says
   * "the host has reported nothing since". See the runtime's `retryMigration`.
   */
  markMigrationRetrying(): number;
  /**
   * The retry never reached the host. Restore the error state - unless the
   * host has reported a migration event since `retryToken` was issued, in
   * which case the status lane owns the slice and this is a no-op.
   *
   * Needed because a REFUSED retry produces no migration frame at all: the
   * optimistic flip to `running` would otherwise be terminal, leaving the
   * modal on a running body with the Retry button gone for good.
   */
  markMigrationRetryRefused(retryToken: number): void;
  migrationStatus(): EpicMigrationStatus;
  /**
   * Show a Try again of the chat migration as pending, and return the binding
   * it was sent on; `null` while one is already out on this binding.
   */
  beginChatMigrationRetry(): number | null;
  /**
   * The Try again sent on `binding` was answered. Its pending state ends only
   * if that binding is still the current one: a binding lost meanwhile has
   * already ended it, and a later press on the new binding is its own.
   */
  settleChatMigrationRetry(binding: number): void;
  /** The transport leg, published so `isClean()` can read it after a detach. */
  noteTransportDetached(): void;
  /** Counts a lane `permission-changed` event that left a role. */
  notePermissionChange(): void;
}

/**
 * The worse of two transport legs, so a session reports `open` only when every
 * required leg is open.
 *
 * Ordered by how much a reader should distrust the session, not by the
 * lifecycle: `closed` outranks `reconnecting` outranks `connecting` outranks
 * `open`. `closed` leads because it is the only one that is not on its way
 * back, and `reconnecting` beats `connecting` so a leg that has been up keeps
 * saying so - `deriveConnectionStatus` folds `reconnecting` down to
 * `connecting` itself when the session has never connected, and doing it twice
 * would lose that distinction here.
 */
function mostDegradedTransportStatus(
  a: StreamConnectionStatus,
  b: StreamConnectionStatus,
): StreamConnectionStatus {
  const rank: Record<StreamConnectionStatus, number> = {
    closed: 3,
    reconnecting: 2,
    connecting: 1,
    open: 0,
  };
  return rank[a] >= rank[b] ? a : b;
}

export function createEpicControlReplica(
  sources: EpicControlReplicaSources,
): EpicControlReplica {
  const { epicId, environment, sink, effects, onAuthError, isDisposed } =
    sources;

  /**
   * The session's transport leg: the WORST of the required legs below, never
   * the last one to report.
   *
   * Last-writer-wins was the bug. The lane arm opens two sockets that
   * reconnect independently, so a status lane coming back under a records lane
   * that is still closed set this to `open` for the whole session - and once
   * the control snapshot restored `hasFreshRootSnapshotForOpenCycle`, the
   * session rendered as connected and `canSendBodyWrites` admitted writes
   * while no artifact record was arriving. `@1` is unaffected: one socket
   * reports as both legs, so the aggregate is that socket's own value.
   */
  let transportStatus: StreamConnectionStatus = "connecting";
  /**
   * The leg that carries the CONTROL SNAPSHOT (`ownsControlCycle`), tracked
   * separately for the same reason `recordsTransportStatus` is - so the
   * aggregate above can be recomputed rather than overwritten.
   */
  let controlTransportStatus: StreamConnectionStatus = "connecting";
  // Same initial value as the blended slot: before any lane reports, neither
  // is open and both say so.
  let recordsTransportStatus: StreamConnectionStatus = "connecting";
  // Keep the historical optimistic value for functional users of the blended
  // connection status. The sync pill must instead consult
  // `hasFreshCloudSyncStatus`, which is the per-cycle acknowledgement proof.
  let cloudSyncStatus: EpicCloudSyncStatus = "connected";
  let durabilityStatus: EpicDurabilityStatusV15 | null = null;
  let durabilityPauseReason: EpicDurabilityPauseReasonV15 | null = null;
  let durabilityPromotionState: EpicPromotionState | null = null;
  let localProtection: EpicLocalProtection | null = null;
  let cloudFreshness: EpicCloudFreshness | null = null;
  let artifactSync: EpicArtifactSync | null = null;
  let liveUpdatesDelayed = false;
  let outboundSyncBlocked = false;
  let refusedChanges = NO_REFUSED_CHANGES;
  let conversionLoss: EpicConversionLoss | null = null;
  let lesson: EpicMigrationLesson | null = null;
  let durabilityLegsNegotiated = false;
  let durabilityStatusNegotiated = false;
  /**
   * The last durability the host actually STATED for this epic, kept across
   * subscription cycles.
   *
   * `durabilityStatus` is cycle-scoped on purpose: last cycle's answer is not
   * evidence about this cycle's peer, so a reconnect clears it. But where an
   * epic is DURABLE is a property of the epic, not of the connection - a
   * local-homed epic does not acquire a cloud room by reconnecting - and gates
   * that fail dangerous on an absent answer need the retained fact rather than
   * the cycle's silence. See `useEpicCommentsHaveNoUsableRoom`.
   *
   * Only a positive statement writes it, so it never manufactures an answer
   * the host has not given - and a `@1.4`/`@1.5` peer's fresh frame WITHOUT
   * the key is one (its enum has no `cloud` member, so that is how such a
   * peer says cloud), which clears it. Also cleared by `beginFreshCycle`,
   * which bootstraps the epic from scratch.
   */
  let retainedDurabilityStatus: EpicDurabilityStatusV15 | null = null;
  let retainedDurabilityPauseReason: EpicDurabilityPauseReasonV15 | null = null;
  let hasFreshCloudSyncStatus = false;
  /** Counts publishes that touch the migration slice; see {@link publish}. */
  let migrationEventSeq = 0;
  /**
   * Advances every time the status lane's binding is lost (a new control
   * subscription, an in-band authority or security replacement, or a fresh
   * cycle) and every time a held socket ends a pending Try again. A Try
   * again's answer is taken only while this is the number it was sent under.
   */
  let chatMigrationBinding = 0;

  /**
   * The chat migration as the status socket's transition leaves it. A socket
   * going down HELD keeps its subscription, and its frames go on in order if
   * it resumes, so the reasons and the row stand: they are still the last the
   * host said. Only a pending Try again ends, so the button is not stuck, and
   * its answer, which may still come, ends no later press. A socket going
   * down with its subscription gone loses the binding at once, rather than at
   * the next open; that open is a fresh cycle and restates.
   */
  function chatMigrationAcrossSocketStatus(
    event: Extract<EpicControlEvent, { kind: "transport-status" }>,
  ): Partial<
    Pick<EpicControlProjection, "chatMigration" | "chatMigrationRetryPending">
  > | null {
    if (event.status === "open") return null;
    if (event.continuity === "held") {
      chatMigrationBinding += 1;
      return { chatMigrationRetryPending: false };
    }
    return loseChatMigrationBinding();
  }

  /**
   * The chat migration as a lost binding leaves it: nothing known and nothing
   * pending. The row and every reason are drawn again from the new binding's
   * snapshot and restatement.
   */
  function loseChatMigrationBinding(): Pick<
    EpicControlProjection,
    "chatMigration" | "chatMigrationRetryPending"
  > {
    chatMigrationBinding += 1;
    return {
      chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
      chatMigrationRetryPending: false,
    };
  }
  let currentStatus: StreamConnectionStatus = "connecting";
  // Flips true on the first successful connect so a later drop reads as
  // "reconnecting" rather than the bootstrap-only "connecting".
  let hasConnectedOnce = false;
  // An open editor may retain local changes while the task waits
  // for a matching pair of records and status frames.
  let currentRole: PermissionRole | null = null;
  let laneRolePending = false;
  let hasFreshRootSnapshotForOpenCycle = false;
  let hasOpenedOnce = false;
  let statusCycle = 0;
  let permissionRevision = 0;
  let observedAtMs: number | null = null;

  function syncCurrentConnectionStatus(): void {
    currentStatus = deriveConnectionStatus(
      transportStatus,
      cloudSyncStatus,
      hasConnectedOnce,
    );
  }

  /**
   * The blended status together with the raw legs it was blended from, so a
   * reader that needs to know WHERE unsynced work is sitting can never observe
   * the two out of step. Every site that moves `transportStatus` /
   * `cloudSyncStatus` / `hasFreshCloudSyncStatus` / `hasConnectedOnce` must
   * publish through this.
   */
  function connectionStateSlice(): Pick<
    EpicControlProjection,
    | "connectionStatus"
    | "hostTransportStatus"
    | "controlTransportStatus"
    | "recordsTransportStatus"
    | "cloudSyncStatus"
    | "durabilityStatus"
    | "durabilityPauseReason"
    | "durabilityPromotionState"
    | "localProtection"
    | "cloudFreshness"
    | "artifactSync"
    | "liveUpdatesDelayed"
    | "outboundSyncBlocked"
    | "refusedChanges"
    | "conversionLoss"
    | "lesson"
    | "hasCurrentStatusSnapshot"
    | "statusCycle"
    | "durabilityLegsNegotiated"
    | "durabilityStatusNegotiated"
    | "retainedDurabilityStatus"
    | "retainedDurabilityPauseReason"
    | "hasFreshCloudSyncStatus"
    | "hasConnectedOnce"
  > {
    return {
      connectionStatus: currentStatus,
      hostTransportStatus: transportStatus,
      controlTransportStatus,
      recordsTransportStatus,
      cloudSyncStatus,
      durabilityStatus,
      durabilityPauseReason,
      durabilityPromotionState,
      localProtection,
      cloudFreshness,
      artifactSync,
      liveUpdatesDelayed,
      outboundSyncBlocked,
      refusedChanges,
      conversionLoss,
      lesson,
      hasCurrentStatusSnapshot:
        hasFreshCloudSyncStatus && sources.holdsStatusSnapshot(),
      statusCycle,
      durabilityLegsNegotiated,
      durabilityStatusNegotiated,
      retainedDurabilityStatus,
      retainedDurabilityPauseReason,
      hasFreshCloudSyncStatus,
      hasConnectedOnce,
    };
  }

  /**
   * Returns the state patch that puts host dirtiness back to UNKNOWN for a new
   * subscription cycle, and — as a side effect the return type cannot express —
   * also clears the closure-local `hasFreshCloudSyncStatus`.
   *
   * Both halves have to move together. Cloud freshness is not part of the
   * dirty-proof patch because only the pill reads it, but a retained `true`
   * from the previous cycle would let the pill claim `synced` off a stale cloud
   * status the moment this cycle's snapshot arrives. Callers must apply the
   * returned patch AND accept that reset; do not lift one out.
   */
  function resetDurabilityProofForOpenCycle(): Pick<
    EpicControlProjection,
    | "artifactRoomDirtyByArtifactRoomId"
    | "rootDirty"
    | "hasDirtySnapshotForOpenCycle"
  > {
    hasFreshCloudSyncStatus = false;
    return {
      artifactRoomDirtyByArtifactRoomId: EMPTY_ARTIFACT_ROOM_DIRTY,
      rootDirty: null,
      hasDirtySnapshotForOpenCycle: false,
    };
  }

  function publish(patch: Partial<EpicControlProjection>): void {
    // Every publish that TOUCHES the migration slice advances the token,
    // wherever it comes from - a host frame, a fresh cycle's reset to idle, a
    // fatal close converted to the modal's error state, the optimistic retry
    // flip itself. Counting here rather than at the handful of call sites is
    // what makes `markMigrationRetryRefused` safe against the ones nobody
    // thought of: a rejection arriving after a reconnect had reset the slice
    // to idle would otherwise resurrect the migration modal on a session that
    // has already reopened.
    if (patch.migration !== undefined) migrationEventSeq += 1;
    sink.publish({ ...sink.read(), ...patch });
  }

  const facts: EpicSessionFacts = {
    transportStatus: () => transportStatus,
    permissionRole: () => currentRole,
    writeGateRole: () =>
      laneRolePending
        ? sink.read().confirmedPermissionRole
        : (currentRole ?? sink.read().permissionRole),
    isWritableRole: () =>
      !laneRolePending && isWritablePermissionRole(currentRole),
    hasFreshRootSnapshotForOpenCycle: () => hasFreshRootSnapshotForOpenCycle,
    canSendBodyWrites: () =>
      transportStatus === "open" &&
      hasFreshRootSnapshotForOpenCycle &&
      facts.isWritableRole(),
    degradedReason: () => {
      const state = sink.read();
      if (state.accessLost) return "access-lost";
      if (state.epicDeleted !== null) return "epic-deleted";
      if (state.migration.status === "error") return "migration-failed";
      if (state.migration.status === "not-allowed")
        return "migration-not-allowed";
      if (state.snapshotFetchError !== null)
        return state.snapshotFetchError.code;
      return null;
    },
  };

  /**
   * Move the reporting lane's leg and re-derive the session's aggregate.
   *
   * Extracted from `applyTransportStatus` so that handler stays under the
   * complexity ceiling, and because this IS one decision: which leg moved, and
   * what the session therefore reports.
   *
   * AGGREGATED, not assigned. "A required lane going away is the session's
   * problem whichever lane it was" was always the intent; taking the last
   * report satisfied it only for the lane that happened to report last, and a
   * reconnect is precisely when the two disagree.
   *
   * The fallback keeps a hypothetical third lane that claims neither role from
   * silently ceasing to move the session's status: it reports for itself,
   * exactly as before. No arm emits that shape today.
   */
  function recordLegTransportStatus(
    status: StreamConnectionStatus,
    ownsControlCycle: boolean,
    carriesRecords: boolean,
  ): void {
    if (ownsControlCycle) controlTransportStatus = status;
    // Tracked SEPARATELY from the blended slot, and only off the socket that
    // actually delivers rows - so a consumer asking "are records arriving
    // right now" reads the records leg rather than the session's aggregate.
    if (carriesRecords) recordsTransportStatus = status;
    transportStatus =
      ownsControlCycle || carriesRecords
        ? mostDegradedTransportStatus(
            controlTransportStatus,
            recordsTransportStatus,
          )
        : status;
  }

  /** Only a new control subscription can invalidate the cycle's durability proof. */
  function startSubscriptionCycle(
    event: Extract<EpicControlEvent, { kind: "transport-status" }>,
    previousTransportStatus: StreamConnectionStatus,
  ): Partial<EpicControlProjection> | null {
    if (
      !event.ownsControlCycle ||
      event.continuity === "continued" ||
      previousTransportStatus === "open" ||
      event.status !== "open"
    )
      return null;
    if (hasConnectedOnce) {
      environment.logger.debug("[epic-stream] transport open", {
        epicId,
        contextRegistered: true,
      });
    }
    durabilityStatus = null;
    durabilityPauseReason = null;
    durabilityPromotionState = null;
    localProtection = null;
    // Cleared with the rest of the cycle's durability proof. A `current`
    // retained across a re-subscribe would be this window claiming the new
    // cycle's document is up to date on the strength of the previous one's
    // reconciliation.
    cloudFreshness = null;
    artifactSync = null;
    liveUpdatesDelayed = false;
    outboundSyncBlocked = false;
    // `refusedChanges` stays: a refused change is still refused while the line
    // is down, and the next status frame restates the whole list.
    // A re-subscribe can renegotiate onto a different host incarnation, so
    // the previous cycle's answer is not evidence about this one's peer.
    durabilityLegsNegotiated = false;
    // Unlike the @1.6 legs, this capability controls the pre-status branch:
    // a peer that negotiated @1.4 or @1.5 can still report durability and
    // its initial silence is therefore not legacy reassurance.
    durabilityStatusNegotiated = event.durabilityStatusNegotiated;
    return {
      ...resetDurabilityProofForOpenCycle(),
      ...loseChatMigrationBinding(),
    };
  }

  function wasAdmitted(control: boolean) {
    return (
      (control ? controlTransportStatus : recordsTransportStatus) === "open"
    );
  }

  /**
   * `ownsControlCycle` splits this handler in two, and the split is the whole
   * point of the parameter.
   *
   * CONNECTION facts - `transportStatus`, the published slice, and the policy
   * that follows a fatal close - belong to every lane that reports one: a
   * required lane going away is the session's problem whichever lane it was.
   *
   * CYCLE facts - the durability proof and `hasFreshRootSnapshotForOpenCycle` -
   * belong only to the socket that carries the control snapshot, because a
   * control snapshot is the only thing that can re-establish them. A lane that
   * can clear them but cannot restore them is a one-way door: the records lane
   * opening late, or reconnecting while the status lane stayed up, closed the
   * write gate with no snapshot owed to reopen it, and every write was refused
   * for the rest of the connection.
   */
  function applyTransportStatus(
    event: Extract<EpicControlEvent, { kind: "transport-status" }>,
  ): void {
    const { status, reason, ownsControlCycle, carriesRecords, continuity } =
      event;
    const admitted = wasAdmitted(ownsControlCycle);
    const previousTransportStatus = transportStatus;
    recordLegTransportStatus(status, ownsControlCycle, carriesRecords);
    const cycleDurabilityState = startSubscriptionCycle(
      event,
      previousTransportStatus,
    );
    syncCurrentConnectionStatus();
    if (ownsControlCycle && continuity === null) {
      hasFreshRootSnapshotForOpenCycle = false;
      if (status === "open") {
        // The first connection starts no new cycle: the chat list may be asked
        // for before the status stream is up.
        if (hasOpenedOnce) statusCycle += 1;
        hasOpenedOnce = true;
      }
    }
    publish({
      ...cycleDurabilityState,
      ...connectionStateSlice(),
      ...(ownsControlCycle ? chatMigrationAcrossSocketStatus(event) : null),
    });
    if (isFatalClose(status, reason)) {
      const { details } = reason;
      // Let auth expiry reach the revalidation path even during migration.
      if (
        details.code !== "UNAUTHORIZED" &&
        sink.read().migration.status === "running"
      ) {
        // The controller still needs the terminal lane verdict when the modal
        // owns its presentation.
        publish({
          migration: ERROR_MIGRATION_SLICE,
          ...(details.code === "INCOMPATIBLE"
            ? { snapshotFetchError: snapshotFetchErrorFrom(details) }
            : null),
        });
        return;
      }
      if (isUnavailableFatal(details)) {
        publish({ snapshotFetchError: snapshotFetchErrorFrom(details) });
        return;
      }
      if (details.code === "UNAUTHORIZED") {
        // The stream owns UNAUTHORIZED recovery now: it stays "reconnecting"
        // and self-revalidates, so a terminal closed/UNAUTHORIZED means it GAVE
        // UP - the credential was rejected (the stream's revalidator already
        // signed out) or the host kept rejecting a still-valid bearer (reload
        // required). Surface the error so the user isn't stranded on a silent
        // "closed"; keep the revalidate as the sign-out cascade's net
        // (single-flight, a no-op once already settled).
        publish({ snapshotFetchError: signInFailure(reason, admitted) });
        onAuthError?.();
        return;
      }
      publish({ snapshotFetchError: snapshotFetchErrorFrom(details) });
      return;
    }
    // Continuation owes no snapshot or cloud-status frame to drain writes
    // queued during the hold. The existing cycle's role proof still applies.
    if (status === "open" && continuity === "continued") {
      effects.drainWritePathsAfterReconnect();
    }
  }

  function applyCloudSyncStatus(
    status: EpicCloudSyncStatus,
    durable: EpicCloudSyncDurability,
  ): void {
    const previousCloudSyncStatus = cloudSyncStatus;
    cloudSyncStatus = status;
    durabilityStatus = durable.durability ?? null;
    durabilityPauseReason =
      durable.durability === "paused" ? (durable.pauseReason ?? null) : null;
    if (durabilityStatus !== null) {
      retainedDurabilityStatus = durabilityStatus;
      retainedDurabilityPauseReason = durabilityPauseReason;
    } else {
      // THE RETAINED PAIR ONLY SURVIVES SILENCE, and a frame is not silence.
      //
      // `currentOrRetainedDurabilityStatement` says it falls back "only while
      // this cycle is silent", and the window it exists for is the beat
      // between a reconnect clearing the cycle's own status and the next
      // status frame arriving. Reaching this branch means that frame HAS
      // arrived and did not carry `durability`, so whatever the omission
      // means, it is not silence - and both readings of it agree that the
      // retained `local`/`promoting` must go:
      //
      //  - A `@1.4`/`@1.5` peer (`!peerSpeaksDurabilityLegs`) cannot express
      //    `cloud` at all, so its omission IS the positive cloud statement -
      //    the reading `useEpicCommentRoomAvailability` and
      //    the session's home write-through already make of the same frame. A promotion
      //    that completes under such a peer ends in exactly this frame.
      //  - A `@1.6` peer's omission is the wire's stated UNKNOWN. Unknown is
      //    not "still local": every gate that reads the retained statement
      //    (`isLocalHomedEpicHandle`, the dispatch-time comment and
      //    attachment gates, the local-home registry) grants the local-home
      //    EXEMPTION on it, so retaining a stale `local` here kept those
      //    gates answering "local-homed" - and dispatching on the retained
      //    host credential after a demotion - for an epic whose home this
      //    frame declined to state. `null` is the cloud direction, which is
      //    the direction an unproven home has to fail in.
      //
      // The distinction between the two readings still matters for
      // `durabilityStatus` itself and for `syncedClaimIsHonest`, which is why
      // it survives in the branches above and not in this one.
      retainedDurabilityStatus = null;
      retainedDurabilityPauseReason = null;
    }
    durabilityPromotionState = durable.promotionState ?? null;
    localProtection = durable.localProtection ?? null;
    cloudFreshness = durable.freshness ?? null;
    artifactSync = durable.artifactSync ?? null;
    liveUpdatesDelayed = durable.liveUpdatesDelayed === true;
    outboundSyncBlocked = durable.outboundSyncBlocked === true;
    refusedChanges = durable.refusedChanges ?? NO_REFUSED_CHANGES;
    conversionLoss = durable.conversionLoss ?? null;
    lesson = durable.lesson ?? null;
    // Recorded from the SAME frame the legs came on, so the reading "this
    // peer omitted a leg it speaks" is made against the peer that actually
    // omitted it rather than against whatever the handshake looks like by the
    // time a selector runs.
    durabilityLegsNegotiated = durable.peerSpeaksDurabilityLegs;
    hasFreshCloudSyncStatus = true;
    if (
      hasConnectedOnce &&
      previousCloudSyncStatus !== "connected" &&
      status === "connected"
    ) {
      // Wake-recovery latency marker: the host<->cloud link is back online.
      // Paired with the `[stream] reconnectAll` log, the gap between them is
      // the measured time-to-online after wake. `hasConnectedOnce` keeps this
      // to genuine RE-connections (wake) - not the first connect or a
      // `requestFreshSnapshot` re-open, which would pollute the trace.
      environment.logger.debug("[epic-stream] cloud sync connected", {
        epicId,
      });
    }
    // A genuine cloud "connected" frame is the ONLY thing that latches
    // "connected once" - never the optimistic default - so a new room's
    // pre-connect catch-up reads as the bootstrap "connecting" while a drop
    // AFTER a real connect reads as "reconnecting".
    if (status === "connected") hasConnectedOnce = true;
    syncCurrentConnectionStatus();
    publish(connectionStateSlice());
    effects.drainWritePathsAfterReconnect();
  }

  // A status snapshot settles overlays even if records are still pending.
  // It alone cannot change the role of an already admitted document.
  function noteControlSnapshot(): void {
    hasFreshRootSnapshotForOpenCycle = true;
  }

  function adoptSnapshotRole(role: PermissionRole | null): void {
    currentRole = role;
    laneRolePending = false;
    noteControlSnapshot();
  }

  function applyPermissionChanged(role: PermissionRole | null): void {
    // The clears run BEFORE the role moves and before anything is published,
    // exactly as the closure ordered them. A queue cleared afterwards is a
    // queue that was briefly drainable under a role that had already changed.
    if (role === null) {
      effects.clearLocalWritePaths();
      currentRole = null;
      laneRolePending = false;
      // It was said to somebody with access. Should they get it back, the host
      // says it again.
      lesson = null;
      publish({
        permissionRole: null,
        confirmedPermissionRole: null,
        accessLost: true,
        lesson,
      });
      return;
    }
    // Every role that remains may write, so a role MOVE (owner to editor)
    // keeps every local write path valid. Losing the role entirely is the only
    // downgrade left, and it returned above.
    currentRole = role;
    permissionRevision += 1;
    publish({
      permissionRole: role,
      confirmedPermissionRole: role,
      permissionRevision,
      accessLost: false,
    });
  }

  return {
    planeId: EPIC_CONTROL_PLANE_ID,
    // Control-plane facts are records with barrier semantics on an urgent lane,
    // not a class of their own.
    dataClass: "records",
    sink,
    facts,

    apply(event: EpicControlEvent): ReplicaApplyOutcome {
      if (isDisposed()) return { kind: "ignored", reason: "disposed" };
      observedAtMs = environment.clock.now();
      switch (event.kind) {
        case "permission-changed":
          applyPermissionChanged(event.role);
          break;
        case "control-snapshot":
          // A missing half of the lane pair suspends actions without
          // revoking access or discarding edits. Only permission-changed
          // with an explicit loss may do that. `confirmedPermissionRole`
          // keeps the last confirmed role for the person's own actions.
          if (event.role === null) {
            laneRolePending = true;
            publish({ permissionRole: null });
          } else {
            adoptSnapshotRole(event.role);
            const { snapshotFetchError } = sink.read();
            publish({
              permissionRole: event.role,
              confirmedPermissionRole: event.role,
              accessLost: false,
              ...(snapshotFetchError &&
              (snapshotFetchError.code === "INCOMPATIBLE" ||
                isTaskRefusal(snapshotFetchError.code) ||
                snapshotFetchError.code === "UNAUTHORIZED")
                ? { snapshotFetchError: null }
                : null),
            });
          }
          break;
        case "cloud-sync-status":
          applyCloudSyncStatus(event.status, event.durability);
          break;
        case "dirty-snapshot":
          publish({
            rootDirty: event.rootDirty,
            hasDirtySnapshotForOpenCycle: true,
          });
          break;
        case "epic-deleted":
          // Record the remote-delete signal + attribution. The app-level access
          // coordinator observes this and force-closes the tab (redirecting an
          // active tab to landing); no further local work is needed here.
          publish({ epicDeleted: event.attribution });
          break;
        case "migration":
          applyMigration(event.migration);
          break;
        case "chat-migration": {
          const held = sink.read().chatMigration;
          const next = applyChatMigrationChange(held, event.change);
          if (next !== held) publish({ chatMigration: next });
          break;
        }
        case "transport-status":
          applyTransportStatus(event);
          break;
      }
      // The control lane on this line carries no cursor of its own.
      return { kind: "applied", cursor: null };
    },

    project(): void {
      sink.publish(sink.read());
    },

    watermark: () => null,

    freshness(): ClassFreshness {
      return deriveClassFreshness({
        planeId: EPIC_CONTROL_PLANE_ID,
        dataClass: "records",
        session: facts,
        observedAtMs,
      });
    },

    /**
     * Return to the pre-snapshot condition for an AUTHORITY-driven replacement.
     *
     * Two facts survive it, and both are terminal for the session rather than
     * for the replica: a remote delete (`epicDeleted`) and a revocation
     * (`accessLost`). The app-level access coordinator force-closes the tab on
     * the first and gates on the second, and neither is undone by the authority
     * reissuing an epoch - a replacement that resurrected access would hand the
     * user an epic they have been told they no longer have.
     *
     * Nothing calls this today: `requestFreshSnapshot` is client-initiated and
     * routes through `beginFreshCycle` instead. It is the seam's contract, and
     * the lane adapters are what will exercise it.
     */
    reset(_cause: ReplicaResetCause): void {
      transportStatus = "connecting";
      // Both legs, or the next lane report re-derives the aggregate from a
      // pre-reset value this reset was supposed to have cleared.
      controlTransportStatus = "connecting";
      recordsTransportStatus = "connecting";
      cloudSyncStatus = "connected";
      // An authority-driven replacement replaces the EPIC, so even the
      // retained durability is not evidence about what arrives next.
      durabilityStatus = null;
      durabilityPauseReason = null;
      durabilityPromotionState = null;
      localProtection = null;
      cloudFreshness = null;
      artifactSync = null;
      liveUpdatesDelayed = false;
      outboundSyncBlocked = false;
      refusedChanges = NO_REFUSED_CHANGES;
      conversionLoss = null;
      lesson = null;
      durabilityLegsNegotiated = false;
      durabilityStatusNegotiated = false;
      retainedDurabilityStatus = null;
      retainedDurabilityPauseReason = null;
      hasFreshCloudSyncStatus = false;
      hasConnectedOnce = false;
      currentRole = null;
      laneRolePending = false;
      hasFreshRootSnapshotForOpenCycle = false;
      statusCycle += 1;
      currentStatus = deriveConnectionStatus(
        transportStatus,
        cloudSyncStatus,
        hasConnectedOnce,
      );
      observedAtMs = null;
      chatMigrationBinding += 1;
      const held = sink.read();
      sink.publish({
        ...INITIAL_CONTROL_PROJECTION,
        statusCycle,
        permissionRevision,
        accessLost: held.accessLost,
        epicDeleted: held.epicDeleted,
      });
    },

    dispose(): void {
      // Nothing to release: this plane holds no docs, no timers and no sockets.
    },

    adoptSnapshotRole,
    noteControlSnapshot,
    notePermissionChange(): void {
      if (isDisposed()) return;
      permissionRevision += 1;
      publish({ permissionRevision });
    },

    noteSnapshotLanded(role: PermissionRole | null): void {
      const state = sink.read();
      publish({
        permissionRole: role,
        confirmedPermissionRole: role ?? state.confirmedPermissionRole,
        accessLost: role === null ? state.accessLost : false,
        snapshotFetchError: null,
        // The snapshot landing is the unambiguous "migration succeeded" signal
        // - there is nothing further to render.
        migration:
          state.migration.status === "idle"
            ? state.migration
            : IDLE_MIGRATION_SLICE,
      });
    },

    lowerConfirmedRole(role: PermissionRole | null): void {
      const confirmed = sink.read().confirmedPermissionRole;
      if (role === null || (confirmed === "owner" && role !== "owner"))
        publish({ confirmedPermissionRole: role });
    },

    beginFreshCycle(retainAdmittedRole): void {
      if (!retainAdmittedRole && laneRolePending) currentRole = null;
      // Incompatible transport suspends proof. The old role only authorizes
      // retention until status and records agree again.
      laneRolePending = retainAdmittedRole;
      transportStatus = "connecting";
      // Both legs, for the reason `reset` gives.
      controlTransportStatus = "connecting";
      recordsTransportStatus = "connecting";
      cloudSyncStatus = "connected";
      durabilityStatus = null;
      durabilityPauseReason = null;
      durabilityPromotionState = null;
      localProtection = null;
      cloudFreshness = null;
      artifactSync = null;
      liveUpdatesDelayed = false;
      outboundSyncBlocked = false;
      refusedChanges = NO_REFUSED_CHANGES;
      conversionLoss = null;
      lesson = null;
      durabilityLegsNegotiated = false;
      durabilityStatusNegotiated = false;
      // Cleared HERE and not on an ordinary cycle reset: a re-subscribe is
      // the same epic reconnecting, while this is a bootstrap from scratch,
      // and carrying a retained durability across it would be the previous
      // epic session answering for a new one.
      retainedDurabilityStatus = null;
      retainedDurabilityPauseReason = null;
      const cycleDurabilityState = resetDurabilityProofForOpenCycle();
      // A fresh re-subscribe bootstraps from scratch, so the next connect is
      // "connecting", not "reconnecting": clear the latch and let only a
      // genuine cloud "connected" frame re-arm it.
      hasConnectedOnce = false;
      currentStatus = deriveConnectionStatus(
        transportStatus,
        cloudSyncStatus,
        hasConnectedOnce,
      );
      hasFreshRootSnapshotForOpenCycle = false;
      // At once, not only as the new connection opens: until then a list that
      // was read before would still pass as whole.
      statusCycle += 1;
      const { snapshotFetchError } = sink.read();
      publish({
        ...connectionStateSlice(),
        snapshotFetchError:
          retainAdmittedRole && snapshotFetchError?.code === "INCOMPATIBLE"
            ? snapshotFetchError
            : null,
        // Reset eagerly for an explicit rebuild. Automatic reconnects repeat
        // this reset at their next `open` transition.
        ...cycleDurabilityState,
        // Re-subscribing is the moment the migration story restarts - the host
        // will re-emit `migrationStarted` if the new subscription still hits
        // the migration path.
        migration: IDLE_MIGRATION_SLICE,
        ...loseChatMigrationBinding(),
      });
    },

    publishStatusAuthority(authorityEpoch): void {
      if (sink.read().statusAuthorityEpoch === authorityEpoch) return;
      publish({ statusAuthorityEpoch: authorityEpoch });
    },

    beginAuthorityReplacementCycle(rowsAlreadyFromIt: boolean): void {
      currentRole = null;
      if (!rowsAlreadyFromIt) statusCycle += 1;
      // Deliberately NOT `transportStatus` / the two legs / `hasConnectedOnce`
      // / `cloudSyncStatus`: the sessions behind them are still open and will
      // not report again, so whatever they last reported stays the truth.
      const cycleDurabilityState = resetDurabilityProofForOpenCycle();
      const { snapshotFetchError } = sink.read();
      hasFreshRootSnapshotForOpenCycle = false;
      publish({
        // The slice re-publishes the untouched legs alongside the cleared
        // durability proof, so the projection stays one consistent cycle.
        ...connectionStateSlice(),
        snapshotFetchError:
          snapshotFetchError?.code === "INCOMPATIBLE"
            ? snapshotFetchError
            : null,
        ...cycleDurabilityState,
        // The replacement snapshot the host sends next restarts the migration
        // story exactly as a re-subscribe would.
        migration: IDLE_MIGRATION_SLICE,
        ...loseChatMigrationBinding(),
      });
    },

    clearRootSnapshotFreshness(): void {
      hasFreshRootSnapshotForOpenCycle = false;
    },

    markMigrationRetrying(): number {
      publish({
        migration: { ...PREPARING_MIGRATION, retryIsUnanswered: true },
      });
      // AFTER the publish, which advanced the counter itself. The token means
      // "nothing has touched the migration slice since this flip", so it has
      // to include the flip.
      return migrationEventSeq;
    },

    markMigrationRetryRefused(retryToken: number): void {
      // The host has spoken since the optimistic flip - it accepted the retry
      // and is reporting on it, or it failed the migration outright. Either
      // way the status lane owns the slice now, and restoring an error over a
      // running migration would be this method inventing a failure.
      //
      // A token rather than a value comparison, because the two states SHOW
      // alike: but for its mark, `markMigrationRetrying` publishes exactly
      // the shape a genuine `migrationStarted` publishes, deliberately, so the
      // modal does not flicker between them.
      if (migrationEventSeq !== retryToken) return;
      publish({ migration: ERROR_MIGRATION_SLICE });
    },

    migrationStatus: () => sink.read().migration.status,

    beginChatMigrationRetry(): number | null {
      if (sink.read().chatMigrationRetryPending) return null;
      publish({ chatMigrationRetryPending: true });
      return chatMigrationBinding;
    },

    settleChatMigrationRetry(binding: number): void {
      if (binding !== chatMigrationBinding) return;
      publish({ chatMigrationRetryPending: false });
    },

    noteTransportDetached(): void {
      // The PUBLISHED leg only. `isClean()` and the sync pill read it, and the
      // handle is unreachable from the transport now, so leaving the last live
      // reading in place would lie. (The registry's cap predicate no longer
      // reads the transport; a retained buffer is protected from the cap
      // structurally - it lives outside the registry's walk - and by being
      // dirty by construction.)
      //
      // The internal `transportStatus` is deliberately NOT moved, and that is
      // not an oversight. A retained handle's projected state freezes at its
      // retention-time values - that is the contract the unsynced-edits
      // projection reports against - and the internal leg is what
      // `applyLocalUpdate` gates on. Flipping it to `"closed"` would start
      // QUEUEING post-detach edits into a buffer nothing will ever drain,
      // growing `unsyncedQueueSize` on a handle whose whole promise is that it
      // takes no further input.
      publish({
        hostTransportStatus: "closed",
        controlTransportStatus: "closed",
        recordsTransportStatus: "closed",
      });
    },
  };

  function applyMigration(migration: EpicMigrationEvent): void {
    switch (migration.phase) {
      case "started":
        // First tick of a migration. Snap the slice into the running shape with
        // placeholder counts so the modal can render the Prepare row
        // immediately - the host will follow up with a
        // `migrationProgress(prepare, 0, 1)` frame right away.
        publish({ migration: PREPARING_MIGRATION });
        return;
      case "progress":
        publish({
          migration: {
            status: "running",
            phase: migration.step,
            ...(migration.waitingFor && { waitingFor: migration.waitingFor }),
            chunksDone: migration.chunksDone,
            chunksTotal: migration.chunksTotal > 0 ? migration.chunksTotal : 1,
          },
        });
        return;
      case "failed":
        // Host kept the WS alive so the modal's Retry button can fire
        // `retryMigration` in-stream. The reason is a failure code or, on
        // the older subscribe, an exception's text, so the line carries it only
        // as a code. The modal copy never displays it.
        environment.logger.warn(
          "[epic-migration] host reported migrationFailed",
          {
            epicId,
            code: remoteCodeForLog(migration.reason),
            reasonChars: migration.reason.length,
          },
        );
        publish({
          migration: {
            ...ERROR_MIGRATION_SLICE,
            failureCode: migration.reason,
          },
        });
        return;
      case "not-allowed":
        // The epic needs a major migration this caller may not perform (a
        // sub-editor role). The host did not start one and there is nothing to
        // retry, so this is a distinct terminal state from `error`: the modal
        // shows a fixed "ask an owner/editor" message.
        publish({ migration: NOT_ALLOWED_MIGRATION_SLICE });
        return;
    }
  }
}
