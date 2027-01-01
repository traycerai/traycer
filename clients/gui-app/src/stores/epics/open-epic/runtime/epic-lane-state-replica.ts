/**
 * The read model for the task's records lane. It feeds typed artifacts,
 * tombstones and header data to the shared projection and optimistic overlay.
 *
 * ## One keyed set, one reconciliation
 *
 * A removal names only an opaque `rowId`. Keep every `EpicStateRow` in one
 * table so removals never have to parse prefixes. Split by `row.kind` when
 * building the slices.
 *
 * ## `epic-meta-patch` is merged BEFORE the table sees it
 *
 * The table's upsert REPLACES the row it holds, which is right for every other
 * population and wrong for exactly one: a delta's `epicMeta` carries only the
 * fields that commit changed, and installing it wholesale drops the field the
 * host deliberately did not restate. So a patch is folded onto the held whole
 * value here and handed down as a whole `epic-meta` row at the patch's own
 * revision. The alternative - teaching the shared table to merge - would put a
 * population-specific rule inside the one algorithm every plane shares.
 *
 * A patch with nothing held is dropped rather than installed as if it were
 * whole: a partial `EpicMeta` is not an `EpicMeta`, and the snapshot that
 * establishes the entity is the only thing that may create it.
 *
 * ## What this replica does NOT do
 *
 * Keep `epic.listCommentThreads` polls separate. Treating one artifact's
 * answer as a whole-table snapshot would retract unrelated rows and the
 * header. Consumers can still use the poll for a cold read.
 *
 * The runtime handles `requires-replacement` so two lanes reporting the same
 * epoch change can share one rebuild.
 */
import type {
  EpicArtifactRecord,
  EpicDeletedArtifactRecordV19,
  EpicMeta,
} from "@traycer/protocol/host/epic/state-subscribe";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  EpicStateLaneEvent,
  EpicStateRow,
} from "@traycer-clients/shared/epic-lanes";
import { artifactRowId } from "@traycer-clients/shared/epic-lanes";
import type {
  LaneCursor,
  RecordChange,
  RecordRow,
  ReplicaApplyOutcome,
  ReplicaResetCause,
  SeedTrust,
} from "@traycer-clients/shared/replica-runtime";
import type {
  ArtifactProjection,
  ArtifactsSlice,
  CommentThreadsSlice,
  DeletedArtifactProjection,
  DeletedArtifactsSlice,
  EpicHeader,
} from "../types";
import {
  EMPTY_ARRAY,
  EMPTY_COMMENT_THREADS_SLICE,
  EMPTY_PROJECTED_SLICES,
} from "../types";
import type { EpicRawProjectionSources } from "../projection-helpers";
import {
  artifactProjectionsEq,
  arrayShallowEq,
  deletedArtifactProjectionsEq,
} from "../projection-helpers";
import { createRecordTable, type RecordTable } from "./record-table";
import type { RetainedValueSize } from "@/stores/replica-memory/retained-value-size";

/**
 * Whether a reset means the next snapshot may come from a store that never saw
 * this session's removals.
 *
 * The store removes a row before announcing removal. Keep tombstones across
 * client recovery, history compaction and authorization changes so older
 * replies in flight cannot restore it. A different store may legitimately
 * serve that ID again. Enumerate reset reasons so new ones require review
 * before they can hide rows for the session.
 */
function replacesThePositionSpace(cause: ReplicaResetCause): boolean {
  if (cause.origin === "client") return false;
  switch (cause.reason) {
    case "resume-too-old":
    case "security-epoch-changed":
      return false;
    case "authority-epoch-changed":
    case "migration-completed":
    case "manifest-changed":
    case "host-repointed":
      return true;
  }
}

/**
 * A lane row as the table holds it: the seam's envelope, flattened.
 *
 * The revision is lifted out of `RecordRow` and onto the held row because the
 * shared table's staleness test is `(candidate, held) => boolean` over the ROW,
 * not over the envelope - so a row that kept its revision one level up could
 * not be judged at all.
 */
