/**
 * The `epic.state.subscribe@1.0` adapter - the records lane's decode half.
 *
 * It turns one server frame into one burst of decoded events and emits them.
 * It never touches a projection, a store, or React, and it holds no row state
 * of its own: the replica decides what may be applied and the runtime sequences
 * planes against each other. That is what makes a captured frame log replayable
 * through the real replicas with no host attached.
 *
 * ## The resume cursor is READ, never remembered
 *
 * `resumeOffer()` reads {@link EpicStateLaneAdapterSources.readAppliedCursor}
 * and returns what that says. The adapter deliberately does not keep its own
 * "last frame I delivered" counter, because the cursor a client may offer is
 * the furthest point it has APPLIED - never the furthest it has RECEIVED. An
 * adapter-held counter would advance on a delta the replica then ignored (a
 * stale revision, an absorbed tombstone, a torn apply), and the next resume
 * would ask the host to continue from work this client did not finish. The
 * contract states the same rule on the delta frame: persist the position "once
 * the envelope is fully applied - never before".
 *
 * ## Lane strip and stamp
 *
 * The wire carries no `lane` field - the lane IS the method, each its own
 * cursor domain, and there is nothing on the wire to tempt a consumer into
 * comparing two lanes' positions. The client-side `LaneCursor` does carry one,
 * because the runtime holds several lanes' cursors in one structure. So this
 * adapter STRIPS `lane` when it builds the wire `resume` and STAMPS it back
 * when it builds a cursor out of an ingested frame. Both halves are here and
 * nowhere else.
 *
 * ## What this adapter does NOT decide
 *
 * A `delta` is emitted with the epoch the frame carried, verbatim, even when
 * that epoch is not the one the previous frame carried. The replica's own
 * epoch check answers `"requires-replacement"` for it, and the runtime drives
 * the rebuild. Enforcing the epoch here as well would put the same invariant in
 * two places, where it would be enforced twice and eventually only once - and
 * it would let the adapter fabricate a replacement request for a frame the host
 * is about to correct with the snapshot it always sends on an epoch change.
 *
 * The two cases the adapter DOES act on are the ones only it can see, because
 * they are statements about the SUBSCRIPTION rather than about the data: the
 * snapshot `basis`, and the transport's status.
 */
import type { EpicArtifactsChanged } from "@traycer/protocol/host/epic/index-read";
import type {
  AdapterDescriptor,
  AdapterDetachReason,
  AdapterHost,
  LaneAdapter,
  LaneCursor,
  RecordChange,
  RecordRow,
  ResumeOffer,
  SeedTrust,
} from "@traycer-clients/shared/replica-runtime";
import {
  authorityEpochTransition,
  createGenerationGuard,
  resumeTooOldTransition,
} from "@traycer-clients/shared/replica-runtime";
import type {
  EpicStateDeltaFrame,
  EpicStateResumedFrame,
  EpicStateResume,
  EpicStateSnapshotFrame,
  EpicStateStreamCallbacks,
  EpicStateTaskSelection,
  EpicStateTrustChangedFrame,
} from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import {
  epicArtifactRecordSchema,
  type EpicArtifactRecord,
  type EpicStateSubscribeServerFrameV21,
} from "@traycer/protocol/host/epic/state-subscribe";
import {
  ARTIFACT_TOMBSTONE_REMOVE_REASON,
  COMMENT_THREAD_REMOVE_REASON,
  EPIC_META_ROW_ID,
  artifactRowId,
  artifactTombstoneRowId,
  commentThreadRowId,
  type EpicStateRow,
} from "./epic-state-rows";
import {
  EPIC_STATE_LANE_ID,
  EPIC_STATE_V2_LANE_ID,
  type EpicStateLaneEvent,
} from "./lane-events";

type StateSnapshot =
  | EpicStateSnapshotFrame
  | Extract<EpicStateSubscribeServerFrameV21, { kind: "snapshot" }>;
type StateDelta =
  | EpicStateDeltaFrame
  | Extract<EpicStateSubscribeServerFrameV21, { kind: "delta" }>;
type StateFrameKind = "snapshot" | "resumed" | "delta" | "trustChanged";

/** Normalize frozen host rows through the live schema's defaults. */
function normalizeArtifactRecord(
  record: EpicStateSnapshotFrame["artifactRecords"][number],
): EpicArtifactRecord {
  return "layout" in record ? record : epicArtifactRecordSchema.parse(record);
}

/**
 * The subset of the state lane's stream client this adapter drives. Narrowed at
 * the seam so a test double has a small, explicit surface to satisfy.
 */
export interface EpicStateLaneStreamClient {
  close(): void;
}

/**
 * Factory contract for the stream-client layer. Production wires this to
 * `new EpicStateStreamClient({ wsStreamClient, epicId, resumeProvider,
 * callbacks })`; tests pass a fake that invokes the callbacks on their own
 * schedule so the adapter's behaviour can be asserted without network I/O.
 */
