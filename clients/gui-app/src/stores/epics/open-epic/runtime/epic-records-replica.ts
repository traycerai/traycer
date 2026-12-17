import { replaceEqualDeep } from "@tanstack/react-query";
import type { ConfirmedChatMutation } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { RecordListRecencyPatch } from "@traycer/protocol/host/epic/record-list-revision";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type {
  CommandIdFactory,
  CommandRecord,
  ProjectionSink,
  RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import { evaluateProjectedReparent } from "@/lib/reparent-projection-rules";
import type {
  PendingChatCreation,
  PendingChatCreationCloudRow,
  RetainedChatCreation,
} from "../pending-chat-creations";
import {
  applyPendingOverlayToArtifacts,
  applyPendingOverlayToEpicHeader,
} from "../pending-metadata-overlay";
import { createEpicProjector, type EpicProjector } from "./epic-projector";
import type { EpicRecordsProjection } from "./epic-runtime-projection";
import { projectedSlicesView } from "./projection-delivery";
import {
  EMPTY_OCCUPIED_WRITE_FIELDS,
  writeFieldKey,
  type OccupiedWriteFields,
} from "../write-field-key";
import {
  EMPTY_LANE_STATE_SLICES,
  laneRawProjectionSources,
  type EpicLaneStateSlices,
} from "./epic-lane-state-replica";
import {
  createChatRecordTable,
  type ChatRecordPublication,
} from "./chat-record-table";
import type { RetainedValueSize } from "@/stores/replica-memory/retained-value-size";
import {
  EMPTY_RECORD_STAND_INS,
  type ChatsSlice,
  type RecordStandIns,
} from "../types";
import {
  createMetadataOverlayStore,
  type MetadataMutationSource,
  type MetadataOverlayStore,
} from "./metadata-overlay-store";
import type { EpicSessionFacts } from "./session-facts";
import { isWritablePermissionRole } from "./session-facts";
import type { EpicWriteCommandIntent } from "./epic-write-command";
import {
  applyStructuralAdoptionOverlay,
  captureAdoptionBaseline,
  captureDependentAdoptionProof,
  matchesAdoptionBaseline,
  matchesDeleteConfirmation,
  type ConfirmedStructuralWrite,
  type DependentAdoptionProof,
  type EpicWriteAdoptionBaseline,
  type EpicWriteAdoptionRawState,
  type StructuralWriteIntent,
} from "./epic-write-adoption-baseline";

export interface EpicRecordsReplicaSources {
  readonly epicId: string;
  readonly onRetainedRowsChanged?: (size: RetainedValueSize) => void;
  readonly onRetainedOverlayChanged?: (size: RetainedValueSize) => void;
  /**
   * Fires when the set of held attachment hashes changes.
   *
   * The runtime publishes it into the control projection; this replica cannot,
   * because its own sink is typed to the RECORDS slice and a held-bytes fact
   * is not a record. Same split `installedArm` documents in the other
   * direction.
   */
  readonly onHeldAttachmentsChanged: (hashes: readonly string[]) => void;

  readonly environment: RuntimeEnvironment;
  readonly session: EpicSessionFacts;
  readonly sink: ProjectionSink<EpicRecordsProjection>;
  /**
   * The signed-in user's id. A getter, and read LIVE rather than captured: a
   * session constructed before the auth profile hydrates must pick up the real
   * id on its next projection, and a user switch has to see the new one. The
   * runtime never imports the auth store - this arrives from the UI side of
   * the seam.
   */
  readonly getCurrentUserId: () => string | null;
  /**
   * Whether any artifact room holds unsent or unacknowledged local state.
   *
   * The renderer-local `isDirty` this plane publishes is root divergence OR any
   * room's, so the composition crosses planes and the dependency has to be
   * declared. It is one class's answer (renderer-local divergence), not a blend
   * of classes.
   */
  readonly divergentRoomIds: () => readonly string[] | null;
  readonly isDisposed: () => boolean;
  readonly commandIdFactory: CommandIdFactory;
  readonly onCommandReconciled: (
    commandId: string,
    outcome: "echo" | "superseded",
    via: "authoritative-projection" | "landed-overlay-ttl",
  ) => void;
}

export interface EpicRecordsReplica {
  readonly sink: ProjectionSink<EpicRecordsProjection>;
  project(): void;
  dispose(): void;
  discardUnsyncedEdits(clearRoomState: () => void): void;
  clearLocalWritePaths(): void;
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
  readonly overlay: MetadataOverlayStore;
  captureWriteAdoptionBaseline(
    intent: EpicWriteCommandIntent,
  ): EpicWriteAdoptionBaseline | null;
  captureDependentWriteAdoption(
    intent: StructuralWriteIntent,
    earlierIds: readonly string[],
  ): DependentAdoptionProof | null;
  validateWriteAdoption(
    intent: EpicWriteCommandIntent,
    baseline: EpicWriteAdoptionBaseline,
  ): boolean;
  validateEarlierWriteOverlays(
    command: CommandRecord<EpicWriteCommandIntent>,
    baseline: EpicWriteAdoptionBaseline,
  ): boolean;
  stampDependentWriteAdoption(input: DependentWriteAdoptionInput): boolean;

  applyEarlyMeta(meta: EarlyMetaEpic): void;

  // ── Divergence ──────────────────────────────────────────────────────────
  /**
   * Recompute and publish only if something actually moved.
   *
   * The GATED form, for the paths that fire on every keystroke-level room edit
   * and every inbound room frame: without the gate they would notify every
   * subscriber in the epic on a value that did not change.
   */
  refreshDivergence(): void;
  /**
   * Recompute and publish unconditionally.
   *
   * The UNGATED form, for the paths that were folded into one combined write in
   * the closure - a landed snapshot, a room snapshot, a room leaving `ready`,
   * a lost role. Those writes always reached the store, and keeping them
   * unconditional keeps the notification count where it was.
   */
  publishDivergence(): void;
  /** What a fresh subscription cycle settles on this plane. */
  publishFreshCycle(): void;

  // ── Replica swap ────────────────────────────────────────────────────────
  /**
   * Throw the replica away and rebuild it empty, keeping the sink and every
   * consumer attached to it.
   */
  replaceReplica(): void;
  // ── Record tables ───────────────────────────────────────────────────────
  applyChatRecords(
    records: readonly CompatibleChatRecordSummary[],
    issuedAtSeq: number | null,
  ): void;
  /**
   * The recency patches an `unchanged` chat-list answer carried. Separate from
   * {@link EpicRecordsReplica.applyChatRecords} because the two arms of that
   * answer are different statements: one delivers rows, the other says the
   * rows are still current and only their recency moved.
   */
  applyChatRecordTouches(patches: readonly RecordListRecencyPatch[]): void;
  applyChatRecordDelta(delta: ChatRecordDelta): void;
  applyConfirmedChatMutation(mutation: ConfirmedChatMutation): void;
  peekChatIngestSeq(): number;
  markChatRecordListAuthoritative(): void;
  /**
   * Withdraw the record list's authority for a NEW viewer.
   *
   * An answer scoped to the previous viewer cannot authorize absence for the
   * next one, so the flag drops and the viewer-keyed query sets it again when
   * its own result lands.
   *
   * Published through the sink rather than written into the store directly.
   * That is not style: the sink holds the value every later change gate
   * compares against, so a direct store write would leave the two disagreeing -
   * and `markChatRecordListAuthoritative`, which early-outs when the sink
   * already reads `true`, would then never restore the flag the store had
   * cleared.
   */
  markChatRecordListNotAuthoritative(): void;
  beginPendingChatCreation(pending: PendingChatCreation): void;
  carryPendingChatCreations(creations: readonly RetainedChatCreation[]): void;
  /**
   * The creations the chat table holds open now, for a session swap. Read by
   * a bridge call, so the answer follows every command this replica applied
   * before it.
   */
  readPendingChatCreations(): readonly RetainedChatCreation[];
  /**
   * Holds the chat rows a session this one replaced in place was showing,
   * until this session's first list answer.
   */
  carryProvisionalRecords(chats: ChatsSlice, standIns: RecordStandIns): void;
  /** Drops the provisional rows: the list read failed. */
  retireProvisionalRecords(): void;
  clearPendingChatCreation(chatId: string): void;
  expirePendingChatCreationForCloudRow(row: PendingChatCreationCloudRow): void;
  republishRecordsForCurrentUser(): void;

  // ── Doc reads and writes ────────────────────────────────────────────────
  hasAttachmentBytes(hash: string): boolean;
  /** Every hash this replica currently holds bytes for. */
  heldAttachmentHashes(): readonly string[];
  readAttachmentBytes(
    hash: string,
    signal: AbortSignal,
  ): Promise<Uint8Array | null>;

  // ── Overlay stamping (reads the published projection) ────────────────────
  beginRenameMutation(nodeId: string, nextTitle: string): string | null;
  beginEpicTitleMutation(nextTitle: string): string | null;
  beginReparentMutation(
    nodeId: string,
    newParentId: string | null,
  ): string | null;
  /** Stamp the optimistic projection using the queue's already-minted id. */
  stampWriteCommand(command: CommandRecord<EpicWriteCommandIntent>): boolean;

  /** Settle in-flight attachment reads and drop the projector. */
  detach(): void;
  attachLaneHead(): void;
  /**
   * The records lane's populations, as its replica last recomputed them.
   * Re-projects: the lane replica has already reconciled the rows, so a frame
   * that changed nothing has already been gated before it reaches here.
   */
  applyLaneState(slices: EpicLaneStateSlices): void;
  publishLaneSnapshotLoaded(): void;
  /** Logical count of root updates the transport has not carried yet. */
}

interface DependentWriteAdoptionInput {
  readonly commandId: string;
  readonly intent: StructuralWriteIntent;
  readonly proof: DependentAdoptionProof;
  readonly confirmed: ReadonlyMap<string, ConfirmedStructuralWrite>;
  readonly earlierIds: readonly string[];
}

export function createEpicRecordsReplica(
  sources: EpicRecordsReplicaSources,
): EpicRecordsReplica {
  const {
    environment,
    session,
    sink,
    getCurrentUserId,
    divergentRoomIds,
    isDisposed,
    commandIdFactory,
    onCommandReconciled,
  } = sources;

  let doc = new Y.Doc();
  let awareness = new Awareness(doc);
  /**
   * The records lane's populations on the LANE arm, empty until its first
   * snapshot. Held here rather than read back out of the projection because the
   * projector runs inside the publish path, and reading what it is about to
   * write is how a projection gets built from half-updated state.
   */
  let laneSlices: EpicLaneStateSlices = EMPTY_LANE_STATE_SLICES;

  // In-flight `readAttachmentBytes` waits. Held here (not per call) so a replica
  // swap can re-point each one at the live doc's attachments map instead of
  // leaving it observing a destroyed doc.
  interface AttachmentReadWaiter {
    readonly hash: string;
    readonly onChange: () => void;
    readonly settle: (bytes: Uint8Array | null) => void;
    observedMap: Y.Map<unknown> | null;
  }
  const attachmentReadWaiters = new Set<AttachmentReadWaiter>();

  /**
   * A STANDING observation of the attachments map, distinct from the
   * per-waiter ones above.
   *
   * Those exist only while a read is in flight; this one exists for the life
   * of the replica, because the synchronous presence predicate has to be
   * answerable when nobody is reading. Re-bound on a replica swap for the same
   * reason the waiters are - an observation left on a destroyed doc reports
   * nothing and never says so.
   */
  let heldAttachmentsObservedMap: Y.Map<unknown> | null = null;
  const heldAttachmentHashesNow = (): readonly string[] => {
    const held: string[] = [];
    for (const [hash, value] of doc.getMap("attachments").entries()) {
      if (value instanceof Uint8Array) held.push(hash);
    }
    return held;
  };
  const onHeldAttachmentsChanged = (): void => {
    // The VALUE is pushed, not fetched. An earlier cut had the runtime call
    // back into `records.heldAttachmentHashes()`, which is a temporal dead
    // zone: this fires during `bindCurrentReplica()`, while the `records`
    // const is still being assigned from this very factory call.
    sources.onHeldAttachmentsChanged(heldAttachmentHashesNow());
  };
  const bindHeldAttachmentsObserver = (): void => {
    if (heldAttachmentsObservedMap !== null) {
      heldAttachmentsObservedMap.unobserve(onHeldAttachmentsChanged);
    }
    const map = doc.getMap("attachments");
    heldAttachmentsObservedMap = map;
    map.observe(onHeldAttachmentsChanged);
  };
  const bindAttachmentWaiter = (waiter: AttachmentReadWaiter): void => {
    if (waiter.observedMap !== null) {
      waiter.observedMap.unobserve(waiter.onChange);
    }
    const map = doc.getMap("attachments");
    waiter.observedMap = map;
    map.observe(waiter.onChange);
    waiter.onChange();
  };

  let standIns: RecordStandIns = EMPTY_RECORD_STAND_INS;
  function publish(patch: Partial<EpicRecordsProjection>): void {
    sink.publish({
      ...sink.read(),
      ...patch,
      // Folded in here, AFTER the patch, so every publish carries the current
      // counters no matter which path produced it. Naming them per call site
      // would leave the projection stale the first time a new ingest path
      // forgot one, and a stale ingest counter reads as "nothing landed while
      // you were in flight" - the exact claim a caller uses it to make.
      //
      // The tables are declared below this function and only ever read when it
      // RUNS, which is after construction completes.
      chatIngestSeq: chatTable.ingestSeq(),
      chatSnapshotIncompleteSeq: chatTable.snapshotIncompleteSeq(),
      chatDeltaIncompleteSeq: chatTable.deltaIncompleteSeq(),
      holdsPendingChatCreations: chatTable.holdsPendingCreations(),
      recordStandIns: currentStandIns(),
    });
  }

  /** By reference while the table's stand-ins have not moved. */
  function currentStandIns(): RecordStandIns {
    const chat = chatTable.standIns();
    if (
      chat.pendingChatIds !== standIns.pendingChatIds ||
      chat.provisionalChatSourceHosts !== standIns.provisionalChatSourceHosts
    ) {
      standIns = {
        pendingChatIds: chat.pendingChatIds,
        provisionalChatSourceHosts: chat.provisionalChatSourceHosts,
      };
    }
    return standIns;
  }

  function readBodyDivergence(): Pick<
    EpicRecordsProjection,
    "locallyDivergentRoomIds" | "isDirty"
  > {
    const ids = divergentRoomIds();
    const previous = sink.read().locallyDivergentRoomIds;
    return {
      locallyDivergentRoomIds: replaceEqualDeep(previous, ids),
      isDirty: ids?.length !== 0,
    };
  }

  function refreshDivergence(): void {
    const state = sink.read();
    const next = readBodyDivergence();
    if (
      state.isDirty === next.isDirty &&
      state.locallyDivergentRoomIds === next.locallyDivergentRoomIds
    )
      return;
    publish(next);
  }

  // ── Record tables ─────────────────────────────────────────────────────────

  const chatTable = createChatRecordTable({
    getCurrentUserId,
    // Record provenance for any pending metadata mutation this table now backs,
    // at the ONE seam every chat-record write flows through.
    onBeforePublish: () => overlay.markRegistryBacked(),
    now: () => environment.clock.now(),
  });

  const overlay: MetadataOverlayStore = createMetadataOverlayStore({
    environment,
    onRetainedStateChanged: (size) => sources.onRetainedOverlayChanged?.(size),
    republish: () => republishForOverlay(),
    isProjectorAttached: () => projector.isAttached(),
    hasFreshRootSnapshotForOpenCycle: () =>
      session.hasFreshRootSnapshotForOpenCycle(),
    recordPlaneServesNode: (nodeId) => {
      return chatTable.servesNodeToViewer(nodeId, getCurrentUserId());
    },
    isDisposed,
    onReconciled: onCommandReconciled,
  });

  const projector: EpicProjector = createEpicProjector({
    getChatRecords: () => chatTable.current(),
    getPendingOverlay: () => overlay.overlay(),
    hasHeldWrite: () => overlay.hasHeldWrite(),
    onDeadMutations: (outcomes, state) => overlay.collectDead(outcomes, state),
  });

  function occupiedWriteFields(
    current: OccupiedWriteFields,
  ): OccupiedWriteFields {
    if (overlay.overlay().size === 0) return EMPTY_OCCUPIED_WRITE_FIELDS;
    const next: Record<string, true> = {};
    for (const entry of overlay.overlay().values()) {
      if (entry.kind === "delete") continue;
      const key = writeFieldKey(
        entry.kind,
        entry.kind === "epic-title" ? null : entry.nodeId,
      );
      next[key] = true;
    }
    const keys = Object.keys(next);
    if (keys.length === 0) return EMPTY_OCCUPIED_WRITE_FIELDS;
    return keys.length === Object.keys(current).length &&
      keys.every((key) => current[key] === true)
      ? current
      : next;
  }

  function publishOccupiedWriteFields(): void {
    const current = sink.read();
    const next = occupiedWriteFields(current.occupiedWriteFields);
    if (next !== current.occupiedWriteFields) {
      sink.publish({ ...current, occupiedWriteFields: next });
    }
  }

  const projectorSink = projectedSlicesView({
    ...sink,
    publish(next) {
      sink.publish({
        ...next,
        occupiedWriteFields: occupiedWriteFields(next.occupiedWriteFields),
      });
    },
  });

  /**
   * Republish the projection so a change to the pending overlay is visible. The
   * doc has not moved, so this is a pure re-projection - the same call the
   * chat-record channel makes when new rows land.
   */
  function republishForOverlay(): void {
    if (projector.isAttached()) projector.projectFull();
    else publishOccupiedWriteFields();
  }

  /**
   * Publish a record table's recomputed slice, folding in the FULL
   * re-projection it forces.
   *
   * A full re-projection rather than a hand-rolled patch: the union slices feed
   * the tree and the role-claim slices, and re-deriving those here would be a
   * second implementation of the projector's own composition, free to drift
   * from it. Records change rarely (the tables gate on an actual difference), so
   * the cost is a snapshot-shaped re-project on a real change and nothing at
   * all otherwise.
   *
   * When nothing is attached the records are held and the attach-time projection
   * folds them in through the same getter; publishing EMPTY slices here would
   * erase the projection.
   */
  function publishRecordSlice(patch: Partial<EpicRecordsProjection>): void {
    if (!projector.isAttached()) {
      publish(patch);
      return;
    }
    // Two publishes, one delivery. `projectFull` publishes through the same
    // sink, and the transaction is what keeps a record ingest and the
    // projection it forces at the ONE store write the closure spent on them.
    // The order matters: the slice is buffered first, so the projector's own
    // publish - which folds its slices over the sink's CURRENT value - builds
    // on it rather than overwriting it.
    sink.transact(() => {
      publish(patch);
      projector.projectFull();
    });
  }

  /**
   * What a record table's COUNTERS look like from here. Both are read by a
   * caller on the far side of the fire-and-forget command bridge, and both are
   * projected by {@link publish}, so both have to be checked by
   * {@link publishRecordApply}.
   */
  interface RecordTableCounters {
    ingestSeq(): number;
    snapshotIncompleteSeq(): number;
    deltaIncompleteSeq(): number;
  }

  /**
   * Run one record-table apply and publish what it produced - or, when the
   * change gate held and only a COUNTER moved, publish the counters alone.
   *
   * The second arm is the one worth arguing. The two counters exist to be read
   * on the MAIN THREAD (the dispatch fence a list request sends, and the
   * complete-apply signal a list stamp is declined on), they reach it only
   * through `publish`, and `publish` runs only when a table returns a
   * publication - which the change gate withholds whenever the slice did not
   * move. Both counters can move without the slice moving, and neither is
   * cosmetic when they do:
   *
   *  - `ingestSeq` advances for a row write the published slice cannot see -
   *    `revision` is not in it, and `chatSlicesEq` cannot compare what is not
   *    there - so the row's `rowSeq` would sit permanently above the fence the
   *    client keeps sending, and every later snapshot's copy of it would be
   *    fence-skipped for the life of the session.
   *  - `snapshotIncompleteSeq` advances on a snapshot whose ONLY effect was a
   *    fence skip, which by construction changes no slice and ingests nothing.
   *    That is the most reachable case of all (one delta racing one poll), and
   *    an unpublished counter there is a stamp held for an answer this table
   *    did not take - the defect the counter exists to close.
   *  - `deltaIncompleteSeq` advances for a delta that introduced a row with
   *    an unstated home or session facet. That one DOES ingest, so the first
   *    arm usually carries it - but not always: a row belonging to another
   *    viewer is filtered out of the published slice, so the apply changes
   *    nothing visible and the change gate holds. Unpublished, the gap rule
   *    never fires and the row's home is never asked for.
   *
   * `publish` rather than `publishRecordSlice`: nothing about the projection's
   * slices moved, so a full re-projection would cost a snapshot-shaped rebuild
   * to deliver two numbers.
   */
  function publishRecordApply<TPublication>(
    table: RecordTableCounters,
    apply: () => TPublication | null,
    patchOf: (publication: TPublication) => Partial<EpicRecordsProjection>,
  ): void {
    const sizeBefore = retainedRecordSize();
    const ingestSeqBefore = table.ingestSeq();
    const incompleteSeqBefore = table.snapshotIncompleteSeq();
    const deltaIncompleteSeqBefore = table.deltaIncompleteSeq();
    const holdsCreationsBefore = chatTable.holdsPendingCreations();
    const publication = apply();
    const sizeAfter = retainedRecordSize();
    if (
      sizeBefore.rawBytes !== sizeAfter.rawBytes ||
      sizeBefore.estimatedHeapBytes !== sizeAfter.estimatedHeapBytes
    ) {
      sources.onRetainedRowsChanged?.(sizeAfter);
    }
    if (publication !== null) {
      publishRecordSlice(patchOf(publication));
      return;
    }
    if (
      table.ingestSeq() === ingestSeqBefore &&
      table.snapshotIncompleteSeq() === incompleteSeqBefore &&
      table.deltaIncompleteSeq() === deltaIncompleteSeqBefore &&
      chatTable.holdsPendingCreations() === holdsCreationsBefore
    ) {
      return;
    }
    publish({});
  }

  /**
   * Run one pending-creation change and publish what it produced. Whether any
   * creation is held is projected by {@link publish} and can move while the
   * change gate holds - a stand-in retained or dropped behind a served row
   * changes no slice - so that move is published on its own.
   */
  function publishPendingCreationChange(
    apply: () => ChatRecordPublication | null,
  ): void {
    const holdsCreationsBefore = chatTable.holdsPendingCreations();
    const publication = apply();
    if (publication !== null) {
      publishRecordSlice({ chatRecords: publication.chatRecords });
      return;
    }
    if (chatTable.holdsPendingCreations() !== holdsCreationsBefore) publish({});
  }

  function retainedRecordSize(): RetainedValueSize {
    return chatTable.retainedRowSize();
  }

  /**
   * The patch for a chat publication that MAY carry retractions - the rows and
   * delta paths, which are the two that can absorb a removal.
   *
   * The retraction key is omitted rather than written as `null` when nothing
   * moved: the projection's field is the absorbing map, and publishing an empty
   * one would retract the retractions.
   */
  function chatRecordPatch(publication: {
    readonly chatRecords: EpicRecordsProjection["chatRecords"];
    readonly chatRetractions: EpicRecordsProjection["chatRetractions"] | null;
  }): Partial<EpicRecordsProjection> {
    return publication.chatRetractions === null
      ? { chatRecords: publication.chatRecords }
      : {
          chatRecords: publication.chatRecords,
          chatRetractions: publication.chatRetractions,
        };
  }

  // ── Replica lifecycle ─────────────────────────────────────────────────────

  function publishLaneCommentThreads(): void {
    const { commentThreads } = laneSlices;
    if (sink.read().commentThreads !== commentThreads) {
      publish({ commentThreads });
    }
  }

  /** Bind the lane head over whatever `laneSlices` currently holds. */
  function attachLaneSources(): void {
    sink.transact(() => {
      publishLaneCommentThreads();
      projector.attachLaneSources(
        () => laneRawProjectionSources(laneSlices),
        projectorSink,
      );
    });
  }

  function bindCurrentReplica(): void {
    // Re-point pending attachment reads at the freshly-bound doc so a wait
    // started before a snapshot rebind still observes the live map.
    for (const waiter of attachmentReadWaiters) bindAttachmentWaiter(waiter);
    // The standing observation moves with them, and then REPUBLISHES: a swap
    // can change which hashes are held, and nothing else would say so.
    bindHeldAttachmentsObserver();
    onHeldAttachmentsChanged();
  }

  function destroyReplica(
    replicaDoc: Y.Doc,
    replicaAwareness: Awareness,
  ): void {
    replicaAwareness.destroy();
    replicaDoc.destroy();
  }

  bindCurrentReplica();

  // ── Snapshot ──────────────────────────────────────────────────────────────

  function publishLaneSnapshotLoaded(): void {
    // An empty snapshot may leave the record slices unchanged, but it still
    // settles the initial load.
    sink.transact(() => {
      projector.projectFull();
      publish({ snapshotLoaded: true });
    });
  }

  function applyEarlyMeta(meta: EarlyMetaEpic): void {
    // Populate `snapshotMeta` so workspace-derived UI (git status, file tree,
    // sidebar repo chip, permission display) starts working before the full
    // Y.Doc snapshot lands. Intentionally does NOT flip `snapshotLoaded` -
    // canvas content still gates on the real snapshot frame.
    //
    // The merged `snapshotMeta` uses placeholders for `schemaVersion` and
    // `hostStateVectorBase64` since earlyMeta doesn't know them. Consumers must
    // not read those two fields before `snapshotLoaded === true`.
    publish({
      snapshotMeta: { ...meta, schemaVersion: "", hostStateVectorBase64: "" },
    });
  }

  /**
   * The pool's records lane owns the pre-overlay metadata. Keep its last
   * authoritative rows available to capture a gesture during reconnect.
   */
  function readAdoptionRawState(): EpicWriteAdoptionRawState | null {
    if (isDisposed()) return null;
    if (laneSlices.epicHeader === EMPTY_LANE_STATE_SLICES.epicHeader)
      return null;
    return {
      taskId: sources.epicId,
      title: laneSlices.epicHeader.title,
      artifacts: laneSlices.artifacts,
    };
  }

  function captureWriteAdoptionBaseline(
    intent: EpicWriteCommandIntent,
  ): EpicWriteAdoptionBaseline | null {
    if (!isWritablePermissionRole(session.writeGateRole())) return null;
    const raw = readAdoptionRawState();
    if (raw === null) return null;
    const baseline = captureAdoptionBaseline(raw, intent);
    if (baseline === null || !matchesDeleteConfirmation(intent, baseline))
      return null;
    if (overlay.overlay().size === 0) return baseline;
    // A gesture may depend on an earlier optimistic move or delete. The
    // displayed metadata can veto that capture; its values cannot prove it.
    const displayed = sink.read();
    const displayedBaseline = captureAdoptionBaseline(
      {
        taskId: raw.taskId,
        title: displayed.epic.title,
        artifacts: displayed.artifacts,
      },
      intent,
    );
    return displayedBaseline !== null &&
      matchesAdoptionBaseline(baseline, displayedBaseline)
      ? baseline
      : null;
  }

  function validateWriteAdoption(
    intent: EpicWriteCommandIntent,
    baseline: EpicWriteAdoptionBaseline,
  ): boolean {
    if (
      !session.hasFreshRootSnapshotForOpenCycle() ||
      !session.isWritableRole()
    )
      return false;
    const raw = readAdoptionRawState();
    if (raw === null) return false;
    const current = captureAdoptionBaseline(raw, intent);
    return current !== null && matchesAdoptionBaseline(baseline, current);
  }

  function validateEarlierWriteOverlays(
    command: CommandRecord<EpicWriteCommandIntent>,
    baseline: EpicWriteAdoptionBaseline,
  ): boolean {
    const raw = readAdoptionRawState();
    if (raw === null) return false;
    // A safe retry already has an optimistic stamp. Exclude its own effect
    // while checking for the topology changes the earlier writes can hide.
    const otherWrites = new Map(overlay.overlay());
    otherWrites.delete(command.commandId);
    const projected = captureAdoptionBaseline(
      {
        taskId: raw.taskId,
        artifacts: applyPendingOverlayToArtifacts(raw.artifacts, otherWrites),
        title: applyPendingOverlayToEpicHeader(
          laneSlices.epicHeader,
          otherWrites,
        ).title,
      },
      command.intent,
    );
    return projected !== null && matchesAdoptionBaseline(baseline, projected);
  }

  function captureDependentWriteAdoption(
    intent: StructuralWriteIntent,
    earlierIds: readonly string[],
  ): DependentAdoptionProof | null {
    if (!isWritablePermissionRole(session.writeGateRole())) return null;
    const raw = readAdoptionRawState();
    if (raw === null) return null;
    const displayed = sink.read();
    const pending = overlay.overlay();
    const earlier = earlierIds.flatMap((id) => {
      const entry = pending.get(id);
      return entry?.landed === false &&
        (entry.kind === "reparent" || entry.kind === "delete")
        ? [entry]
        : [];
    });
    return captureDependentAdoptionProof(
      raw,
      {
        taskId: raw.taskId,
        title: displayed.epic.title,
        artifacts: displayed.artifacts,
      },
      intent,
      earlier,
    );
  }

  function creditConfirmedPredecessors(
    raw: EpicWriteAdoptionRawState,
    proof: DependentAdoptionProof,
    confirmed: ReadonlyMap<string, ConfirmedStructuralWrite>,
  ): {
    readonly current: EpicWriteAdoptionRawState;
    readonly ids: ReadonlySet<string>;
  } | null {
    let current = raw;
    const pending = overlay.overlay();
    const credited = new Set<string>();
    for (const id of proof.predecessorIds) {
      const reply = confirmed.get(id);
      if (reply === undefined) return null;
      const entry = pending.get(id);
      if (
        !reply.unchangedSinceSend ||
        entry?.landed !== true ||
        (entry.kind !== "reparent" && entry.kind !== "delete")
      ) {
        continue;
      }
      // A landed delete may not hide a newly observed child which was not
      // in the predecessor's own cascade at dispatch.
      const baseline = captureAdoptionBaseline(current, reply.intent);
      if (
        baseline !== null &&
        matchesAdoptionBaseline(reply.witness, baseline)
      ) {
        current = applyStructuralAdoptionOverlay(current, entry);
        credited.add(id);
      }
    }
    return { current, ids: credited };
  }

  function hasConflictingEarlierOverlay({
    raw,
    earlierIds,
    confirmed,
    creditedIds,
    matchesWitness,
  }: {
    readonly raw: EpicWriteAdoptionRawState;
    readonly earlierIds: readonly string[];
    readonly confirmed: ReadonlyMap<string, ConfirmedStructuralWrite>;
    readonly creditedIds: ReadonlySet<string>;
    readonly matchesWitness: (state: EpicWriteAdoptionRawState) => boolean;
  }): boolean {
    // Earlier completed writes outside the named set cannot prove the
    // witness. They can disprove it, for example by moving an unseen child in.
    const pending = overlay.overlay();
    let guarded = raw;
    let otherOverlay = false;
    for (const id of earlierIds) {
      const isNamed = confirmed.has(id);
      if (isNamed && !creditedIds.has(id)) continue;
      const entry = pending.get(id);
      if (
        entry?.landed === true &&
        (entry.kind === "reparent" || entry.kind === "delete")
      ) {
        guarded = applyStructuralAdoptionOverlay(guarded, entry);
        if (!isNamed) otherOverlay = true;
      }
    }
    return otherOverlay && !matchesWitness(guarded);
  }

  function stampDependentWriteAdoption({
    commandId,
    intent,
    proof,
    confirmed,
    earlierIds,
  }: DependentWriteAdoptionInput): boolean {
    if (
      !session.hasFreshRootSnapshotForOpenCycle() ||
      !session.isWritableRole()
    ) {
      return false;
    }
    const raw = readAdoptionRawState();
    if (raw === null) return false;
    const credited = creditConfirmedPredecessors(raw, proof, confirmed);
    if (credited === null) return false;
    const matchesWitness = (state: EpicWriteAdoptionRawState): boolean => {
      const candidate = captureAdoptionBaseline(state, intent);
      return (
        candidate !== null && matchesAdoptionBaseline(proof.witness, candidate)
      );
    };
    if (!matchesWitness(credited.current)) return false;

    if (
      hasConflictingEarlierOverlay({
        raw,
        earlierIds,
        confirmed,
        creditedIds: credited.ids,
        matchesWitness,
      })
    ) {
      return false;
    }

    if (overlay.overlay().has(commandId)) return true;

    // Stamp against the proven view. Display-only writes queued behind this
    // command must not participate in its dispatch decision.
    const stamp = {
      requestId: commandId,
      nodeId: intent.artifactId,
      landed: false,
    };
    overlay.stamp(
      intent.kind === "reparent-artifact"
        ? {
            ...stamp,
            kind: "reparent",
            parentId: intent.parentId,
            baseline: proof.witness.parentId,
          }
        : { ...stamp, kind: "delete", baseline: true },
    );
    return true;
  }

  // ── Overlay stamping ──────────────────────────────────────────────────────

  /**
   * The RAW union row's field, never the tree node's.
   *
   * Tree titles carry the "Untitled ..." display fallback and the tree promotes
   * a dangling raw parent to root, so a baseline read there lives in a different
   * value space than the row the applier compares against - an untitled row's
   * rename would anchor on the fallback string and never apply, and a reparent's
   * baseline would look like "the authoritative value moved" and refuse the very
   * patch that was just validated.
   */
  function readUnionRow(
    nodeId: string,
  ): { readonly title: string; readonly parentId: string | null } | null {
    const slices = sink.read();
    for (const byId of [slices.artifacts.byId, slices.chats.byId]) {
      if (!Object.hasOwn(byId, nodeId)) continue;
      const row = byId[nodeId];
      return { title: row.title, parentId: row.parentId };
    }
    return null;
  }

  function beginRenameMutationWithId(
    requestId: string,
    nodeId: string,
    nextTitle: string,
    source: MetadataMutationSource,
  ): string | null {
    if (isDisposed()) return null;
    const trimmed = nextTitle.trim();
    if (trimmed.length === 0) return null;
    if (!isWritablePermissionRole(session.writeGateRole())) return null;
    if (
      source === "queue" &&
      !Object.hasOwn(sink.read().artifacts.byId, nodeId)
    ) {
      return null;
    }
    const row = readUnionRow(nodeId);
    if (row === null) return null;
    // No-op against what the user SEES (the overlaid title), never the chain
    // baseline. With a landed rename awaiting its echo, "rename back to the
    // original" differs from the display and must become a real chain entry - a
    // baseline compare would return null here while the caller's RPC fires
    // anyway, leaving the UI stuck on the landed value until a full row round
    // trip.
    if (row.title === trimmed) return null;
    const baseline = overlay.baselineFor("rename", nodeId, row.title, source);
    overlay.stamp({
      kind: "rename",
      requestId,
      nodeId,
      title: trimmed,
      baseline,
      landed: false,
    });
    // The stamp TOMBSTONE outlives the chain - see `isLatestRenameStamp`.
    overlay.recordRenameStamp(nodeId, requestId);
    return requestId;
  }

  function beginRenameMutation(
    nodeId: string,
    nextTitle: string,
  ): string | null {
    return beginRenameMutationWithId(
      commandIdFactory.next(),
      nodeId,
      nextTitle,
      "standalone",
    );
  }

  function beginEpicTitleMutationWithId(
    requestId: string,
    nextTitle: string,
    source: MetadataMutationSource,
  ): string | null {
    if (isDisposed()) return null;
    const trimmed = nextTitle.trim();
    if (trimmed.length === 0) return null;
    if (!isWritablePermissionRole(session.writeGateRole())) return null;
    // The OVERLAID (displayed) value; the no-op check runs against it for the
    // same rename-back-to-baseline reason as `beginRenameMutation`.
    // `baselineFor` then anchors a chained entry on the original authoritative
    // value.
    const displayed = sink.read().epic.title;
    if (displayed === trimmed) return null;
    const baseline = overlay.baselineFor("epic-title", null, displayed, source);
    return overlay.stamp({
      kind: "epic-title",
      requestId,
      title: trimmed,
      baseline,
      landed: false,
    });
  }

  function beginEpicTitleMutation(nextTitle: string): string | null {
    return beginEpicTitleMutationWithId(
      commandIdFactory.next(),
      nextTitle,
      "standalone",
    );
  }

  function beginReparentMutationWithId(
    requestId: string,
    nodeId: string,
    newParentId: string | null,
    source: MetadataMutationSource,
  ): string | null {
    if (isDisposed()) return null;
    if (!isWritablePermissionRole(session.writeGateRole())) return null;
    if (
      source === "queue" &&
      !Object.hasOwn(sink.read().artifacts.byId, nodeId)
    ) {
      return null;
    }
    // Validated against the projected tree, exactly as the write path is (4.3) -
    // one evaluator, one tree, so the overlay can never accept a move the commit
    // would refuse.
    const evaluation = evaluateProjectedReparent(
      sink.read().tree,
      nodeId,
      newParentId,
    );
    if (!evaluation.ok) return null;
    const row = readUnionRow(nodeId);
    if (row === null) return null;
    return overlay.stamp({
      kind: "reparent",
      requestId,
      nodeId,
      parentId: newParentId,
      baseline: overlay.baselineFor("reparent", nodeId, row.parentId, source),
      landed: false,
    });
  }

  function beginReparentMutation(
    nodeId: string,
    newParentId: string | null,
  ): string | null {
    return beginReparentMutationWithId(
      commandIdFactory.next(),
      nodeId,
      newParentId,
      "standalone",
    );
  }

  function stampArtifactStatus(
    requestId: string,
    intent: Extract<EpicWriteCommandIntent, { kind: "update-artifact-status" }>,
  ): boolean {
    if (isDisposed()) return false;
    if (!isWritablePermissionRole(session.writeGateRole())) return false;
    if (!Number.isInteger(intent.status)) return false;
    const artifacts = sink.read().artifacts;
    if (!Object.hasOwn(artifacts.byId, intent.artifactId)) return false;
    const row = artifacts.byId[intent.artifactId];
    if (row.kind !== intent.artifactType || row.status === intent.status) {
      return false;
    }
    overlay.stamp({
      kind: "status",
      requestId,
      nodeId: intent.artifactId,
      status: intent.status,
      baseline: overlay.baselineFor(
        "status",
        intent.artifactId,
        row.status,
        "queue",
      ),
      landed: false,
    });
    return true;
  }

  function stampArtifactDelete(requestId: string, artifactId: string): boolean {
    if (isDisposed()) return false;
    if (!isWritablePermissionRole(session.writeGateRole())) return false;
    if (!Object.hasOwn(sink.read().artifacts.byId, artifactId)) return false;
    overlay.stamp({
      kind: "delete",
      requestId,
      nodeId: artifactId,
      baseline: true,
      landed: false,
    });
    return true;
  }

  function stampWriteCommand(
    command: CommandRecord<EpicWriteCommandIntent>,
  ): boolean {
    const { commandId, intent } = command;
    switch (intent.kind) {
      case "rename-artifact":
        return (
          beginRenameMutationWithId(
            commandId,
            intent.artifactId,
            intent.title,
            "queue",
          ) !== null
        );
      case "delete-artifact":
        return stampArtifactDelete(commandId, intent.artifactId);
      case "reparent-artifact":
        return (
          beginReparentMutationWithId(
            commandId,
            intent.artifactId,
            intent.parentId,
            "queue",
          ) !== null
        );
      case "update-artifact-status":
        return stampArtifactStatus(commandId, intent);
      case "update-epic-title":
        return (
          beginEpicTitleMutationWithId(commandId, intent.title, "queue") !==
          null
        );
    }
  }

  // ── Assembly ──────────────────────────────────────────────────────────────

  const replica: EpicRecordsReplica = {
    sink,
    overlay,
    captureWriteAdoptionBaseline,
    captureDependentWriteAdoption,
    validateWriteAdoption,
    validateEarlierWriteOverlays,
    stampDependentWriteAdoption,
    get doc() {
      return doc;
    },
    get awareness() {
      return awareness;
    },

    project(): void {
      projector.projectFull();
    },

    dispose(): void {
      // Settle any in-flight attachment reads (resolve null) so their observers
      // unbind from the live doc and their promises don't dangle forever - the
      // caller's abort signal isn't guaranteed to fire when a session is
      // disposed by the registry's MRU prune. Must run before the replica
      // teardown so the unobserve targets a live doc.
      [...attachmentReadWaiters].forEach((waiter) => waiter.settle(null));
      // Backstop for retires that never arrive (a caller torn down before its
      // RPC settled). The replica is dead, so nothing reads the map again;
      // clearing just guarantees no stamp outlives it.
      overlay.clear();
      publishOccupiedWriteFields();
      projector.detach();
      destroyReplica(doc, awareness);
    },

    publishLaneSnapshotLoaded,
    applyEarlyMeta,
    refreshDivergence,

    publishFreshCycle(): void {
      publish({
        snapshotLoaded: false,
        unsyncedQueueSize: 0,
        isDirty: false,
        locallyDivergentRoomIds: [],
      });
    },

    publishDivergence(): void {
      publish(readBodyDivergence());
    },

    discardUnsyncedEdits(clearRoomState): void {
      if (!sink.read().isDirty) return;
      clearRoomState();
      publish(readBodyDivergence());
    },

    clearLocalWritePaths(): void {
      overlay.interruptWriteSend();
      overlay.invalidateDeleteAssociations();
      publish({ isDirty: false, locallyDivergentRoomIds: [] });
    },

    replaceReplica(): void {
      overlay.interruptWriteSend();
      const localAwarenessState = awareness.getLocalState();
      const previousDoc = doc;
      const previousAwareness = awareness;
      const wasAttached = projector.isAttached();
      projector.detach();
      doc = new Y.Doc();
      awareness = new Awareness(doc);
      bindCurrentReplica();
      if (localAwarenessState !== null) {
        awareness.setLocalState(localAwarenessState);
      }
      destroyReplica(previousDoc, previousAwareness);
      laneSlices = EMPTY_LANE_STATE_SLICES;
      if (wasAttached) attachLaneSources();
    },

    attachLaneHead(): void {
      attachLaneSources();
    },

    applyLaneState(slices): void {
      if (isDisposed()) return;
      sink.transact(() => {
        laneSlices = slices;
        // The general projector can skip a frame whose only change is comments.
        publishLaneCommentThreads();
        projector.projectFull();
      });
    },

    applyChatRecords(records, issuedAtSeq): void {
      if (isDisposed()) return;
      publishRecordApply(
        chatTable,
        () => chatTable.applyRecords(records, issuedAtSeq),
        chatRecordPatch,
      );
    },

    applyChatRecordTouches(patches): void {
      if (isDisposed()) return;
      // No retraction arm: a patch cannot retract anything, so this publishes
      // the slice alone and the two-branch shape the rows path needs would be
      // a branch that never takes its second arm.
      publishRecordApply(
        chatTable,
        () => chatTable.applyTouches(patches),
        (publication) => ({ chatRecords: publication.chatRecords }),
      );
    },

    applyConfirmedChatMutation(mutation): void {
      if (isDisposed()) return;
      publishRecordApply(
        chatTable,
        () => chatTable.applyConfirmedMutation(mutation),
        (publication) => ({ chatRecords: publication.chatRecords }),
      );
    },

    applyChatRecordDelta(delta): void {
      if (isDisposed()) return;
      publishRecordApply(
        chatTable,
        () => chatTable.applyDelta(delta),
        chatRecordPatch,
      );
    },

    peekChatIngestSeq: () => chatTable.ingestSeq(),

    markChatRecordListNotAuthoritative(): void {
      if (isDisposed() || !sink.read().chatRecordListAuthoritative) return;
      publish({ chatRecordListAuthoritative: false });
    },

    markChatRecordListAuthoritative(): void {
      if (isDisposed() || sink.read().chatRecordListAuthoritative) return;
      publish({ chatRecordListAuthoritative: true });
    },

    beginPendingChatCreation(pending): void {
      if (isDisposed()) return;
      publishPendingCreationChange(() =>
        chatTable.beginPendingCreation(pending),
      );
    },

    readPendingChatCreations: () => chatTable.retainedCreations(),

    carryProvisionalRecords(chats, carriedStandIns): void {
      if (isDisposed()) return;
      const publication = chatTable.carryProvisionalRows(
        chats,
        carriedStandIns,
      );
      if (publication !== null) {
        publishRecordSlice({ chatRecords: publication.chatRecords });
      }
    },

    retireProvisionalRecords(): void {
      if (isDisposed()) return;
      const publication = chatTable.retireProvisionalRows();
      if (publication !== null) {
        publishRecordSlice({ chatRecords: publication.chatRecords });
      }
    },

    carryPendingChatCreations(creations): void {
      if (isDisposed()) return;
      publishPendingCreationChange(() =>
        chatTable.carryPendingCreations(creations),
      );
    },

    clearPendingChatCreation(chatId): void {
      if (isDisposed()) return;
      publishPendingCreationChange(() =>
        chatTable.clearPendingCreation(chatId),
      );
    },

    expirePendingChatCreationForCloudRow(row): void {
      if (isDisposed()) return;
      publishPendingCreationChange(() =>
        chatTable.expirePendingCreationForCloudRow(row),
      );
    },

    republishRecordsForCurrentUser(): void {
      if (isDisposed()) return;
      const chats = chatTable.republishForCurrentUser();
      if (chats !== null) {
        publishRecordSlice({ chatRecords: chats.chatRecords });
      }
    },

    hasAttachmentBytes: (hash) =>
      doc.getMap("attachments").get(hash) instanceof Uint8Array,

    heldAttachmentHashes: () => heldAttachmentHashesNow(),

    readAttachmentBytes(hash, signal): Promise<Uint8Array | null> {
      if (signal.aborted) return Promise.resolve(null);
      const existing = doc.getMap("attachments").get(hash);
      if (existing instanceof Uint8Array) return Promise.resolve(existing);
      // Wait for the bytes to sync in. The waiter is registered so a replica
      // swap re-points it at the live doc; the caller's signal (fired on unmount
      // / when nothing still needs the image) tears it down. No fixed give-up,
      // so a slow cross-device sync still renders.
      return new Promise<Uint8Array | null>((resolve) => {
        const waiter: AttachmentReadWaiter = {
          hash,
          observedMap: null,
          onChange: () => {
            const bytes = waiter.observedMap?.get(hash);
            if (bytes instanceof Uint8Array) waiter.settle(bytes);
          },
          settle: (bytes: Uint8Array | null): void => {
            if (!attachmentReadWaiters.has(waiter)) return;
            attachmentReadWaiters.delete(waiter);
            waiter.observedMap?.unobserve(waiter.onChange);
            signal.removeEventListener("abort", onAbort);
            resolve(bytes);
          },
        };
        const onAbort = (): void => waiter.settle(null);
        signal.addEventListener("abort", onAbort);
        attachmentReadWaiters.add(waiter);
        bindAttachmentWaiter(waiter);
      });
    },

    beginRenameMutation,
    beginEpicTitleMutation,
    beginReparentMutation,
    stampWriteCommand,

    detach(): void {
      overlay.interruptWriteSend();
      overlay.dropLandedOnDetach();
      publishOccupiedWriteFields();
      projector.detach();
    },
  };

  return replica;
}