interface HeldLaneRow {
  readonly rowId: string;
  readonly revision: number;
  readonly row: EpicStateRow;
}

/**
 * The populations this lane produces, in the shape the shared composition
 * consumes. A subset of `EpicRawProjectionSources` - the doc arms are not this
 * head's to produce - plus the comment threads, which the `@1` head has no
 * source for at all.
 */
export interface EpicLaneStateSlices {
  readonly artifacts: ArtifactsSlice;
  readonly deletedArtifacts: DeletedArtifactsSlice;
  readonly epicHeader: EpicHeader;
  readonly commentThreads: CommentThreadsSlice;
}

/**
 * The lane head's populations before its first snapshot. Exported because the
 * records replica holds this as its starting value on the lane arm - one shared
 * reference, so a session that has not yet heard from the lane publishes the
 * same empty projection every time it recomputes.
 */
export const EMPTY_LANE_STATE_SLICES: EpicLaneStateSlices = Object.freeze({
  artifacts: EMPTY_PROJECTED_SLICES.artifacts,
  deletedArtifacts: EMPTY_PROJECTED_SLICES.deletedArtifacts,
  epicHeader: EMPTY_PROJECTED_SLICES.epic,
  commentThreads: EMPTY_COMMENT_THREADS_SLICE,
});

export interface EpicLaneStateReplicaSources {
  readonly getCurrentUserId: () => string | null;
  readonly isDisposed: () => boolean;
  /** Called once per envelope that actually changed the slices. */
  readonly onChanged: () => void;
  /** Called after an accepted row change, even when the visible slice is equal. */
  readonly onRetainedRowsChanged?: (size: RetainedValueSize) => void;
}

export interface EpicLaneStateReplica {
  apply(event: EpicStateLaneEvent): ReplicaApplyOutcome;
  /** The populations, as last recomputed. */
  slices(): EpicLaneStateSlices;
  artifactRevision(artifactId: string): number | null;
  /**
   * The furthest point on this lane this replica has fully APPLIED, or `null`
   * when it holds nothing.
   *
   * Wire `readAppliedCursor` here. Advance only after processing the whole
   * envelope so a resume cannot skip changes that arrived but never applied.
   */
  appliedCursor(): LaneCursor | null;
  /** The epoch this replica's rows belong to, or `null` before the first lead. */
  authorityEpoch(): string | null;
  /**
   * The serving host's trust in the rows it sent, or `null` before any lead.
   * Current-session state: a restart under the same epoch surfaces `false`
   * only via a fresh lead, and there is never a mid-session `trustChanged`
   * carrying `false`.
   */
  trust(): SeedTrust | null;
  reset(cause: ReplicaResetCause): void;
}

function applied(cursor: LaneCursor | null): ReplicaApplyOutcome {
  return { kind: "applied", cursor };
}

/**
 * Comment rooms can speak independently of the artifact projection. A room
 * that has sent threads stays known until an artifact tombstone or reset.
 */
function projectCommentThreads(
  threadsByArtifactId: Record<string, CommentThreadWire[]>,
  deletedArtifactIds: readonly string[],
  previous: CommentThreadsSlice,
): CommentThreadsSlice {
  for (const artifactId of Object.keys(previous.byArtifactId)) {
    if (!Object.hasOwn(threadsByArtifactId, artifactId)) {
      threadsByArtifactId[artifactId] = [];
    }
  }
  for (const artifactId of deletedArtifactIds) {
    delete threadsByArtifactId[artifactId];
  }
  if (Object.keys(threadsByArtifactId).length === 0) {
    return EMPTY_COMMENT_THREADS_SLICE;
  }
  const next = { byArtifactId: threadsByArtifactId };
  return commentThreadsEq(previous, next) ? previous : next;
}