export type EpicStateStreamClientFactory = (
  epicId: string,
  callbacks: EpicStateStreamCallbacks,
  /**
   * The wire-shaped resume offer, re-read before every wire subscribe
   * including the re-declare that follows a physical reconnect - so it must
   * stay a live read, never a captured value.
   */
  resumeProvider: () => EpicStateResume | null,
  taskSelection: EpicStateTaskSelection | undefined,
) => EpicStateLaneStreamClient;

const EPIC_STATE_DESCRIPTOR: AdapterDescriptor = {
  laneId: EPIC_STATE_LANE_ID,
  kind: "lane",
  label: "epic.state.subscribe@1.0 (records lane)",
};

export interface EpicStateLaneAdapterSources {
  readonly epicId: string;
  readonly streamClientFactory: EpicStateStreamClientFactory;
  /**
   * The furthest point on this lane the consumer has APPLIED, or `null` when
   * it holds nothing. Pure and synchronous by contract: it is invoked
   * immediately before every wire subscribe and must not create transport or
   * application state as a side effect.
   */
  readonly readAppliedCursor: () => LaneCursor | null;
  /** Present for task-selected streams. A null selection leaves the transport closed. */
  readonly readTaskSelection?:
    | (() => EpicStateTaskSelection | null)
    | undefined;
  readonly acceptsFrame?: (cursor: LaneCursor, kind: StateFrameKind) => boolean;
  readonly onResumeApplied?: (cursor: LaneCursor) => void;
  readonly onArtifactIndexNotice?: (frame: EpicArtifactsChanged) => void;
  readonly onNegotiatedMajor?: (major: number | null) => void;
  readonly onRedeclare?: () => void;
  readonly isDisposed: () => boolean;
}

export interface EpicStateLaneAdapter extends LaneAdapter<EpicStateLaneEvent> {
  /**
   * Close the socket and retire the current generation, keeping the host
   * binding so a later {@link openTransport} resumes decoding into the same
   * runtime.
   *
   * Split from {@link openTransport} for the same reason the `@1` adapter
   * splits them: a locally requested reseed has to close BEFORE it discards
   * the replica and open AFTER, because the re-subscribe reads the resume
   * cursor and a cursor read before the discard would name state the client no
   * longer holds.
   */
  closeTransport(): void;
  openTransport(): void;
}

