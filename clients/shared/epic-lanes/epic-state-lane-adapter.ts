/**
 * Decode records into events without keeping rows or touching projections. The
 * replica applies changes and the runtime orders planes, so captured frames can
 * replay without a host.
 *
 * ## The resume cursor is READ, never remembered
 *
 * Use {@link EpicStateLaneAdapterSources.readAppliedCursor} for resume.
 * Persist a position only after applying the whole envelope.
 * Counting received frames would skip ignored
 * revisions, absorbed tombstones or interrupted work on resume.
 *
 * ## Lane strip and stamp
 *
 * Each wire method defines its own cursor domain. Strip the lane on resume and
 * stamp it on incoming positions so the runtime can store several lanes
 * together without comparing unrelated positions.
 *
 * ## What this adapter does NOT decide
 *
 * Forward the delta epoch unchanged. The replica checks it and the runtime
 * handles replacement. A duplicate check here could trigger a rebuild just
 * before the host sends its corrective snapshot. The adapter handles
 * subscription signals such as snapshot basis and transport status.
 */
import type { EpicArtifactIndexNotice } from "@traycer/protocol/host/epic/index-read";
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

/** A narrow stream interface keeps test doubles small. */
export interface EpicStateLaneStreamClient {
  close(): void;
}

/**
 * Tests inject a client that drives callbacks in a chosen order offline.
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

/** Opens the records stream before the task's status has named its pair. */
export type EpicStateAheadStreamClientFactory = (
  epicId: string,
  callbacks: EpicStateStreamCallbacks,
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
  readonly onArtifactIndexNotice?: (frame: EpicArtifactIndexNotice) => void;
  readonly onNegotiatedMajor?: (major: number | null) => void;
  readonly onRedeclare?: () => void;
  readonly isDisposed: () => boolean;
}

export interface EpicStateLaneAdapter extends LaneAdapter<EpicStateLaneEvent> {
  /**
   * Retire the generation but retain the runtime binding. Close before
   * discarding the replica and reopen afterwards so the resume cursor reflects
   * the state the client still holds.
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
  // Track the first lead frame per attachment to distinguish initial snapshots
  // from reseeds. A null applied cursor can produce a cold snapshot even
  // mid-session.
  let leadDelivered = false;

  function closeStreamClient(): void {
    if (client === null) return;
    const active = client;
    client = null;
    active.close();
  }

  // Guard callbacks centrally so a superseded socket cannot update the live
  // replica.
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
   * Serving seed data before reconciliation is normal. Keep seed-only distinct
   * from unknown (null) so consumers claim only the trust the host reports.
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