function commentThreadsEq(
  a: CommentThreadsSlice,
  b: CommentThreadsSlice,
): boolean {
  if (a === b) return true;
  const aKeys = Object.keys(a.byArtifactId);
  const bKeys = Object.keys(b.byArtifactId);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => {
    if (!Object.hasOwn(b.byArtifactId, key)) return false;
    const left = a.byArtifactId[key];
    const right = b.byArtifactId[key];
    if (left === right) return true;
    if (left.length !== right.length) return false;
    // Reference equality per thread: every thread object on this lane is
    // rebuilt only when its own row is re-ingested, so a recompute that
    // re-groups untouched threads hands back the same objects.
    return left.every((thread, index) => thread === right[index]);
  });
}

function artifactsSliceEq(a: ArtifactsSlice, b: ArtifactsSlice): boolean {
  if (a === b) return true;
  if (!arrayShallowEq(a.allIds, b.allIds)) return false;
  return a.allIds.every((id) => artifactProjectionsEq(a.byId[id], b.byId[id]));
}

function deletedArtifactsSliceEq(
  a: DeletedArtifactsSlice,
  b: DeletedArtifactsSlice,
): boolean {
  if (a === b) return true;
  if (!arrayShallowEq(a.allIds, b.allIds)) return false;
  return a.allIds.every((id) =>
    deletedArtifactProjectionsEq(a.byId[id], b.byId[id]),
  );
}

function laneSlicesEq(a: EpicLaneStateSlices, b: EpicLaneStateSlices): boolean {
  if (a === b) return true;
  return (
    artifactsSliceEq(a.artifacts, b.artifacts) &&
    deletedArtifactsSliceEq(a.deletedArtifacts, b.deletedArtifacts) &&
    a.epicHeader.title === b.epicHeader.title &&
    a.epicHeader.updatedAt === b.epicHeader.updatedAt &&
    commentThreadsEq(a.commentThreads, b.commentThreads)
  );
}

/**
 * The tombstone arm, lifted out of `buildLaneSlices` so the ticket-status
 * narrowing does not count against that function's complexity budget.
 *
 * `?? null` because the tombstone's `status` is NULLISH on the wire: the
 * metadata-only schema made the ticket slots optional so slim tombstones
 * written before it stay valid, so a ticket row can arrive with the key absent
 * rather than merely null.
 */
function projectTombstone(
  record: EpicDeletedArtifactRecordV19,
): DeletedArtifactProjection {
  return {
    id: record.id,
    kind: record.kind,
    title: record.title,
    deletedAt: record.deletedAt,
    ...(typeof record.createdAt === "number"
      ? { createdAt: record.createdAt }
      : {}),
    ...(record.parentId === undefined ? {} : { parentId: record.parentId }),
    status:
      record.kind === "ticket" || record.kind === "story"
        ? (record.status ?? null)
        : null,
    ...(record.removedBy === undefined ? {} : { removedBy: record.removedBy }),
    ...(record.takenOverByArtifactId === undefined
      ? {}
      : { takenOverByArtifactId: record.takenOverByArtifactId }),
  };
}

function projectArtifact(record: EpicArtifactRecord): ArtifactProjection {
  return {
    id: record.id,
    kind: record.kind,
    title: record.title,
    folderName: record.folderName,
    layout: record.layout,
    ...(record.relativePath === undefined
      ? {}
      : { relativePath: record.relativePath }),
    ...(record.kind === "html" || record.kind === "canvas"
      ? { head: record.head }
      : {}),
    ...(record.kind === "file" ? { object: record.object } : {}),
    parentId: record.parentId,
    // `artifact.subscribe` addresses bodies by artifact ID and authority
    // epoch. The lane supplies no room ID, so never invent one.
    artifactRoomId: null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    // Only ticket and story carry a status; the union is discriminated on
    // `kind`, exactly as the `@1` head's `projectArtifact` narrows it.
    status:
      record.kind === "ticket" || record.kind === "story"
        ? record.status
        : null,
    createdManually: record.createdManually,
  };
}

/**
 * Demultiplex the one keyed set into the five populations.
 *
 * The `@1` head's own field-for-field mapping, applied to typed rows instead of
 * `Y.Map` reads - so a field that means one thing in one head cannot mean
 * another in the other. Where the wire row already IS the projection's shape
 * (comment threads), it is passed through by reference rather than copied, so a
 * recompute that touched one artifact does not churn every thread object.
 */