export function createEpicStateLaneAdapter(
  sources: EpicStateLaneAdapterSources,
): EpicStateLaneAdapter {
  const { epicId, streamClientFactory, readAppliedCursor, isDisposed } =
    sources;

  const guard = createGenerationGuard();
  let host: AdapterHost<EpicStateLaneEvent> | null = null;
  let client: EpicStateLaneStreamClient | null = null;
  /**
   * Whether this attachment has already delivered a lead frame.
   *
   * The only piece of state the adapter keeps, and it exists for one decision:
   * a snapshot is the FIRST view of the epic (`"initial"`) or a replacement of
   * one the consumer already had (`"reseed"`). The replica logs and reports
   * those differently, and neither the frame nor the cursor says which - a
   * cold-basis snapshot is reachable mid-attachment whenever the consumer's
   * applied cursor went back to `null`.
   */
  let leadDelivered = false;

  function closeStreamClient(): void {
    if (client === null) return;
    const active = client;
    client = null;
    active.close();
  }

  /**
   * One `if` in one place, instead of once per callback - the same guard the
   * `@1` adapter hoisted out of thirty hand-written copies. The bug it prevents
   * (a superseded socket's frame written into the live replica) returns the
   * moment someone adds a callback and forgets the line.
   */
  function accepts(generation: number): boolean {
    if (isDisposed()) return false;
    if (!guard.isCurrent(generation)) return false;
    return host !== null;
  }

  /** Stamp: a wire position becomes a client cursor by gaining its lane. */
  function cursorAt(
    lane: string,
    authorityEpoch: string,
    position: number,
  ): LaneCursor {
    return { authorityEpoch, lane, position };
  }

  /**
   * The wire's boolean as the seam's named state.
   *
   * `false` is not an error and not a degraded mode - the host serving from its
   * own replica ahead of a cloud reconcile is the design. What the label gates
   * is what the client may CLAIM, and the named form is what stops a consumer
   * writing `if (!trust)` for a fact with three possible answers once `null`
   * (an adapter that cannot tell) is in the picture.
   */
  function trustOf(reconciledWithCloud: boolean): SeedTrust {
    return reconciledWithCloud ? "reconciled-with-cloud" : "seed-only";
  }

  function currentOffer(): ResumeOffer {
    const cursor = readAppliedCursor();
    if (cursor === null) return null;
    if (
      cursor.lane !== EPIC_STATE_LANE_ID &&
      cursor.lane !== EPIC_STATE_V2_LANE_ID
    ) {
      // A cursor for a different lane is a wiring error, and the safe answer is
      // to offer nothing: the cost is one full snapshot, where offering it
      // would ask the host to resume this lane from a position minted in
      // another cursor domain.
      return null;
    }
    return { kind: "cursor", cursor };
  }

  /** Strip: the client cursor loses its lane on the way to the wire. */
  function wireResume(): EpicStateResume | null {
    const offer = currentOffer();
    if (offer === null || offer.kind !== "cursor") return null;
    const { authorityEpoch, lane, position } = offer.cursor;
    return lane === EPIC_STATE_V2_LANE_ID
      ? { major: 2, authorityEpoch, projectedPosition: position }
      : { authorityEpoch, position };
  }

  function snapshotRows(
    frame: StateSnapshot,
  ): readonly RecordRow<EpicStateRow>[] {
    const rows: RecordRow<EpicStateRow>[] = [];
    if ("artifactRecords" in frame) {
      for (const record of frame.artifactRecords) {
        rows.push({
          rowId: artifactRowId(record.id),
          revision: record.revision,
          row: { kind: "artifact", record: normalizeArtifactRecord(record) },
        });
      }
      for (const record of frame.deletedArtifacts) {
        rows.push({
          rowId: artifactTombstoneRowId(record.id),
          revision: record.revision,
          row: { kind: "artifact-tombstone", record },
        });
      }
    }
    for (const record of frame.commentThreads) {
      rows.push({
        rowId: commentThreadRowId(record.artifactId, record.threadId),
        revision: record.revision,
        row: { kind: "comment-thread", record },
      });
    }
    // WHOLE here, patch on a delta - see `EpicStateRow`. A snapshot restates
    // the metadata in full, so installing it wholesale is correct and merging
    // would retain a title the host has since forgotten.
    rows.push({
      rowId: EPIC_META_ROW_ID,
      revision: frame.epicMeta.revision,
      row: { kind: "epic-meta", meta: frame.epicMeta.meta },
    });
    return rows;
  }

  function deltaChanges(
    frame: StateDelta,
  ): readonly RecordChange<EpicStateRow>[] {
    const changes: RecordChange<EpicStateRow>[] = [];
    if ("artifactUpserts" in frame) {
      for (const record of frame.artifactUpserts) {
        changes.push({
          kind: "upsert",
          row: {
            rowId: artifactRowId(record.id),
            revision: record.revision,
            row: { kind: "artifact", record: normalizeArtifactRecord(record) },
          },
        });
      }
      for (const record of frame.artifactTombstones) {
        // Both halves of one tombstone, in one envelope: the live row goes away
        // terminally, and the deleted-artifact affordance keeps its payload. See
        // `epic-state-rows.ts` for why these are two key spaces.
        changes.push({
          kind: "remove",
          rowId: artifactRowId(record.id),
          revision: record.revision,
          reason: ARTIFACT_TOMBSTONE_REMOVE_REASON,
        });
        changes.push({
          kind: "upsert",
          row: {
            rowId: artifactTombstoneRowId(record.id),
            revision: record.revision,
            row: { kind: "artifact-tombstone", record },
          },
        });
      }
    }
    for (const record of frame.commentThreadUpserts) {
      changes.push({
        kind: "upsert",
        row: {
          rowId: commentThreadRowId(record.artifactId, record.threadId),
          revision: record.revision,
          row: { kind: "comment-thread", record },
        },
      });
    }
    for (const removal of frame.commentThreadRemovals) {
      changes.push({
        kind: "remove",
        rowId: commentThreadRowId(removal.artifactId, removal.threadId),
        revision: removal.revision,
        reason: COMMENT_THREAD_REMOVE_REASON,
      });
    }
    const epicMeta = frame.epicMeta;
    if (epicMeta !== null) {
      // A PATCH row, not a whole one: `meta` here carries only the fields this
      // commit changed, and a consumer that replaced with it would drop the
      // field the host deliberately did not restate.
      changes.push({
        kind: "upsert",
        row: {
          rowId: EPIC_META_ROW_ID,
          revision: epicMeta.revision,
          row: { kind: "epic-meta-patch", meta: epicMeta.meta },
        },
      });
    }
    return changes;
  }

  function buildCallbacks(generation: number): EpicStateStreamCallbacks {
    const emit = (event: EpicStateLaneEvent): void => {
      if (!accepts(generation)) return;
      host?.emit(event);
    };
    function acceptsFrame(cursor: LaneCursor, kind: StateFrameKind): boolean {
      return (
        accepts(generation) && (sources.acceptsFrame?.(cursor, kind) ?? true)
      );
    }

    function snapshot(frame: StateSnapshot, lane: string): void {
      const watermark = cursorAt(lane, frame.authorityEpoch, frame.position);
      if (!acceptsFrame(watermark, "snapshot")) return;
      host?.reportResume({
        kind: "reseeded",
        reason:
          frame.basis === "cold"
            ? "no-offer"
            : frame.basis === "resumeTooOld"
              ? "resume-too-old"
              : "epoch-changed",
        watermark,
      });
      if (frame.basis === "resumeTooOld") {
        host?.requestReplacement(
          "resume-too-old",
          resumeTooOldTransition(`${frame.authorityEpoch}/${frame.position}`),
        );
      } else if (frame.basis === "authorityEpochChanged") {
        host?.requestReplacement(
          "authority-epoch-changed",
          authorityEpochTransition(frame.authorityEpoch),
        );
      }
      emit({
        kind: "record-snapshot",
        watermark,
        rows: snapshotRows(frame),
        trust: trustOf(frame.reconciledWithCloud),
        cause: leadDelivered ? "reseed" : "initial",
      });
      leadDelivered = true;
    }

    function resumed(frame: EpicStateResumedFrame, lane: string): void {
      const from = cursorAt(lane, frame.authorityEpoch, frame.position);
      if (!acceptsFrame(from, "resumed")) return;
      host?.reportResume({ kind: "resumed", from });
      publishTrust(frame);
      if (accepts(generation)) sources.onResumeApplied?.(from);
      leadDelivered = true;
    }

    function delta(frame: StateDelta, lane: string): void {
      const cursor = cursorAt(lane, frame.authorityEpoch, frame.seq);
      if (!acceptsFrame(cursor, "delta")) return;
      emit({
        kind: "record-transaction",
        cursor,
        changes: deltaChanges(frame),
        barrier: null,
      });
    }

    function publishTrust(
      frame: EpicStateResumedFrame | EpicStateTrustChangedFrame,
    ): void {
      emit({
        kind: "record-trust",
        authorityEpoch: frame.authorityEpoch,
        trust: trustOf(frame.reconciledWithCloud),
      });
    }

    function trustChanged(
      frame: EpicStateTrustChangedFrame,
      lane: string,
    ): void {
      if (acceptsFrame(cursorAt(lane, frame.authorityEpoch, 0), "trustChanged"))
        publishTrust(frame);
    }

    return {
      onSnapshot: (frame) => snapshot(frame, EPIC_STATE_LANE_ID),
      onResumed: (frame) => resumed(frame, EPIC_STATE_LANE_ID),
      onDelta: (frame) => delta(frame, EPIC_STATE_LANE_ID),
      onTrustChanged: (frame) => trustChanged(frame, EPIC_STATE_LANE_ID),
      onV2Frame: (frame) => {
        switch (frame.kind) {
          case "snapshot":
            snapshot(frame, EPIC_STATE_V2_LANE_ID);
            return;
          case "resumed":
            resumed(frame, EPIC_STATE_V2_LANE_ID);
            return;
          case "delta":
            delta(frame, EPIC_STATE_V2_LANE_ID);
            return;
          case "trustChanged":
            trustChanged(frame, EPIC_STATE_V2_LANE_ID);
            return;
          case "artifactsChanged":
            if (accepts(generation)) sources.onArtifactIndexNotice?.(frame);
            return;
          case "pong":
            return;
        }
      },
      onConnectionStatus: (status, reason, _retryCause, continuity) => {
        if (!accepts(generation)) return;
        host?.reportStatus({
          connection: status,
          continuity,
          closeReason: status === "closed" ? reason : null,
        });
      },
      onRedeclare: () => {
        if (accepts(generation)) sources.onRedeclare?.();
      },
      onNegotiatedMajor: (major) => {
        if (accepts(generation)) sources.onNegotiatedMajor?.(major);
      },
    };
  }

  function openStreamClient(): void {
    const selection = sources.readTaskSelection?.();
    if (selection === null) return;
    const generation = guard.next();
    client = streamClientFactory(
      epicId,
      buildCallbacks(generation),
      wireResume,
      selection,
    );
  }

  return {
    descriptor: EPIC_STATE_DESCRIPTOR,

    attach(nextHost: AdapterHost<EpicStateLaneEvent>): void {
      host = nextHost;
      openStreamClient();
    },

    resumeOffer: currentOffer,

    detach(_reason: AdapterDetachReason): void {
      // Retire the generation FIRST: `close()` can synchronously deliver a
      // final status frame, and a frame stamped with a generation the guard has
      // already moved past is inert by construction rather than by luck.
      guard.next();
      host = null;
      leadDelivered = false;
      closeStreamClient();
    },

    closeTransport(): void {
      guard.next();
      closeStreamClient();
    },

    openTransport(): void {
      openStreamClient();
    },
  };
}
