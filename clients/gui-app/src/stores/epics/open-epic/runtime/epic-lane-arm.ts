import { isIndexedArtifactPair } from "@traycer/protocol/host/epic/artifact-pair";
/**
 * The lane arm: the adapters wired to the replicas.
 *
 * Route decoded frames to the replicas and coordinate which facts are
 * published after a complete envelope has been applied.
 *
 * ## The four wiring obligations, and where each one is discharged
 *
 * 1. Resume from the replica's applied watermark. An arrival counter could
 *    skip unfinished work after a rejected or partially applied envelope.
 * 2. The state replica applies rows and signals when to republish.
 * 3. Bodies use the status adapter's epoch, which survives detach because
 *    it belongs to the host replica, not the socket.
 * 4. The runtime coalesces both lanes' reports of the same epoch change.
 *    Each resume-too-old request still reseeds the records.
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
import type { RecordsAheadOfStatus } from "./records-ahead-of-status";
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

import type { EpicArtifactIndexNotice } from "@traycer/protocol/host/epic/index-read";

type MatchedArtifactRecords = Omit<ArtifactRecordMode, "replicaGeneration">;

export interface EpicLaneArmSources {
  readonly onArtifactRecordMode?: (mode: MatchedArtifactRecords | null) => void;
  readonly onArtifactIndexNotice?: (frame: EpicArtifactIndexNotice) => void;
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
  /** Opened beside the status; `stateStreamClientFactory` hands it over. */
  readonly recordsAhead?:
    | Pick<RecordsAheadOfStatus, "open" | "drop">
    | undefined;
  readonly statusStreamClientFactory: EpicStatusStreamClientFactory;
  readonly getCurrentUserId: () => string | null;
  readonly isDisposed: () => boolean;
  /** Publish the records lane's populations. Called only when they moved. */
  readonly onStateSlices: (slices: EpicLaneStateSlices) => void;
  /** Stop computer dispatch from an old view, even if its rows stay drawn. */
  readonly onArtifactDeleteViewRetired: (() => void) | undefined;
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
   * Probe unresolved support with just the status subscription. Waiting
   * for a manifest can stall until a subscribe resolves. On success,
   * attach can reuse this stream and bodies can read its authority epoch.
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
  /** The whole-list view being applied, or the latest one already applied. */
  artifactDeleteViewId(): string | null;
  retireArtifactDeleteView(): void;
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
   * Start workspace context reads on attach. Refresh on reconnect and
   * migration or permission events before translating them for the store.
   * The policy lives with the runtime so detaching and reattaching the
   * lanes does not permanently stop refreshes.
   */
  const workspaceContext = createWorkspaceContextRefreshPolicy({
    epicId,
    environment,
    fetch: () => getWorkspaceContext(),
    onContext: (context) => {
      onWorkspaceContext(context);
    },
    // The policy logs failures and retries on the next trigger. Since a
    // quiet lane may have no next trigger, allow one extra retry after
    // a failed initial read and the first open, in either order, if no
    // pending refresh has already succeeded.
    onError: () => {},
    isDisposed,
  });

  /**
   * Refresh on every replacement request. Migration completion changes
   * the epoch without a dedicated control frame, so watching frames alone
   * could miss the final context. The policy coalesces triggers during a
   * read into one trailing fetch.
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
    retireArtifactDeleteView();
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
    if (connection === "closed") retireArtifactDeleteView();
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
    retireArtifactDeleteView();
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
      retireArtifactDeleteView();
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

  let artifactDeleteView: { id: string; retired: boolean } | null = null;

  function retireArtifactDeleteView(): void {
    const onRetired = sources.onArtifactDeleteViewRetired;
    if (onRetired === undefined || artifactDeleteView?.retired !== false)
      return;
    artifactDeleteView = { ...artifactDeleteView, retired: true };
    onRetired();
  }

  function attachState(): void {
    stateAdapter.attach({
      environment,
      emit: (event: EpicStateLaneEvent) => {
        if (event.kind === "record-snapshot") {
          // Applying rows can settle writes and advance the queue synchronously.
          artifactDeleteView =
            event.watermark.lane === EPIC_STATE_V2_LANE_ID
              ? null
              : { id: crypto.randomUUID(), retired: false };
        }
        const outcome = stateReplica.apply(event);
        // The adapter detects epoch changes on snapshots. On an open
        // stream the replica drops foreign-epoch transactions until a
        // replacement. Use the transaction's epoch to coalesce with the
        // status lane. Other event kinds would need their own token.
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
        ) {
          const wholeList = cursor.lane !== EPIC_STATE_V2_LANE_ID;
          // A verified resume can put rows back in force. If their press
          // view retired in the meantime, only a new press may use them.
          if (wholeList && artifactDeleteView?.retired === true)
            artifactDeleteView = { id: crypto.randomUUID(), retired: false };
          onStateLeadSnapshot(cursor.authorityEpoch, true, wholeList);
        }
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
          // Both lanes set this flag, but only a new control cycle
          // uses it to keep silence pending. The status stream can
          // carry durability fields from 1.1.
          durabilityStatusNegotiated: true,
          // Both lanes share fatal-close handling, but only the status
          // lane carries the control snapshot and bounds its cycle.
          ownsControlCycle: false,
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
        // Pass the adapter event to the policy before legacyControlEventOf
        // narrows the permission role.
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
          durabilityStatusNegotiated: true,
          ownsControlCycle: true,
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
    if (stateReplica.appliedCursor() === null) sources.recordsAhead?.open();
  }

  return {
    probe(): void {
      ensureStatusAttached();
    },

    attach(): void {
      // Open status first or reuse the probe. Probing with both lanes
      // would risk two rejected subscriptions on an unsupported host.
      ensureStatusAttached();
      // Defer the tab-open read until attach so probing alone does not
      // start it. Repeated starts do nothing. Epoch changes trigger their
      // own refresh.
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
      retireArtifactDeleteView();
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
      sources.recordsAhead?.drop();
      // A bare probe has only a status stream to retire.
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
      retireArtifactDeleteView();
      statusOpen = false;
      statusHeld = false;
      recordsOpen = false;
      forgetStatusCycle();
      activeTaskSelection = null;
      recordsAttempt += 1;
      forgetRecordsLead();
      sources.recordsAhead?.drop();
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
    artifactDeleteViewId: () =>
      artifactDeleteView?.retired === false ? artifactDeleteView.id : null,
    retireArtifactDeleteView,
    stateSlices: () => stateReplica.slices(),
    artifactRevision: (artifactId) => stateReplica.artifactRevision(artifactId),

    reset(cause: ReplicaResetCause): void {
      retireArtifactDeleteView();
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

    rebuildBodiesAfterReset(cause: ReplicaResetCause): void {
      // Run after rooms.reset() so it cannot erase the new seeds. A new
      // security grant requires fresh bodies, but the authority epoch is
      // unchanged. Epoch sync skips these lanes and the open subscriptions
      // owe no new seeds. Client resets reopen sockets themselves.
      if (cause.origin !== "authority") return;
      if (cause.reason !== "security-epoch-changed") return;
      bodies.rebuildDemandedBodies();
    },
  };
}