function buildLaneSlices(
  rows: readonly HeldLaneRow[],
  previousThreads: CommentThreadsSlice,
): EpicLaneStateSlices {
  const artifactsById: Record<string, ArtifactProjection> = {};
  const artifactIds: string[] = [];
  const deletedById: Record<string, DeletedArtifactProjection> = {};
  const deletedIds: string[] = [];
  const threadsByArtifactId: Record<string, CommentThreadWire[]> = {};
  let epicHeader: EpicHeader = EMPTY_LANE_STATE_SLICES.epicHeader;

  for (const held of rows) {
    const row = held.row;
    switch (row.kind) {
      case "artifact": {
        const record = row.record;
        const artifact = projectArtifact(record);
        artifactsById[record.id] = artifact;
        artifactIds.push(record.id);
        break;
      }
      case "artifact-tombstone": {
        const record = row.record;
        const tombstone = projectTombstone(record);
        deletedById[record.id] = tombstone;
        deletedIds.push(record.id);
        break;
      }
      case "comment-thread": {
        const record = row.record;
        // The wire row extends `commentThreadWireSchema` verbatim, so the
        // thread the surface reads IS this row minus the two fields the lane
        // wrapped it in. Passed by reference - a copy here would hand every
        // consumer a fresh object on every unrelated recompute.
        if (Object.hasOwn(threadsByArtifactId, record.artifactId)) {
          threadsByArtifactId[record.artifactId].push(record);
        } else {
          threadsByArtifactId[record.artifactId] = [record];
        }
        break;
      }
      case "epic-meta":
        epicHeader = { title: row.meta.title, updatedAt: row.meta.updatedAt };
        break;
      case "epic-meta-patch":
        // Unreachable: a patch is folded onto the held whole value before the
        // table ever sees it (see the module doc), so nothing of this shape is
        // ever HELD. Kept as an explicit arm rather than a default so a future
        // row kind is a compile error here instead of a silently dropped
        // population.
        break;
    }
  }

  return {
    artifacts: {
      byId: artifactsById,
      allIds: artifactIds.length === 0 ? EMPTY_ARRAY : artifactIds,
    },
    deletedArtifacts: {
      byId: deletedById,
      allIds: deletedIds.length === 0 ? EMPTY_ARRAY : deletedIds,
    },
    epicHeader,
    commentThreads: projectCommentThreads(
      threadsByArtifactId,
      deletedIds,
      previousThreads,
    ),
  };
}

/**
 * Production and the equivalence test share this projection. A lane has no
 * root Y.Doc to supply additional chat entries.
 */
export function laneRawProjectionSources(
  slices: EpicLaneStateSlices,
): EpicRawProjectionSources {
  return {
    artifacts: slices.artifacts,
    deletedArtifacts: slices.deletedArtifacts,
    epicHeader: slices.epicHeader,
  };
}

