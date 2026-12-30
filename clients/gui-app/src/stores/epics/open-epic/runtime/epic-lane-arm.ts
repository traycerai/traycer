import { isIndexedArtifactPair } from "@traycer/protocol/host/epic/artifact-pair";
/**
 * The lane arm: the adapters wired to the replicas.
 *
 * Route decoded frames to the replicas and coordinate which facts are
 * published after a complete envelope has been applied.
 *
 * ## The four wiring obligations, and where each one is discharged
 *
 * 1. **`readAppliedCursor` reads the REPLICA's watermark.** It is
 *    {@link EpicLaneStateReplica.appliedCursor}, which moves only after a whole
 *    envelope is applied. An adapter-held arrival counter would advance on a
 *    delta the replica ignored - a stale revision, an absorbed tombstone, a torn
 *    apply - and the next resume would ask the host to continue from work this
 *    client never finished.
 * 2. **The typed replica applies `EpicStateRow`.** Owned by the state replica;
 *    this module only hands it events and republishes when it says something
 *    moved.
 * 3. **`observedAuthorityEpoch()` is what a body lane attaches under.** Exposed
 *    off the status adapter, which keeps it across `detach()` on purpose - the
 *    epoch is a fact about the host's replica, not about a socket.
 * 4. **Both lanes may request replacement and the RUNTIME coalesces.** Both
 *    adapters' `requestReplacement` funnel into one callback here, and the
 *    runtime decides once. Two lanes each asking for one real epoch change is
 *    two true statements, not two replacements.
 *
 * Status frames are translated into the control replica's events. It owns
 * permissions, migration, transport continuity and freshness.
 */