export function createEpicLaneStateReplica(
  sources: EpicLaneStateReplicaSources,
): EpicLaneStateReplica {
  const { getCurrentUserId, isDisposed, onChanged } = sources;
  let resetting = false;

  const table: RecordTable<HeldLaneRow, EpicLaneStateSlices> =
    createRecordTable(
      {
        rowKey: (row) => row.rowId,
        /** The same key the row is held by: a lane `remove` names one `rowId`. */
        retractionIdOf: (row) => row.rowId,
        /** A lane row never moves to another authority, so one rank holds every copy. */
        watermarkOf: () => 0,
        nodeIdOf: (row) => row.rowId,
        /**
         * Every row on this lane is visible to whoever can see the epic.
         */
        isVisibleToUser: () => true,
        supersedesOnSnapshot: (candidate, held) =>
          candidate.revision > held.revision,
        supersedesOnUpsert: (candidate, held) =>
          candidate.revision > held.revision,
        landedRow: (candidate) => candidate,
        // List-read recency patches have no target here. The state lane sends
        // typed records whose timestamps belong to the underlying entities.
        recency: null,
        buildSlice: (visibleRows) =>
          buildLaneSlices(
            visibleRows,
            resetting
              ? EMPTY_COMMENT_THREADS_SLICE
              : table.current().commentThreads,
          ),
        slicesEq: laneSlicesEq,
        emptySlice: EMPTY_LANE_STATE_SLICES,
      },
      {
        getCurrentUserId,
        // This plane holds no optimistic stand-ins and no provenance marks: the
        // overlay's record-plane marks are the chat and terminal planes' concern,
        // and an artifact's optimistic rename rides the metadata overlay, which
        // reads the composed projection rather than this table.
        onBeforePublish: () => {},
        onRowServed: () => {},
        onUpsertAdmitted: () => {},
      },
    );

  let cursor: LaneCursor | null = null;
  let epoch: string | null = null;
  let seedTrust: SeedTrust | null = null;

  /** The whole `EpicMeta` currently held, for folding a patch onto. */
  function heldEpicMeta(): EpicMeta | null {
    const header = table.current().epicHeader;
    if (header === EMPTY_LANE_STATE_SLICES.epicHeader) return null;
    return { title: header.title, updatedAt: header.updatedAt };
  }

  /**
   * A row as the table should hold it, with a metadata patch already folded.
   *
   * `null` means the change must be dropped: a patch with nothing held is a
   * partial `EpicMeta`, and a partial is not an `EpicMeta`. Only a snapshot may
   * establish the entity.
   */
  function heldRowFor(row: RecordRow<EpicStateRow>): HeldLaneRow | null {
    if (row.row.kind !== "epic-meta-patch") {
      return { rowId: row.rowId, revision: row.revision, row: row.row };
    }
    const held = heldEpicMeta();
    if (held === null) return null;
    return {
      rowId: row.rowId,
      revision: row.revision,
      row: { kind: "epic-meta", meta: { ...held, ...row.row.meta } },
    };
  }

  function applyChange(change: RecordChange<EpicStateRow>): boolean {
    if (change.kind === "remove") {
      // Both lane removal reasons denote deletion. The shared table's chat
      // retraction map stays private here, so retain the specific reason in
      // adapter diagnostics.
      return (
        table.applyRemoval(
          change.rowId,
          { reason: "deleted", watermark: 0 },
          () => false,
        ) !== null
      );
    }
    const held = heldRowFor(change.row);
    if (held === null) return false;
    // `"complete"`: the lane carries whole rows from the authority, so there
    // is no field this path leaves unstated for a later list read to fill.
    // The incomplete counter is about the record STREAM's two seeded gaps
    // (an unknown chat home, an unstated session facet) - see
    // `UpsertCompleteness`.
    return table.applyUpsert(held, "complete") !== null;
  }

  function clearRows(): void {
    resetting = true;
    try {
      table.applySnapshot([], table.ingestSeq());
    } finally {
      resetting = false;
    }
  }

  function applyRecordSnapshot(
    event: Extract<EpicStateLaneEvent, { kind: "record-snapshot" }>,
  ): ReplicaApplyOutcome {
    const replacesDomain =
      cursor !== null &&
      (cursor.lane !== event.watermark.lane ||
        cursor.authorityEpoch !== event.watermark.authorityEpoch);
    if (replacesDomain) {
      // A cold snapshot can switch position spaces. Drop the old revision
      // fences before applying it, without publishing an empty intermediary.
      table.forgetRetractions();
      clearRows();
    }
    epoch = event.watermark.authorityEpoch;
    seedTrust = event.trust;
    // The fence is "everything currently held is older than this answer",
    // which is exactly true for a lane snapshot: it is the authority's
    // complete row set at a watermark the client has not reached. Passing
    // the poll's `null` would use the previous answer's fence and retain
    // rows this snapshot deliberately omits.
    const fence = table.ingestSeq();
    const rows: HeldLaneRow[] = [];
    for (const row of event.rows) {
      const held = heldRowFor(row);
      // A snapshot never carries a patch - the contract restates the
      // metadata whole - so `null` here would be a contract violation
      // rather than a drop worth tolerating silently. Skipping it keeps
      // the apply total; the row simply does not exist.
      if (held !== null) rows.push(held);
    }
    const publication = table.applySnapshot(rows, fence);
    cursor = event.watermark;
    if (publication !== null || replacesDomain) onChanged();
    return applied(cursor);
  }

  function applyRecordTransaction(
    event: Extract<EpicStateLaneEvent, { kind: "record-transaction" }>,
  ): ReplicaApplyOutcome {
    if (epoch !== null && event.cursor.authorityEpoch !== epoch) {
      // The epoch moved. The replica does not rebuild itself: the runtime
      // does, so two lanes reporting one change coalesce into one
      // replacement instead of racing.
      return {
        kind: "requires-replacement",
        reason: "authority-epoch-changed",
      };
    }
    if (cursor !== null && event.cursor.position <= cursor.position) {
      return { kind: "ignored", reason: "duplicate" };
    }
    let moved = false;
    for (const change of event.changes) {
      if (applyChange(change)) moved = true;
    }
    // The cursor advances ONLY here, after every change in the envelope
    // has been offered to the replica - never per change, and never on
    // arrival. A position persisted mid-envelope would let a resume ask
    // the host to continue past a tombstone this client had not absorbed.
    cursor = event.cursor;
    if (moved) onChanged();
    return applied(cursor);
  }

  function applyRecordTrust(
    event: Extract<EpicStateLaneEvent, { kind: "record-trust" }>,
  ): ReplicaApplyOutcome {
    if (epoch !== null && event.authorityEpoch !== epoch) {
      return { kind: "ignored", reason: "epoch-mismatch" };
    }
    // OVERWRITE, with no revision guard: trust is not an entity, the host
    // is its sole writer, and there is nothing to be stale against. It
    // arrives from the `trustChanged` transition AND from every `resumed`
    // lead, because a resuming client cannot inherit it - the serving
    // host may have restarted seed-only since the cursor was persisted.
    seedTrust = event.trust;
    onChanged();
    return applied(cursor);
  }

  return {
    apply(event: EpicStateLaneEvent): ReplicaApplyOutcome {
      if (isDisposed()) return { kind: "ignored", reason: "disposed" };
      const before = table.retainedRowSize();
      let outcome: ReplicaApplyOutcome;
      switch (event.kind) {
        case "record-snapshot":
          outcome = applyRecordSnapshot(event);
          break;
        case "record-transaction":
          outcome = applyRecordTransaction(event);
          break;
        case "record-trust":
          outcome = applyRecordTrust(event);
          break;
        case "record-poll-answer":
          // Never emitted by this lane's adapter, and deliberately not wired -
          // see the module doc. Ignored with a reason rather than dropped, so a
          // replay that produces one is a diagnosable event.
          outcome = { kind: "ignored", reason: "before-fence" };
          break;
      }
      const after = table.retainedRowSize();
      if (
        after.rawBytes !== before.rawBytes ||
        after.estimatedHeapBytes !== before.estimatedHeapBytes
      ) {
        sources.onRetainedRowsChanged?.(after);
      }
      return outcome;
    },

    slices: () => table.current(),
    artifactRevision: (artifactId) =>
      table.retainedRow(artifactRowId(artifactId))?.revision ?? null,
    appliedCursor: () => cursor,
    authorityEpoch: () => epoch,
    trust: () => seedTrust,

    reset(cause: ReplicaResetCause): void {
      // Everything goes, including the epoch and the trust: a replica that kept
      // its watermark would offer a resume for a position space that has been
      // replaced, and one that kept `reconciled-with-cloud` would label the
      // next host's seed bytes with the previous host's verdict.
      cursor = null;
      epoch = null;
      seedTrust = null;
      // Clearing rows preserves the tombstone filter. Forget it before
      // applying the empty snapshot on replacement so the new store can reuse
      // IDs removed by its predecessor.
      if (replacesThePositionSpace(cause)) table.forgetRetractions();
      clearRows();
      sources.onRetainedRowsChanged?.(table.retainedRowSize());
      onChanged();
    },
  };
}