import type {
  AdapterDetachReason,
  ControlEvent,
  LaneCursor,
  ReplicaReplacementReason,
  ReplicaResetCause,
  ReplicaTransitionToken,
  RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import {
  authorityEpochTransition,
  compareLaneCursors,
} from "@traycer-clients/shared/replica-runtime";
import {
  EPIC_ARTIFACT_PAIR_NOT_SELECTED_CODE,
  type EpicArtifactPair,
} from "@traycer/protocol/host/epic/artifact-pair";
import type { EpicStatusArtifactPairEvent } from "@traycer-clients/shared/epic-lanes/epic-status-lane-adapter";
import { EPIC_STATE_V2_LANE_ID } from "@traycer-clients/shared/epic-lanes/lane-events";
import type { ArtifactRecordMode } from "./epic-runtime-projection";
import type {
  ArtifactStreamClientFactory,
  EpicStateLaneAdapter,
  EpicStateLaneEvent,
  EpicStateStreamClientFactory,
  EpicStatusLaneAdapter,
  EpicStatusStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import {
  createEpicStateLaneAdapter,
  createEpicStatusLaneAdapter,
  createWorkspaceContextRefreshPolicy,
} from "@traycer-clients/shared/epic-lanes";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { StreamMethodSupport } from "@traycer/protocol/host-transport/stream-session";
import type { ArtifactSubscribeSeedOffer } from "@traycer/protocol/host/epic/artifact-subscribe";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { EpicControlEvent, EpicRoomEvent } from "./epic-runtime-events";
import {
  createEpicArtifactBodyLanes,
  type EpicArtifactBodyLanes,
} from "./epic-artifact-body-lanes";
import { isMethodIncompatibleClose } from "@traycer-clients/shared/host-transport/i-stream-session";
import { legacyControlEventOf } from "./lane-control-translation";
import {
  createEpicLaneStateReplica,
  type EpicLaneStateReplica,
  type EpicLaneStateSlices,
} from "./epic-lane-state-replica";
import type { RetainedValueSize } from "@/stores/replica-memory/retained-value-size";
import type { EpicStateTaskSelection } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import {
  STATE_STREAM_VERSION_UNAVAILABLE,
  STREAM_DECLARATION_REQUIRES_SELECTION,
} from "@traycer/protocol/host-transport/remote/stream-codec";

import type { EpicArtifactsChanged } from "@traycer/protocol/host/epic/index-read";

type MatchedArtifactRecords = Omit<ArtifactRecordMode, "replicaGeneration">;

export interface EpicLaneArmSources {
  readonly onArtifactRecordMode?: (mode: MatchedArtifactRecords | null) => void;
  readonly onArtifactIndexNotice?: (frame: EpicArtifactsChanged) => void;
  readonly hasFreshStatusSnapshot?: () => boolean;
  readonly needsLegacyRecordsProof?: () => boolean;
  readonly onLegacyRecordsResumed?: (authorityEpoch: string) => void;
  readonly taskSelectedState?:
    | {
        readonly hasReadGrant: () => boolean;
        readonly indexSupport: () => StreamMethodSupport;
        readonly hasDeclarationProof: () => boolean;
      }
    | undefined;
  readonly onRetainedRowsChanged?: (size: RetainedValueSize) => void;
  readonly epicId: string;
  readonly environment: RuntimeEnvironment;
  readonly stateStreamClientFactory: EpicStateStreamClientFactory;
  readonly statusStreamClientFactory: EpicStatusStreamClientFactory;
  readonly getCurrentUserId: () => string | null;
  readonly isDisposed: () => boolean;
  /** Publish the records lane's populations. Called only when they moved. */
  readonly onStateSlices: (slices: EpicLaneStateSlices) => void;
  /**
   * The records lane's snapshot or accepted resume landed.
   *
   * Separate from `onStateSlices` because that one fires only when the
   * populations moved, and a lead snapshot for an epic with no artifacts moves
   * nothing while still being the authoritative answer.
   */
  readonly onStateLeadSnapshot: (
    authorityEpoch: string,
    resumed: boolean,
    wholeList: boolean,
  ) => void;
  /** One control event, already in the `@1` replica's vocabulary. */
  readonly onControlEvent: (event: EpicControlEvent) => void;
  /**
   * `epic.getWorkspaceContext@1.0`, on the main thread's requester.
   *
   * The READ only. When to issue it is this arm's business, because the
   * contract's refetch obligation is written in terms of the control lane's
   * own frames and this is the module that holds them - see
   * {@link workspaceContext}.
   */
  readonly getWorkspaceContext: () => Promise<EarlyMetaEpic>;
  /**
   * Where a workspace context lands. The runtime reuses @1's record metadata
   * projection for `snapshotMeta`, but leaves permission projection to the
   * status lane. A cached workspace response is not a role update.
   */
  readonly onWorkspaceContext: (context: EarlyMetaEpic) => void;
  /**
   * Either lane asking for the replica to be rebuilt. The runtime coalesces on
   * `transition` - two lanes reporting ONE epoch change is two true statements,
   * and only the transition identifies it as one occurrence (the two can name
   * the reason differently).
   */
  readonly onReplacementRequested: (
    reason: ReplicaReplacementReason,
    transition: ReplicaTransitionToken,
  ) => void;
  readonly artifactStreamClientFactory: ArtifactStreamClientFactory;
  /** What this client holds for one body. Wired to the artifact-body tier. */
  readonly readDocSeed: (
    artifactId: string,
  ) => ArtifactSubscribeSeedOffer | null;
  readonly readBodyPosition: (
    artifactId: string,
    docGuid: string,
  ) => number | null;
  /** One decoded body frame, in the rooms plane's vocabulary. */
  readonly onRoomEvent: (event: EpicRoomEvent, bodyMoved: boolean) => void;
  /** A control frame proves the status lane can serve this connection. */
  readonly onProbeSucceeded: () => void;
  /** The current selection cannot reopen its records lane at this epoch. */
  readonly onArtifactMembershipLaneEnded?: (code: string) => void;
  readonly onArtifactMembershipReadSettled?: (applied: boolean) => void;
  /** A required status, records or body lane was refused by the host. */
  readonly onRequiredLaneUnsupported: (
    lane: "status" | "other",
    reason: FatalErrorDetails,
  ) => void;
}

export interface EpicLaneArm {
  /**
   * Open ONLY the status lane, as the capability probe for a connection whose
   * manifest has not resolved.
   *
   * This exists because "unknown support is not a selection" and a subscribe is
   * the only thing that can settle it: the client learns a method's support
   * from a subscribe COMPLETING (`applyHostManifest` runs with the subscribed
   * method's outcome), so a runtime that installs no arm while it waits for
   * support to resolve waits forever - there is nothing else in the epic
   * session that would ask.
   *
   * The probe is the status lane rather than a throwaway request because the
   * open is not wasted on the arm it is probing FOR: on a lane host this
   * stream is the real status lane, and {@link attach} adopts it instead of
   * opening a second one. On an old host the subscribe resolves
   * method-unsupported, which is the typed answer that installs legacy, and
   * the cost is the one rejected subscribe that answer requires.
   */
  probe(): void;
  /**
   * Open both lanes, adopting a stream {@link probe} already opened.
   *
   * Idempotent per lane: attaching after a probe opens the records lane only,
   * so the probe-then-lanes path costs exactly one status open, not two.
   */
  attach(): void;
  detach(reason: AdapterDetachReason): void;
  /** Close the sockets, keep the replicas - the retained-handle path. */
  closeTransport(): void;
  openTransport(): void;
  /** Re-open only the records subscription under the current resume policy. */
  reopenRecordsTransport(): void;
  refreshArtifactMembership(): boolean;
  interruptArtifactMembershipRead(): boolean;
  /** Re-evaluate a selected state line when the effective offer changes. */
  syncTaskStateSelection(): void;
  /**
   * The epoch a body lane must attach under, or `null` before the first status
   * snapshot. Read from the STATUS adapter rather than from the records lane's
   * cursor, because a body may legitimately be attached before the records lane
   * has produced any position at all.
   */
  observedAuthorityEpoch(): string | null;
  /** The records lane's applied watermark - what a resume may offer. */
  appliedCursor(): LaneCursor | null;
  requiresMatchedArtifactMode(): boolean;
  /** The records lane's populations, as last recomputed. */
  stateSlices(): EpicLaneStateSlices;
  artifactRevision(artifactId: string): number | null;
  /**
   * The per-body lanes. Exposed rather than folded in, because the demand on
   * them is the UI's (a mounted tile's lease), not this arm's.
   */
  readonly bodies: EpicArtifactBodyLanes;
  /**
   * Discard the lanes' replica state, carrying the cause. Sockets are the
   * caller's business.
   *
   * Takes the provenance rather than assuming one: a manifest change, a
   * resume-too-old and a user-requested reseed all empty the same replica and
   * differ only in what may be CLAIMED about why, and a hardcoded reason here
   * would put a fabricated authority event into logs and the replay harness.
   */
  reset(cause: ReplicaResetCause): void;
  /**
   * Reopen the body lanes a whole-plane reset left owing nothing, if this cause
   * is one that needs it.
   *
   * Called by the runtime AFTER the body tier has actually been emptied, which
   * is why it is not folded into {@link reset} - see the implementation. A
   * no-op for every cause that moves the authority epoch, since the control
   * handler's own epoch sync rebuilds those.
   */
  rebuildBodiesAfterReset(cause: ReplicaResetCause): void;
}

export function createEpicLaneArm(sources: EpicLaneArmSources): EpicLaneArm {
  const {
    epicId,
    environment,
    stateStreamClientFactory,
    statusStreamClientFactory,
    getCurrentUserId,
    isDisposed,
    onStateSlices,
    onStateLeadSnapshot,
    onControlEvent,
    getWorkspaceContext,
    onWorkspaceContext,
    onReplacementRequested: reportReplacementRequested,
    artifactStreamClientFactory,
    readDocSeed,
    readBodyPosition,
    onRoomEvent,
    onProbeSucceeded,
    onRequiredLaneUnsupported,
  } = sources;

  /**
   * The `epic.getWorkspaceContext@1.0` fetch-and-REFETCH policy, living here
   * because its triggers are this module's frames.
   *
   * The read is a one-liner; the contract is the refetch obligation, which is
   * written in terms of the CONTROL LANE - "fetch at tab open, and REFETCH on
   * reconnect and on every migration or permission frame" - plus the epoch
   * change that a completing migration IS. Every one of those is a value this
   * arm holds and the runtime above does not: the runtime sees control events
   * only after {@link legacyControlEventOf} has translated them into the `@1`
   * vocabulary, and the policy folds the LANE's.
   *
   * Constructed once and never disposed here. Its `isDisposed` is the
   * RUNTIME's, which is the lifetime that actually bounds it, and disposal is
   * terminal - so calling it from {@link EpicLaneArm.detach} would silently
   * retire the context refresh for every arm installed after a
   * `manifest-changed` replacement, on a path whose whole purpose is to
   * re-install the lanes.
   */
  const workspaceContext = createWorkspaceContextRefreshPolicy({
    epicId,
    environment,
    fetch: () => getWorkspaceContext(),
    onContext: (context) => {
      onWorkspaceContext(context);
    },
    // The policy has already logged the failure with its cause. There is no
    // composition-level remedy on THIS arm and saying so is the honest
    // handling: the contract's degrade for an unsupported read is the legacy
    // adapter, and a connection that reached this code is one whose three lane
    // stream methods are supported - so it is not going to legacy, and the
    // outcome is the same `snapshotMeta` a lane session had before this policy
    // existed. Latching a failure would be worse than reporting it, since the
    // next trigger's fetch is exactly what recovers a transient one.
    //
    // Workspace context shipped with the three task lanes. A failed read
    // leaves the refresh pending for the next policy trigger.
    //
    // "The next trigger" is the policy's obligation, not this arm's, and it
    // holds because the policy retries a first read that failed on the status
    // lane's first `"open"`. That is the one trigger with no natural
    // successor; every other one recurs on its own.
    onError: () => {},
    isDisposed,
  });

  /**
   * Every replacement request, from either lane or any body, plus the ONE
   * refresh trigger the policy cannot infer from a control frame.
   *
   * All six `ReplicaReplacementReason` members feed it, and that is the
   * contract rather than an over-approximation: the policy's own cause is
   * named `"authority-epoch-changed"` and documented as "a replacement, or a
   * migration completing", so a replacement IS the trigger. A completing
   * migration is the case that motivated it - there is no "migration
   * completed" frame anywhere in this design, so a policy watching only
   * control events would refetch throughout a migration and never once after
   * it, which is the single moment the context is most likely to have moved.
   *
   * Cost of the coarse read is bounded by the policy's own coalescing: at most
   * one request in flight, and a trigger that arrives during one sets a re-run
   * flag rather than starting a second.
   */
  function onReplacementRequested(
    reason: ReplicaReplacementReason,
    transition: ReplicaTransitionToken,
  ): void {
    workspaceContext.noteAuthorityEpochChanged();
    reportReplacementRequested(reason, transition);
  }

  let statusAttestedPair: EpicStatusArtifactPairEvent | null = null;
  let legacyStatusEpoch: string | null = null;
  let pickedPair: {
    readonly authorityEpoch: string;
    readonly pair: EpicArtifactPair;
  } | null = null;
  let statusServesPair: boolean | null = null;
  let stateMajor: number | null = null;
  let statusOpen = false;
  let statusHeld = false;
  let statusClosed = false;
  /** Whether this status cycle has named what records the task has. */
  let statusAnswered = false;
  let statusSecurityEpoch: number | null = null;
  let recordsOpen = false;
  let recordsLead: LaneCursor | null = null;
  let needsFreshRecordsLead = false;
  let readingArtifactMembership = false;
  let cycle = 0;
  let publishedMode: MatchedArtifactRecords | null = null;
  let activeTaskSelection: EpicStateTaskSelection | null = null;
  let statusCycle = 0;
  let attemptStatusCycle = 0;

  let recordsAttempt = 0;
  let attemptEpoch: string | null = null;
  // A refusal is charged to the open's epoch, never to the next status frame.
  let refusedEpoch: string | null = null;
  let refusedAttempt = false;
  let missedLead = false;
  let queuedReopen: number | null = null;

  function requiresMatchedArtifactMode(): boolean {
    return (
      sources.taskSelectedState !== undefined ||
      statusServesPair === true ||
      stateMajor === 2 ||
      (statusServesPair === null && stateMajor === 1)
    );
  }

  function readAttestedTaskState(): EpicStateTaskSelection | null {
    if (sources.taskSelectedState?.hasReadGrant() !== true) return null;
    if (statusServesPair === false && legacyStatusEpoch !== null)
      return { pair: "state1", authorityEpoch: legacyStatusEpoch };
    const selected = statusAttestedPair;
    if (selected?.pair === "state1" || isIndexedArtifactPair(selected?.pair))
      return { pair: selected.pair, authorityEpoch: selected.authorityEpoch };
    return null;
  }

  function readTaskStateSelection(): EpicStateTaskSelection | null {
    if (!statusOpen) return null;
    const selected = readAttestedTaskState();
    return selected?.pair === "state2Index1" &&
      sources.taskSelectedState?.indexSupport() !== "supported"
      ? null
      : selected;
  }

  function hasActiveTaskSelection(selection: EpicStateTaskSelection): boolean {
    return (
      activeTaskSelection?.pair === selection.pair &&
      activeTaskSelection.authorityEpoch === selection.authorityEpoch
    );
  }

  function recordsSelection():
    | EpicStateTaskSelection
    | EpicStatusArtifactPairEvent
    | null {
    if (sources.taskSelectedState === undefined) return statusAttestedPair;
    const selected = readTaskStateSelection();
    return selected !== null && hasActiveTaskSelection(selected)
      ? selected
      : null;
  }

  function publishArtifactMode(): void {
    const status = recordsSelection();
    const pair = status?.pair;
    const lead = recordsLead;
    let next: MatchedArtifactRecords | null = null;
    if (
      statusOpen &&
      recordsOpen &&
      status !== null &&
      lead !== null &&
      lead.authorityEpoch === status.authorityEpoch &&
      ((pair === "state1" && lead.lane !== EPIC_STATE_V2_LANE_ID) ||
        (isIndexedArtifactPair(pair) && lead.lane === EPIC_STATE_V2_LANE_ID))
    ) {
      next = { pair, authorityEpoch: status.authorityEpoch, cycle };
    }
    if (next?.cycle === publishedMode?.cycle) return;
    publishedMode = next;
    sources.onArtifactRecordMode?.(next);
  }

  function forgetRecordsLead(): void {
    cycle += 1;
    recordsLead = null;
    publishArtifactMode();
  }

  function forgetStatusCycle(): void {
    statusCycle += 1;
    statusAnswered = false;
    statusAttestedPair = null;
    legacyStatusEpoch = null;
    statusServesPair = null;
    cycle += 1;
    publishArtifactMode();
  }

  function recordsStatusEpoch(): string | null {
    const selected = statusAttestedPair;
    return selected?.pair === "state1" || isIndexedArtifactPair(selected?.pair)
      ? selected.authorityEpoch
      : legacyStatusEpoch;
  }

  function canOpenRecords(): boolean {
    const epoch = recordsStatusEpoch();
    return !refusedAttempt || (epoch !== null && epoch !== refusedEpoch);
  }

  function transitionArtifactMembershipRead(
    state: "pending" | "applied" | "interrupted",
  ): boolean {
    const wasReading = readingArtifactMembership;
    readingArtifactMembership = state === "pending";
    if (!wasReading || state === "pending") return false;
    if (state === "interrupted") needsFreshRecordsLead = true;
    sources.onArtifactMembershipReadSettled?.(state === "applied");
    return true;
  }

  function closeRecordsTransport(): void {
    stateAdapter.closeTransport();
    transitionArtifactMembershipRead("interrupted");
  }

  function refuseRecordsPair(): void {
    refusedAttempt = true;
    refusedEpoch = attemptEpoch;
    activeTaskSelection = null;
    closeRecordsTransport();
    if (canOpenRecords()) scheduleRecordsReopen();
    else if (attemptStatusCycle === statusCycle)
      sources.onArtifactMembershipLaneEnded?.(
        EPIC_ARTIFACT_PAIR_NOT_SELECTED_CODE,
      );
  }

  function beginRecordsAttempt(): void {
    recordsAttempt += 1;
    attemptEpoch = recordsStatusEpoch();
    attemptStatusCycle = statusCycle;
    refusedAttempt = false;
    missedLead = false;
    recordsOpen = false;
    forgetRecordsLead();
  }

  function refreshRecordsTransport(purpose: "records" | "membership"): boolean {
    if (!stateAttached || isDisposed() || !canOpenRecords()) return false;
    const selected = readTaskStateSelection();
    if (
      sources.taskSelectedState !== undefined &&
      (selected === null || !sources.taskSelectedState.hasDeclarationProof())
    )
      return false;
    closeRecordsTransport();
    activeTaskSelection = selected;
    beginRecordsAttempt();
    if (purpose === "membership") transitionArtifactMembershipRead("pending");
    stateAdapter.openTransport();
    return true;
  }

  function refreshArtifactMembership(): boolean {
    if (readingArtifactMembership) return true;
    if (!recordsOpen || !statusOpen || stateMajor !== 1) return false;
    return refreshRecordsTransport("membership");
  }

  function noteRecordsConnection(
    connection: "connecting" | "open" | "reconnecting" | "closed",
  ): void {
    recordsOpen = connection === "open";
    if (connection === "reconnecting" || connection === "closed")
      transitionArtifactMembershipRead("interrupted");
  }

  function refuseMissingIndex(): boolean {
    if (
      !statusOpen ||
      statusHeld ||
      readAttestedTaskState()?.pair !== "state2Index1" ||
      sources.taskSelectedState?.indexSupport() !== "unsupported"
    )
      return false;
    onRequiredLaneUnsupported("other", {
      code: "INCOMPATIBLE",
      reason: "The server cannot open the files for this task.",
      retryable: false,
      incompatibleMethods: null,
      upgradeGuidance: null,
    });
    return true;
  }

  function closeSelectedRecords(): void {
    activeTaskSelection = null;
    recordsOpen = false;
    closeRecordsTransport();
    forgetRecordsLead();
  }

  /**
   * A whole list keeps its stream while the status stream alone reconnects.
   * Its rows are complete, so the status answering for the same records puts
   * them back in force without another subscription; until then no frame is
   * applied and no mode published. An indexed task's records are matched to an
   * index session as well, so they always reopen.
   */
  function keepsRecordsForStatusAnswer(): boolean {
    return (
      !statusAnswered &&
      !statusClosed &&
      activeTaskSelection?.pair === "state1" &&
      recordsLead?.authorityEpoch === activeTaskSelection.authorityEpoch
    );
  }

  /** For kept records that may miss a row: a new subscription owes it. */
  function releaseKeptRecords(discardedRows: boolean): void {
    if (statusAnswered || activeTaskSelection === null) return;
    // Keep the displayed replica. Once we know it missed a frame, a resume
    // at its old cursor cannot make that replica current for queued writes.
    if (discardedRows && activeTaskSelection.pair === "state1")
      needsFreshRecordsLead = true;
    closeSelectedRecords();
  }

  function syncTaskStateSelection(): void {
    if (
      sources.taskSelectedState === undefined ||
      !stateAttached ||
      isDisposed()
    )
      return;
    if (refuseMissingIndex()) return;
    const selected = statusHeld
      ? readAttestedTaskState()
      : readTaskStateSelection();
    if (selected !== null && hasActiveTaskSelection(selected)) return;
    if (selected === null && keepsRecordsForStatusAnswer()) return;
    if (activeTaskSelection !== null) closeSelectedRecords();
    if (
      !statusHeld &&
      selected !== null &&
      sources.taskSelectedState.hasDeclarationProof() &&
      canOpenRecords()
    )
      scheduleRecordsReopen();
  }

  /**
   * Asks the status lane again when a reset dropped its answer and no new one
   * came with it. A refused document can report a changed authority on its
   * own, and an open status stream does not repeat what it already said.
   */
  function askStatusAgainAfterReset(): void {
    const attempt = recordsAttempt;
    environment.scheduler.scheduleMicrotask(() => {
      if (isDisposed() || !statusAttached || recordsAttempt !== attempt) return;
      if (sources.hasFreshStatusSnapshot?.() === false) {
        statusOpen = false;
        forgetStatusCycle();
        statusAdapter.closeTransport();
        statusAdapter.openTransport();
      }
      refreshRecordsTransport("records");
    });
  }

  function scheduleRecordsReopen(): void {
    const attempt = recordsAttempt;
    if (queuedReopen === attempt) return;
    queuedReopen = attempt;
    environment.scheduler.scheduleMicrotask(() => {
      if (queuedReopen !== attempt) return;
      queuedReopen = null;
      if (recordsAttempt === attempt) refreshRecordsTransport("records");
    });
  }

  function noteStatusPair(event: EpicStatusArtifactPairEvent): void {
    statusServesPair = true;
    if (event.kind === "snapshot") statusAnswered = true;
    if (
      event.kind === "selected" &&
      (statusAttestedPair?.authorityEpoch !== event.authorityEpoch ||
        statusAttestedPair.pair !== null)
    )
      return;
    const previous = pickedPair;
    if (event.pair === null || event.pair === "none") {
      statusAttestedPair = event;
      syncTaskStateSelection();
      publishArtifactMode();
      return;
    }
    if (
      previous?.authorityEpoch === event.authorityEpoch &&
      previous.pair !== event.pair
    ) {
      statusAttestedPair = null;
      syncTaskStateSelection();
      publishArtifactMode();
      return;
    }
    statusAttestedPair = event;
    pickedPair = { pair: event.pair, authorityEpoch: event.authorityEpoch };
    if (sources.taskSelectedState === undefined)
      reopenForSelection(
        event.authorityEpoch,
        previous?.authorityEpoch ?? null,
      );
    else syncTaskStateSelection();
    publishArtifactMode();
  }

  function reopenForSelection(
    epoch: string,
    previousEpoch: string | null,
  ): void {
    const replacesEpoch = previousEpoch !== null && previousEpoch !== epoch;
    if (
      stateAttached &&
      (missedLead ||
        (attemptEpoch !== epoch && (refusedAttempt || replacesEpoch)))
    )
      scheduleRecordsReopen();
  }

  function matchesStatePair(cursor: LaneCursor): boolean {
    // In-flight frames, including a lead, can arrive while status is held.
    // The adapter generation and attestation still fence this subscription.
    const continuing = statusHeld ? readAttestedTaskState() : null;
    const selected =
      continuing !== null && hasActiveTaskSelection(continuing)
        ? continuing
        : recordsSelection();
    return (
      selected !== null &&
      selected.authorityEpoch === cursor.authorityEpoch &&
      (cursor.lane === EPIC_STATE_V2_LANE_ID
        ? isIndexedArtifactPair(selected.pair)
        : selected.pair === "state1")
    );
  }

  function noteRecordsLead(cursor: LaneCursor): void {
    recordsLead = cursor;
    publishArtifactMode();
  }

  let replayFrom: LaneCursor | null = null;

  function acceptStateFrame(
    cursor: LaneCursor,
    kind: "snapshot" | "resumed" | "delta" | "trustChanged",
  ): boolean {
    if (readingArtifactMembership && kind !== "snapshot") return false;
    if (cursor.lane === EPIC_STATE_V2_LANE_ID) stateMajor = 2;
    const requiresPair = requiresMatchedArtifactMode();
    if (!requiresPair && sources.needsLegacyRecordsProof?.() !== true)
      return true;
    const matchesStatus = requiresPair
      ? matchesStatePair(cursor)
      : legacyStatusEpoch === cursor.authorityEpoch;
    if (!matchesStatus) {
      if (sources.taskSelectedState !== undefined) {
        releaseKeptRecords(kind === "delta" || kind === "snapshot");
        return false;
      }
      missedLead = true;
      forgetRecordsLead();
      return false;
    }
    return acceptMatchedFrame(cursor, kind);
  }

  function acceptMatchedFrame(
    cursor: LaneCursor,
    kind: "snapshot" | "resumed" | "delta" | "trustChanged",
  ): boolean {
    if (kind === "snapshot") {
      replayFrom = null;
      return true;
    }
    const held = stateReplica.appliedCursor();
    const sameDomain =
      held !== null && compareLaneCursors(held, cursor) !== "incomparable"
        ? held
        : null;
    if (kind === "resumed") return acceptRecordsResume(cursor, sameDomain);
    if (recordsLead === null || sameDomain === null) return false;
    return kind !== "delta" || acceptRecordSequence(cursor, sameDomain);
  }

  function acceptRecordsResume(
    cursor: LaneCursor,
    held: LaneCursor | null,
  ): boolean {
    if (needsFreshRecordsLead) return false;
    if (held !== null && cursor.position <= held.position) return true;
    if (stateReplica.appliedCursor() !== null) {
      forgetRecordsLead();
      stateReplica.reset({
        origin: "client",
        intent: "fresh-snapshot-requested",
      });
      scheduleRecordsReopen();
    }
    return false;
  }

  function acceptRecordSequence(cursor: LaneCursor, held: LaneCursor): boolean {
    if (
      cursor.lane !== EPIC_STATE_V2_LANE_ID ||
      cursor.position <= held.position + 1
    )
      return true;
    forgetRecordsLead();
    if (replayFrom !== held) {
      replayFrom = held;
      scheduleRecordsReopen();
    }
    return false;
  }

  const stateReplica: EpicLaneStateReplica = createEpicLaneStateReplica({
    getCurrentUserId,
    isDisposed,
    onRetainedRowsChanged: sources.onRetainedRowsChanged,
    // Republish only when the replica says something moved. The replica has
    // already run the change gate, so a frame that changed nothing costs no
    // projection - which is what keeps a quiet epic's deltas free.
    onChanged: () => {
      onStateSlices(stateReplica.slices());
    },
  });

  const stateAdapter: EpicStateLaneAdapter = createEpicStateLaneAdapter({
    epicId,
    streamClientFactory: stateStreamClientFactory,
    // Obligation 1: the REPLICA's watermark, never a counter.
    readAppliedCursor: () =>
      needsFreshRecordsLead || readingArtifactMembership
        ? null
        : stateReplica.appliedCursor(),
    readTaskSelection:
      sources.taskSelectedState === undefined
        ? undefined
        : () => activeTaskSelection,
    acceptsFrame: acceptStateFrame,
    onArtifactIndexNotice: (frame) => {
      if (
        publishedMode?.pair === "state2Read1" &&
        publishedMode.authorityEpoch === frame.authorityEpoch
      )
        sources.onArtifactIndexNotice?.(frame);
    },
    onResumeApplied: (cursor) => {
      // A resume proves the matched subscription. Only a complete snapshot can
      // supply the full records answer used when adopting pool writes.
      if (requiresMatchedArtifactMode()) {
        noteRecordsLead(cursor);
      } else if (sources.needsLegacyRecordsProof?.() === true) {
        noteRecordsLead(cursor);
        sources.onLegacyRecordsResumed?.(cursor.authorityEpoch);
      }
    },
    onRedeclare: () => {
      transitionArtifactMembershipRead("interrupted");
      beginRecordsAttempt();
    },
    onNegotiatedMajor: (major) => {
      stateMajor = major;
    },
    isDisposed,
  });

  const statusAdapter: EpicStatusLaneAdapter = createEpicStatusLaneAdapter({
    epicId,
    environment,
    streamClientFactory: statusStreamClientFactory,
    onPairSupport: (servesPair) => {
      statusServesPair = servesPair;
      if (
        !servesPair &&
        stateMajor === 1 &&
        missedLead &&
        sources.needsLegacyRecordsProof?.() !== true
      )
        scheduleRecordsReopen();
    },
    onArtifactPair: noteStatusPair,
    onLegacySnapshot: (authorityEpoch) => {
      statusAnswered = true;
      legacyStatusEpoch = authorityEpoch;
      if (sources.taskSelectedState !== undefined) {
        syncTaskStateSelection();
        publishArtifactMode();
        return;
      }
      if (
        (missedLead && sources.needsLegacyRecordsProof?.() === true) ||
        (refusedAttempt && canOpenRecords())
      )
        scheduleRecordsReopen();
    },
    isDisposed,
  });

  function attachState(): void {
    stateAdapter.attach({
      environment,
      emit: (event: EpicStateLaneEvent) => {
        const outcome = stateReplica.apply(event);
        // READ, not discarded. The replica documents this as a division of
        // labour - "it does not decide replacement ... the RUNTIME drives the
        // rebuild, so two lanes reporting one epoch change coalesce into a
        // single replacement instead of racing two" - and that only holds if
        // the runtime is actually told.
        //
        // The stimulus is narrower than the adapter's own two. The adapter
        // requests a replacement off a SNAPSHOT's basis, which is the
        // subscription reporting the change; this is a TRANSACTION arriving on
        // a still-open subscription stamped with an epoch the replica is not
        // serving. `applyRecordTransaction` returns without touching its rows
        // or its cursor, so every later delta at the new epoch is dropped the
        // same way - the projection stays on the old world for as long as no
        // snapshot happens to arrive to say so.
        //
        // Keyed by the epoch the frame carries, so the token is the same string
        // the status lane builds for the same transition and the runtime sees
        // one occurrence reported twice rather than two rebuilds.
        //
        // Narrowed on the EVENT as well as the outcome, and not only to reach
        // `cursor`: `requires-replacement` is returned from exactly one place,
        // `applyRecordTransaction`, so the transaction arm is where the epoch
        // that identifies the transition lives. A future second source would
        // carry its own, and would have to say so here rather than inherit
        // this one.
        if (
          event.kind === "record-transaction" &&
          outcome.kind === "requires-replacement"
        ) {
          onReplacementRequested(
            outcome.reason,
            authorityEpochTransition(event.cursor.authorityEpoch),
          );
        }
        // AFTER the replica applied it, so the loaded flag never leads the rows
        // it claims are loaded. A reseed lands here too and re-publishes, which
        // is harmless and honest: the answer really was replaced.
        if (event.kind === "record-snapshot" && outcome.kind === "applied") {
          needsFreshRecordsLead = false;
          transitionArtifactMembershipRead(
            event.watermark.lane === EPIC_STATE_V2_LANE_ID
              ? "interrupted"
              : "applied",
          );
          onStateLeadSnapshot(
            event.watermark.authorityEpoch,
            false,
            event.watermark.lane !== EPIC_STATE_V2_LANE_ID,
          );
          noteRecordsLead(event.watermark);
        }
      },
      // Only a guarded acknowledgement of the replica's own cursor
      // re-establishes retained rows on a new records connection.
      reportResume: (outcome) => {
        if (outcome.kind !== "resumed") return;
        const cursor = stateReplica.appliedCursor();
        if (
          cursor?.authorityEpoch === outcome.from.authorityEpoch &&
          cursor.position === outcome.from.position
        )
          onStateLeadSnapshot(
            cursor.authorityEpoch,
            true,
            cursor.lane !== EPIC_STATE_V2_LANE_ID,
          );
      },
      // Both lanes report transport status and the control replica owns the
      // policy that follows a close (a migration modal, a snapshot error, an
      // auth cascade) - so it is routed as a control event rather than acted on
      // here, exactly as the `@1` arm routes it.
      reportStatus: (status) => {
        noteRecordsConnection(status.connection);
        if (status.continuity === null) {
          forgetRecordsLead();
          releaseKeptRecords(false);
        }
        publishArtifactMode();
        const fatalCode =
          status.closeReason?.kind === "fatalError"
            ? status.closeReason.details.code
            : null;
        if (fatalCode === STREAM_DECLARATION_REQUIRES_SELECTION) {
          activeTaskSelection = null;
          closeRecordsTransport();
          syncTaskStateSelection();
          return;
        }
        if (fatalCode === EPIC_ARTIFACT_PAIR_NOT_SELECTED_CODE) {
          refuseRecordsPair();
          return;
        }
        const reason = status.closeReason;
        if (
          sources.taskSelectedState !== undefined &&
          reason?.kind === "fatalError" &&
          reason.details.code === STATE_STREAM_VERSION_UNAVAILABLE
        ) {
          const refusedCurrentSelection =
            activeTaskSelection !== null && attemptStatusCycle === statusCycle;
          activeTaskSelection = null;
          closeRecordsTransport();
          if (refusedCurrentSelection) {
            onRequiredLaneUnsupported("other", reason.details);
          } else {
            syncTaskStateSelection();
          }
          return;
        }
        // The records lane is REQUIRED. A host that served status and refuses
        // this one renders no records at all, and on a forever-unknown remote
        // connection nothing else would ever say so - the manifest never
        // resolves, and the status lane is already happily connected.
        if (
          reason?.kind === "fatalError" &&
          isMethodIncompatibleClose(reason)
        ) {
          onRequiredLaneUnsupported("other", reason.details);
          return;
        }
        onControlEvent({
          kind: "transport-status",
          status: status.connection,
          continuity: status.continuity,
          reason: status.closeReason,
          // The status lane carries the durability legs on every status
          // frame (`epic.status.subscribe`'s durability section), so this
          // arm can report durability and its pre-status silence is a
          // pending answer, not legacy reassurance. Stated on the records
          // lane's transition too because the replica reads the flag off
          // whichever transition opens the cycle.
          durabilityStatusNegotiated: true,
          // The records lane rides ALONGSIDE the control snapshot; it never
          // carries one. So its transitions must not open or close the control
          // cycle - the same "one reconnect is one fact, and it is the control
          // lane's" rule the status lane's `reportStatus` applies to the
          // workspace-context and body-lane reads just below.
          //
          // The event is still routed, because the close POLICY is genuinely
          // shared: a fatal close on the required records lane owes the same
          // migration modal / snapshot error / auth cascade as one on the
          // status lane. Only the cycle bookkeeping is the control lane's.
          ownsControlCycle: false,
          // This IS the records lane.
          carriesRecords: true,
        });
      },
      requestReplacement: onReplacementRequested,
    });
  }

  const bodies: EpicArtifactBodyLanes = createEpicArtifactBodyLanes({
    epicId,
    environment,
    streamClientFactory: artifactStreamClientFactory,
    // Obligation 3: bodies attach under the STATUS adapter's epoch, which it
    // keeps across `detach()` - the epoch is a fact about the host's replica,
    // not about a socket.
    readAuthorityEpoch: () => statusAdapter.observedAuthorityEpoch(),
    readDocSeed,
    readBodyPosition,
    isDisposed,
    onRoomEvent,
    onReplacementRequested,
    // Bodies are required too: rendering them is the one thing `@1` does that
    // an arm without `artifact.subscribe` cannot. Routed through the arm's
    // once-per-arm reporter, so a canvas with twelve open tiles asks for ONE
    // replacement rather than twelve.
    onLaneUnsupported: (reason) => onRequiredLaneUnsupported("other", reason),
  });

  let probeSucceeded = false;

  function attachStatus(): void {
    statusAdapter.attach({
      environment,
      emit: (event: ControlEvent) => {
        if (!probeSucceeded) {
          probeSucceeded = true;
          onProbeSucceeded();
        }
        // The LANE's event, before translation. The refetch obligation is
        // written against this vocabulary - the policy decides which frames
        // move the workspace context - and `legacyControlEventOf` narrows some
        // of them away (the lane's `dirty: null` emits nothing at all, and the
        // permission role is re-parsed), so folding the translated event would
        // hand the policy a different set of facts than its contract names.
        workspaceContext.noteControlEvent(event);
        if (event.kind === "permission-changed") {
          // Access may have been taken away and given back in the gap.
          if (event.securityEpoch !== statusSecurityEpoch)
            releaseKeptRecords(false);
          statusSecurityEpoch = event.securityEpoch;
        }
        if (
          (event.kind === "permission-changed" && event.role === null) ||
          event.kind === "epic-deleted"
        ) {
          statusAttestedPair = null;
          forgetRecordsLead();
        }
        onControlEvent(legacyControlEventOf(event));
        if (
          event.kind === "permission-changed" ||
          event.kind === "epic-deleted"
        )
          syncTaskStateSelection();
        // The status snapshot is the frame that first names an epoch, and a
        // later one arrives whenever the authority reissues it. Reconciling
        // here rather than detecting the change means a body that mounted
        // before any epoch existed opens by itself, and one built under a
        // superseded epoch is rebuilt - both without the UI asking twice.
        bodies.syncToAuthorityEpoch();
      },
      // The control lane has no cursor at `@1.0`, so it has no resume outcome
      // to report - its whole state is one snapshot frame.
      reportResume: () => {},
      reportStatus: (status) => {
        statusOpen = status.connection === "open";
        statusHeld = status.continuity === "held";
        statusClosed = status.connection === "closed";
        if (status.connection === "reconnecting" || statusClosed)
          transitionArtifactMembershipRead("interrupted");
        if (status.continuity === null) {
          forgetStatusCycle();
          syncTaskStateSelection();
        }
        publishArtifactMode();
        if (status.continuity === "continued") syncTaskStateSelection();
        const reason = status.closeReason;
        if (
          reason?.kind === "fatalError" &&
          isMethodIncompatibleClose(reason)
        ) {
          onRequiredLaneUnsupported("status", reason.details);
          return;
        }
        // The CONTROL lane's transitions and not the records lane's, because
        // the policy's reconnect trigger is one fact and two lanes reporting
        // the same reconnect would be two. This is the lane the contract names
        // - "the control lane is what tells a client its workspace context may
        // have moved" - and it is also the lane that is always attached, since
        // the probe opens it alone.
        if (status.continuity === null) {
          workspaceContext.noteTransportStatus(status.connection);
        }
        // The body lanes read the same fact for a different reason: a
        // reconnect ends the transport session a `terminal` body refusal was
        // scoped to, so it is the edge on which a refused body may be dialled
        // again. Off THIS lane for the reason named just above - one reconnect
        // is one fact - and off this lane in particular because a terminally
        // refused body has no lane of its own left to report anything.
        if (status.continuity === null) {
          bodies.noteTransportStatus(status.connection);
        }
        onControlEvent({
          kind: "transport-status",
          status: status.connection,
          continuity: status.continuity,
          reason: status.closeReason,
          // Same answer as the records lane's, for the same reason: the
          // legs ride on this very lane's `snapshot` and `cloudSyncStatus`.
          durabilityStatusNegotiated: true,
          // This lane serves `control-snapshot`, so its open/close IS the
          // control cycle's boundary - the third consumer of the same
          // one-reconnect-is-one-fact rule the two calls above apply.
          ownsControlCycle: true,
          // The status lane carries no record rows; the records lane beside it
          // does, and reports its own transitions above.
          carriesRecords: false,
        });
      },
      requestReplacement: onReplacementRequested,
    });
  }

  // Which lanes hold an open subscription. Tracked here rather than inferred
  // from the adapters because the probe leaves this arm HALF attached, and
  // every lifecycle call below has to act on the half that exists: the
  // adapters' own `openTransport` opens unconditionally, so an ungated
  // reopen would dial a records lane that was never attached.
  let statusAttached = false;
  let stateAttached = false;

  function ensureStatusAttached(): void {
    if (statusAttached) return;
    attachStatus();
    statusAttached = true;
  }

  return {
    probe(): void {
      ensureStatusAttached();
    },

    attach(): void {
      // STATUS FIRST, and not for tidiness: on a connection whose manifest has
      // not resolved this open is the capability PROBE. It succeeds on a lane
      // host - and is the real first lane, since the epoch body lanes attach
      // under comes from its `observedAuthorityEpoch()` - while on an old host
      // the subscribe resolves method-unsupported, which is the typed answer
      // that settles the arm. Opening the records lane first would make the
      // probe's cost two rejected subscribes instead of one.
      //
      // `ensureStatusAttached` rather than `attachStatus`, because the probe
      // usually got here first and its stream IS this lane.
      ensureStatusAttached();
      // The tab-open read, on ATTACH and never on `probe`. A probe that
      // resolves method-unsupported installs the LEGACY arm, whose `earlyMeta`
      // frame is this same payload - so reading here would put two writers on
      // `snapshotMeta` for the one session that has a working alternative.
      // `start` is idempotent, so the reattach after a `manifest-changed`
      // replacement costs nothing; the epoch trigger is what refreshes there.
      workspaceContext.start();
      if (stateAttached) return;
      stateAttached = true;
      activeTaskSelection =
        sources.taskSelectedState?.hasDeclarationProof() === true
          ? readTaskStateSelection()
          : null;
      if (
        sources.taskSelectedState === undefined ||
        activeTaskSelection !== null
      )
        beginRecordsAttempt();
      attachState();
      syncTaskStateSelection();
    },

    detach(reason: AdapterDetachReason): void {
      transitionArtifactMembershipRead("interrupted");
      statusOpen = false;
      statusHeld = false;
      recordsOpen = false;
      statusAttestedPair = null;
      activeTaskSelection = null;
      pickedPair = null;
      refusedEpoch = null;
      stateMajor = null;
      statusServesPair = null;
      recordsAttempt += 1;
      forgetRecordsLead();
      // Guarded per lane so this also retires a bare probe - the runtime calls
      // it on the legacy install to close the status stream the probe opened,
      // and on teardown with no arm installed at all.
      if (statusAttached) {
        statusAdapter.detach(reason);
        statusAttached = false;
      }
      if (stateAttached) {
        stateAdapter.detach(reason);
        stateAttached = false;
      }
      probeSucceeded = false;
      // Sockets down, DEMAND kept: a transport-only detach and a replacement
      // are both followed by a reopen that must restore the same bodies.
      bodies.detachAll(reason);
    },

    closeTransport(): void {
      statusOpen = false;
      statusHeld = false;
      recordsOpen = false;
      forgetStatusCycle();
      activeTaskSelection = null;
      recordsAttempt += 1;
      forgetRecordsLead();
      if (statusAttached) statusAdapter.closeTransport();
      if (stateAttached) closeRecordsTransport();
      bodies.closeTransport();
    },

    openTransport(): void {
      if (statusAttached) statusAdapter.openTransport();
      if (sources.taskSelectedState !== undefined) syncTaskStateSelection();
      else if (stateAttached && canOpenRecords()) {
        beginRecordsAttempt();
        stateAdapter.openTransport();
      }
      bodies.openTransport();
    },

    reopenRecordsTransport: () => refreshRecordsTransport("records"),
    refreshArtifactMembership,
    interruptArtifactMembershipRead: () =>
      transitionArtifactMembershipRead("interrupted"),
    syncTaskStateSelection,

    requiresMatchedArtifactMode,

    bodies,

    observedAuthorityEpoch: () => statusAdapter.observedAuthorityEpoch(),
    appliedCursor: () => stateReplica.appliedCursor(),
    stateSlices: () => stateReplica.slices(),
    artifactRevision: (artifactId) => stateReplica.artifactRevision(artifactId),

    reset(cause: ReplicaResetCause): void {
      if (cause.origin === "authority" && cause.reason !== "resume-too-old")
        transitionArtifactMembershipRead("interrupted");
      forgetRecordsLead();
      if (
        cause.origin === "authority" &&
        (cause.reason === "authority-epoch-changed" ||
          cause.reason === "migration-completed")
      ) {
        statusAttestedPair = null;
        legacyStatusEpoch = null;
      }
      stateReplica.reset(cause);
      if (
        cause.origin === "authority" &&
        (cause.reason === "security-epoch-changed" ||
          cause.reason === "authority-epoch-changed") &&
        (requiresMatchedArtifactMode() ||
          sources.needsLegacyRecordsProof?.() === true)
      )
        askStatusAgainAfterReset();
    },

    /**
     * Reopen the body lanes a whole-plane reset left owing nothing.
     *
     * SEPARATE from {@link reset}, and called separately, because of where the
     * bodies are actually destroyed. `resetAllPlanes` runs `laneArm.reset()`
     * and only THEN `rooms.reset()`, so a rebuild issued from inside `reset`
     * would reopen lanes and have the tier emptied underneath them a moment
     * later. The runtime calls this after the destruction instead.
     */
    rebuildBodiesAfterReset(cause: ReplicaResetCause): void {
      // ONE cause, and it is the only authority-side reason that discards
      // bodies without moving the authority epoch.
      //
      // Every other reason moves it, or has closed every lane and waits for
      // the status lane's answer. The control handler's `syncToAuthorityEpoch`
      // then opens each lane under the epoch that answer names and the seeds
      // arrive on their own. A SECURITY-epoch replacement
      // does not: the sync finds every lane already bound to the epoch it is
      // syncing to, skips them all, and the still-open subscriptions owe
      // nothing - from the host's side no transition occurred. Mounted editors
      // are then left without documents for the rest of the session, and later
      // updates apply against an empty tier.
      //
      // Same shape as the `resume-too-old` bug that produced
      // `resetStateRecordsOnly`, opposite remedy. There the bodies were still
      // VALID and the reset was too wide, so the fix was to stop discarding
      // them. Here discarding is right - authorization moved, so what this
      // client holds must be re-served under the new grant - and what is
      // missing is the reopen.
      //
      // A CLIENT-origin reset is not a member: `requestFreshSnapshot` closes
      // and reopens the sockets itself, so its lanes are rebuilt by the
      // reconnect rather than by anything here.
      if (cause.origin !== "authority") return;
      if (cause.reason !== "security-epoch-changed") return;
      bodies.rebuildDemandedBodies();
    },
  };
}
