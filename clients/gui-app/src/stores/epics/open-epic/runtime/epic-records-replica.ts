import { grantedRole } from "@traycer/protocol/common/permission-role";
import type { ConfirmedChatMutation } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
/**
 * The record plane: the root replica, the projector that reads it, the record
 * tables that union over it, and the local divergence the sync pill reports.
 *
 * Class `"records"` even though the `@1` line delivers it as CRDT bytes. What
 * the projector builds out of this doc is the artifact index, the chat and
 * terminal rows, the role claims and the epic header - server-arbitrated rows,
 * every one - and the doc is the transport for them on this line, not the
 * application state model. That distinction is what lets the same replica be
 * fed by `epic.state.subscribe` later without the projection layer noticing,
 * and what lets the root doc move off-thread (nothing binds it but the
 * projector).
 *
 * Composed from pieces that each moved here unchanged: the host-coverage doc,
 * the unsynced root queue, the two record tables, the metadata overlay's
 * retained state, and the dirty-watermark arithmetic. This file is the seam
 * that used to be a 3,600-line function body: it owns the ORDER those pieces
 * run in, which is the part that was previously recorded only in comments.
 */
import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import type { ChatRecordSummaryV11 } from "@traycer/protocol/host/epic/chat-records";
import type { RecordListRecencyPatch } from "@traycer/protocol/host/epic/record-list-revision";
import type { TuiAgentRecordSummaryV13 } from "@traycer/protocol/host/epic/tui-agent-records";
import type {
  ChatRecordDelta,
  TuiAgentRecordDelta,
} from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type {
  EarlyMetaEpic,
  SnapshotMetaEpic,
} from "@traycer/protocol/host/epic/snapshot-meta";
import type { EpicSubscribeClientSeedOffer } from "@traycer/protocol/host/epic/subscribe";
import type {
  ClassFreshness,
  CommandIdFactory,
  CommandRecord,
  ProjectionSink,
  Replica,
  ReplicaApplyOutcome,
  ReplicaResetCause,
  RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import {
  ARTIFACT_HEAD_FIELD,
  ARTIFACT_FILE_OBJECT_FIELD,
  buildDeletedEpicArtifact,
  epicArtifactSchema,
} from "@traycer/protocol/persistence/epic/artifacts";
import { createTypedMap } from "@traycer/protocol/utils/yjs-utils";
import { resolveReparentNode } from "@/lib/reparent-rules";
import {
  evaluateProjectedReparent,
  projectedReparentRejectionError,
} from "@/lib/reparent-projection-rules";
import {
  getArtifactEntry,
  getArtifactsMap,
  getChatEntry,
  getChatsMap,
  getDeletedArtifactsMap,
  getEpicMap,
  getTerminalAgentEntry,
  getTerminalAgentsMap,
  readArtifactKind,
  readMaybeBoolean,
  readMaybeNullableString,
  readMaybeNumber,
  readMaybeString,
} from "../projection-helpers";
import type { EpicDocRecordArms } from "../projection-helpers";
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
import type { EpicRootEvent, EpicOutboundRequest } from "./epic-runtime-events";
import type { EpicRecordsProjection } from "./epic-runtime-projection";
import { projectedSlicesView } from "./projection-delivery";
import {
  EMPTY_OCCUPIED_WRITE_FIELDS,
  writeFieldKey,
  type OccupiedWriteFields,
} from "../write-field-key";
import { createHostCoverage, type HostCoverage } from "./host-coverage";
import { createUnsyncedRootQueue } from "./unsynced-root-queue";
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
import { createTuiAgentRecordTable } from "./tui-agent-record-table";
import type { ProvisionalRecordPlane } from "./provisional-record-rows";
import {
  EMPTY_RECORD_STAND_INS,
  type ChatsSlice,
  type RecordStandIns,
  type TerminalAgentsSlice,
} from "../types";
import {
  createMetadataOverlayStore,
  type MetadataMutationSource,
  type MetadataOverlayStore,
} from "./metadata-overlay-store";
import {
  type DivergenceState,
  encodeDocStateVectorBase64,
  decodeBase64,
  isNonTrivialYUpdate,
  knownCleanDirtyState,
  resolveDirtyState,
} from "./dirty-watermark";
import type { EpicSessionFacts } from "./session-facts";
import { isWritablePermissionRole } from "./session-facts";
import { deriveClassFreshness } from "./plane-freshness";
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

export const EPIC_RECORDS_PLANE_ID = "epic-records";

const STREAM_ORIGIN = "stream";
/**
 * Origin tag for renderer-local Y.Doc mutations. Exported for test seeding
 * helpers that must route through the local-update path exactly like a real
 * user mutation.
 */
export const LOCAL_ORIGIN = "local";

export interface EpicRecordsReplicaSources {
  readonly epicId: string;
  readonly onRootDocChanged?: (updateBytes: number) => void;
  readonly onRootDocReplaced?: () => void;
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
   * Whether the doc is still a record SOURCE, per population.
   *
   * INJECTED rather than derived here, and a getter rather than a value, for
   * the two reasons `getCurrentUserId` is: the answer is settled by what the
   * host negotiated for `epic.listChatRecords` / `epic.listTuiAgents` and that
   * arrives on its own schedule, and reading the negotiated-manifest registry
   * from inside `runtime/` would put ambient main-thread module state on the
   * wrong side of the worker boundary. The composition root reads it; this
   * plane only asks. See `EpicDocRecordArms`.
   */
  readonly getDocArm: () => EpicDocRecordArms;
  readonly send: (request: EpicOutboundRequest) => void;
  /**
   * Whether any artifact room holds unsent or unacknowledged local state.
   *
   * The renderer-local `isDirty` this plane publishes is root divergence OR any
   * room's, so the composition crosses planes and the dependency has to be
   * declared. It is one class's answer (renderer-local divergence), not a blend
   * of classes.
   */
  readonly hasRoomDivergence: () => boolean;
  readonly isDisposed: () => boolean;
  readonly commandIdFactory: CommandIdFactory;
  readonly onCommandReconciled: (
    commandId: string,
    outcome: "echo" | "superseded",
    via: "authoritative-projection" | "landed-overlay-ttl",
  ) => void;
}

export interface EpicRecordsReplica extends Replica<
  EpicRootEvent,
  EpicRecordsProjection
> {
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

  // ── Snapshot sequencing (the runtime orders these against the other planes)
  /**
   * Apply the snapshot bytes and everything that must happen BEFORE the role is
   * adopted: merge into the replica and into host coverage, ship the reconcile
   * if the snapshot's own role permits it, and drop the unsynced queue those
   * bytes just subsumed. Returns the divergence the landing settles on, read
   * before the queue clear exactly as the closure read it.
   */
  ingestSnapshot(meta: SnapshotMetaEpic, update: Uint8Array): DivergenceState;
  /** Re-project and publish everything a landed snapshot settles here. */
  publishSnapshotLanded(
    meta: SnapshotMetaEpic,
    divergence: DivergenceState,
  ): void;
  /** The metadata-only frame's records half. */
  applyEarlyMeta(meta: EarlyMetaEpic): void;

  // ── Local writes ────────────────────────────────────────────────────────
  applyLocalUpdate(updateBytes: Uint8Array): void;
  sendAwareness(awarenessBytes: Uint8Array): void;
  /**
   * Drop the local dirty signal and every offline-buffered byte.
   *
   * Takes the room-plane clear as a callback rather than running before or
   * after it, because the divergence this publishes is root OR rooms: the rooms
   * have to be cleared between the queue drop and the recompute, exactly where
   * the closure had them.
   */
  discardUnsyncedEdits(clearRoomState: () => void): void;
  /** Drain the root queue once the transport and the role allow it. */
  flushPendingRootUpdates(): void;
  /** Re-send this client's own awareness state after a (re)connect. */
  emitCurrentAwareness(): void;
  /**
   * Fail-closed teardown of every local root write path, for the one event
   * that reaches it: access revoked entirely. Coverage goes with the queue -
   * a client with no role cannot claim the host holds anything for it.
   */
  clearLocalWritePaths(): void;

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
  /** Discard only the unsynced root queue and publish its new size. */
  clearUnsyncedQueue(): void;
  /** Rebuild host coverage empty, so no further seed offer is made. */
  resetCoverage(): void;
  /** What a fresh subscription cycle settles on this plane. */
  publishFreshCycle(): void;

  // ── Replica swap ────────────────────────────────────────────────────────
  /**
   * Throw the replica away and rebuild it empty, keeping the sink and every
   * consumer attached to it.
   */
  replaceReplica(): void;
  /** The reattach offer, read live at every wire subscribe. */
  readSeedOffer(): EpicSubscribeClientSeedOffer | null;

  // ── Record tables ───────────────────────────────────────────────────────
  applyChatRecords(
    records: readonly ChatRecordSummaryV11[],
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
  /** The terminal twin of {@link EpicRecordsReplica.markChatRecordListAuthoritative}. */
  markTuiAgentRecordListAuthoritative(): void;
  /**
   * The terminal twin of
   * {@link EpicRecordsReplica.markChatRecordListNotAuthoritative}, and through
   * the sink for the same reason.
   */
  markTuiAgentRecordListNotAuthoritative(): void;
  applyTuiAgentRecords(
    records: readonly TuiAgentRecordSummaryV13[],
    issuedAtSeq: number | null,
  ): void;
  /** The terminal twin of {@link EpicRecordsReplica.applyChatRecordTouches}. */
  applyTuiAgentRecordTouches(patches: readonly RecordListRecencyPatch[]): void;
  applyTuiAgentRecordDelta(delta: TuiAgentRecordDelta): void;
  peekTuiAgentIngestSeq(): number;
  beginPendingChatCreation(pending: PendingChatCreation): void;
  carryPendingChatCreations(creations: readonly RetainedChatCreation[]): void;
  /**
   * The creations the chat table holds open now, for a session swap. Read by
   * a bridge call, so the answer follows every command this replica applied
   * before it.
   */
  readPendingChatCreations(): readonly RetainedChatCreation[];
  /**
   * Holds the rows a session this one replaced in place was showing, in both
   * record tables, until each table's first list answer.
   */
  carryProvisionalRecords(
    chats: ChatsSlice,
    tuiAgents: TerminalAgentsSlice,
    standIns: RecordStandIns,
  ): void;
  /** Drops one table's provisional rows: its list read failed. */
  retireProvisionalRecords(plane: ProvisionalRecordPlane): void;
  clearPendingChatCreation(chatId: string): void;
  expirePendingChatCreationForCloudRow(row: PendingChatCreationCloudRow): void;
  republishRecordsForCurrentUser(): void;

  // ── Doc reads and writes ────────────────────────────────────────────────
  readArtifactRoomId(artifactId: string): string | null;
  readArtifactTitle(artifactId: string): string | null;
  hasAttachmentBytes(hash: string): boolean;
  /** Every hash this replica currently holds bytes for. */
  heldAttachmentHashes(): readonly string[];
  readAttachmentBytes(
    hash: string,
    signal: AbortSignal,
  ): Promise<Uint8Array | null>;
  renameArtifact(artifactId: string, nextTitle: string): boolean;
  deleteArtifact(artifactId: string): boolean;
  reparentArtifact(artifactId: string, newParentId: string | null): boolean;
  setEpicTitle(nextTitle: string): boolean;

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
  detach(keepFrozenProjection: boolean): void;
  /**
   * Bind the LANE head instead of the root `Y.Doc`, and feed it.
   *
   * The doc, host coverage, the unsynced queue and the attachment map all still
   * exist on this arm and are simply never fed - `epic.state.subscribe@1.0`
   * carries typed rows and no bytes. That is deliberate dead weight for one
   * landing rather than a second replica: everything ABOVE the raw populations
   * - the two record tables, the optimistic overlay, the projector's identity
   * reconcile, the change gates - is identical on both arms, and duplicating it
   * is how the two heads would start disagreeing about what a chat is. Phase 5
   * retires the doc with the legacy adapter.
   */
  attachLaneHead(): void;
  /**
   * The records lane's populations, as its replica last recomputed them.
   * Re-projects: the lane replica has already reconciled the rows, so a frame
   * that changed nothing has already been gated before it reaches here.
   */
  applyLaneState(slices: EpicLaneStateSlices): void;
  /**
   * The lane arm's lead state snapshot landed - see the implementation. The
   * `@1` counterpart is {@link EpicRecordsReplica.publishSnapshotLanded}, and
   * both reach one publish site.
   */
  publishLaneSnapshotLoaded(): void;
  /** Publish the first projection. Called once the sink's consumer is live. */
  start(): void;
  /** Logical count of root updates the transport has not carried yet. */
  unsyncedQueueSize(): number;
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
    getDocArm,
    send,
    hasRoomDivergence,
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
  /**
   * Which head the projector is bound to, so a replica replacement can rebind
   * the SAME one. `replaceReplica` used to end with `projector.attach(doc)`
   * unconditionally, which on the lane arm silently swapped the lane head for
   * the brand-new, forever-empty root doc: every later `applyLaneState`
   * re-projected from that doc, and a tab that went through one authority
   * replacement showed zero artifacts for the rest of its life (staging,
   * 2026-09-04: a host restart minted a new replica identity for one epic;
   * the tab's next lead was `authorityEpochChanged`, the rows landed in the
   * lane replica, and the projection never read them).
   */
  let attachedHead: "doc" | "lane" | null = null;
  const coverage: HostCoverage = createHostCoverage();
  const unsynced = createUnsyncedRootQueue();
  let observedAtMs: number | null = null;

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
      tuiAgentIngestSeq: tuiTable.ingestSeq(),
      chatSnapshotIncompleteSeq: chatTable.snapshotIncompleteSeq(),
      tuiAgentSnapshotIncompleteSeq: tuiTable.snapshotIncompleteSeq(),
      chatDeltaIncompleteSeq: chatTable.deltaIncompleteSeq(),
      tuiAgentDeltaIncompleteSeq: tuiTable.deltaIncompleteSeq(),
      holdsPendingChatCreations: chatTable.holdsPendingCreations(),
      recordStandIns: currentStandIns(),
    });
  }

  /** By reference while neither table's stand-ins moved. */
  function currentStandIns(): RecordStandIns {
    const chat = chatTable.standIns();
    const provisionalTuiAgentIds = tuiTable.provisionalIds();
    if (
      chat.pendingChatIds !== standIns.pendingChatIds ||
      chat.provisionalChatSourceHosts !== standIns.provisionalChatSourceHosts ||
      provisionalTuiAgentIds !== standIns.provisionalTuiAgentIds
    ) {
      standIns = {
        pendingChatIds: chat.pendingChatIds,
        provisionalChatSourceHosts: chat.provisionalChatSourceHosts,
        provisionalTuiAgentIds,
      };
    }
    return standIns;
  }

  /**
   * The renderer-local divergence the UI reads: root doc against host coverage,
   * OR any artifact room against its own host state vector.
   */
  function resolvePublicDirtyState(
    dirtyWatermarkStateVectorBase64: string | null,
    latestHostStateVectorBase64: string | null,
  ): DivergenceState {
    const rootDirtyState = resolveDirtyState(
      dirtyWatermarkStateVectorBase64,
      latestHostStateVectorBase64,
    );
    return {
      ...rootDirtyState,
      isDirty: rootDirtyState.isDirty || hasRoomDivergence(),
    };
  }

  function refreshDivergence(): void {
    const state = sink.read();
    const next = resolvePublicDirtyState(
      state.dirtyWatermarkStateVectorBase64,
      state.latestHostStateVectorBase64,
    );
    if (
      state.isDirty === next.isDirty &&
      state.dirtyWatermarkStateVectorBase64 ===
        next.dirtyWatermarkStateVectorBase64 &&
      state.latestHostStateVectorBase64 === next.latestHostStateVectorBase64
    ) {
      return;
    }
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

  const tuiTable = createTuiAgentRecordTable({
    getCurrentUserId,
    onBeforePublish: () => overlay.markRegistryBacked(),
  });

  const overlay: MetadataOverlayStore = createMetadataOverlayStore({
    environment,
    onRetainedStateChanged: (size) => sources.onRetainedOverlayChanged?.(size),
    republish: () => republishForOverlay(),
    isProjectorAttached: () => projector.isAttached(),
    hasFreshRootSnapshotForOpenCycle: () =>
      session.hasFreshRootSnapshotForOpenCycle(),
    recordPlaneServesNode: (nodeId) => {
      const currentUserId = getCurrentUserId();
      return (
        tuiTable.servesNodeToViewer(nodeId, currentUserId) ||
        chatTable.servesNodeToViewer(nodeId, currentUserId)
      );
    },
    isDisposed,
    onReconciled: onCommandReconciled,
  });

  const projector: EpicProjector = createEpicProjector({
    getCurrentUserId,
    getChatRecords: () => chatTable.current(),
    getTuiAgentRecords: () => tuiTable.current(),
    getDocArm,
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
    const chat = chatTable.retainedRowSize();
    const tui = tuiTable.retainedRowSize();
    return {
      rawBytes: chat.rawBytes + tui.rawBytes,
      estimatedHeapBytes: chat.estimatedHeapBytes + tui.estimatedHeapBytes,
    };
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

  /** The terminal twin of {@link chatRecordPatch}. */
  function tuiAgentRecordPatch(publication: {
    readonly tuiAgentRecords: EpicRecordsProjection["tuiAgentRecords"];
    readonly tuiAgentRetractions:
      | EpicRecordsProjection["tuiAgentRetractions"]
      | null;
  }): Partial<EpicRecordsProjection> {
    return publication.tuiAgentRetractions === null
      ? { tuiAgentRecords: publication.tuiAgentRecords }
      : {
          tuiAgentRecords: publication.tuiAgentRecords,
          tuiAgentRetractions: publication.tuiAgentRetractions,
        };
  }

  // ── Replica lifecycle ─────────────────────────────────────────────────────

  const handleDocUpdate = (updateBytes: Uint8Array, origin: unknown): void => {
    sources.onRootDocChanged?.(updateBytes.byteLength);
    if (origin === STREAM_ORIGIN) return;
    publish({
      isDirty: true,
      dirtyWatermarkStateVectorBase64: encodeDocStateVectorBase64(doc),
    });
    applyLocalUpdate(updateBytes);
  };

  const handleAwarenessUpdate = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ): void => {
    if (origin === "remote") return;
    const touched = changes.added
      .concat(changes.updated)
      .concat(changes.removed);
    if (touched.length === 0) return;
    sendAwareness(encodeAwarenessUpdate(awareness, touched));
  };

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
    doc.on("update", handleDocUpdate);
    awareness.on("update", handleAwarenessUpdate);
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
    replicaAwareness.off("update", handleAwarenessUpdate);
    replicaDoc.off("update", handleDocUpdate);
    replicaAwareness.destroy();
    replicaDoc.destroy();
  }

  bindCurrentReplica();

  // ── Local writes ──────────────────────────────────────────────────────────

  function applyLocalUpdate(updateBytes: Uint8Array): void {
    if (isDisposed()) return;
    if (!isWritablePermissionRole(session.writeGateRole())) return;
    // Gate on the renderer↔host transport, NOT the combined visible status.
    // When the host's cloud link drops the pill shows "reconnecting" but the
    // LOCAL transport stays open, and edits must keep flowing to the host: it
    // durably persists them (SQLite pending-update store) while offline and
    // replays them on restart. Queuing here instead strands them in memory and
    // loses them on restart - the pending-update-replay regression this guards.
    if (session.transportStatus() === "open") {
      send({ kind: "root-update", update: updateBytes });
      return;
    }
    unsynced.push(updateBytes);
    publish({ unsyncedQueueSize: unsynced.size() });
  }

  function sendAwareness(awarenessBytes: Uint8Array): void {
    if (isDisposed()) return;
    if (session.transportStatus() !== "open") return;
    send({ kind: "root-awareness", frame: awarenessBytes });
  }

  function emitCurrentAwareness(): void {
    if (awareness.getLocalState() === null) return;
    send({
      kind: "root-awareness",
      frame: encodeAwarenessUpdate(awareness, [doc.clientID]),
    });
  }

  function flushPendingRootUpdates(): void {
    if (unsynced.isEmpty()) return;
    if (!isWritablePermissionRole(session.writeGateRole())) {
      unsynced.clear();
      publish({ unsyncedQueueSize: 0 });
      return;
    }
    const pending = unsynced.take();
    publish({ unsyncedQueueSize: 0 });
    for (const updateBytes of pending) {
      send({ kind: "root-update", update: updateBytes });
    }
  }

  // ── Snapshot ──────────────────────────────────────────────────────────────

  function ingestSnapshot(
    meta: SnapshotMetaEpic,
    update: Uint8Array,
  ): DivergenceState {
    projector.ingest(() => {
      // The replica merges either way: a delta and a full snapshot are both
      // just updates to apply here, and `doc` is never rebuilt on this path. It
      // is host COVERAGE that has a rebuild-vs-merge decision, and it is the one
      // that would lose state if a delta reached the rebuild arm.
      Y.applyUpdate(doc, update, STREAM_ORIGIN);
      coverage.applyRootSeed(meta, update);
    });
    const reconcileUpdate = Y.encodeStateAsUpdate(
      doc,
      decodeBase64(meta.hostStateVectorBase64),
    );
    const divergence = resolvePublicDirtyState(
      sink.read().dirtyWatermarkStateVectorBase64,
      meta.hostStateVectorBase64,
    );
    // Only a writable role may push the reconcile delta back. A client the
    // host could not attribute a role to carries no legitimate offline edits,
    // and the delta vs `hostStateVectorBase64` can be non-trivial purely
    // because the host re-encoded its snapshot and state vector at different
    // instants on an actively-syncing room. Sending it unattributed hits the
    // host's guarded `applyCollabUpdate`, which refuses the mutate AND evicts
    // the warm slot - tearing the room down mid-open. Mirror the same gate as
    // `applyLocalUpdate`.
    if (
      isNonTrivialYUpdate(reconcileUpdate) &&
      isWritablePermissionRole(grantedRole(meta.permissionRole))
    ) {
      send({ kind: "root-update", update: reconcileUpdate });
    }
    unsynced.clear();
    return divergence;
  }

  /**
   * The ONE place `snapshotLoaded` becomes true, on either arm.
   *
   * Both arms land a lead snapshot and both must leave the UI's skeletons; what
   * differs is only what ELSE each knows at that moment, which is why the
   * difference is a parameter rather than a second function. Two publish sites
   * that must agree about the same flag is the drift shape this epic has
   * already paid for more than once - and it is how the lane arm shipped
   * without ever setting this at all.
   *
   * `snapshotLoaded` is written LAST so the caller's patch cannot displace it:
   * a caller passing this is landing a snapshot by definition.
   */
  function publishSnapshotLoaded(
    alsoPublish: Partial<EpicRecordsProjection>,
  ): void {
    sink.transact(() => {
      projector.projectFull();
      publish({ ...alsoPublish, snapshotLoaded: true });
    });
  }

  function publishSnapshotLanded(
    meta: SnapshotMetaEpic,
    divergence: DivergenceState,
  ): void {
    publishSnapshotLoaded({
      snapshotMeta: meta,
      ...divergence,
      unsyncedQueueSize: 0,
    });
  }

  /**
   * The lane arm's lead state snapshot.
   *
   * Carries no meta and no divergence, and that is a statement rather than a
   * gap: the lane's workspace context arrives on its own unary, and the
   * unsynced-queue divergence is a `@1` root-doc concept with no lane
   * counterpart. What it shares with `@1` is the only thing that gates the UI.
   *
   * Fired on the lead snapshot itself rather than off the slices, because
   * `onStateSlices` publishes only when the populations MOVED - and an epic
   * with no artifacts has a perfectly good lead snapshot that moves nothing.
   * Gating the loaded flag on movement would leave exactly the emptiest
   * sessions behind their skeletons forever.
   */
  function publishLaneSnapshotLoaded(): void {
    publishSnapshotLoaded({});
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

  // ── Doc mutations ─────────────────────────────────────────────────────────

  function canWriteDoc(): boolean {
    if (isDisposed()) return false;
    return isWritablePermissionRole(session.writeGateRole());
  }

  function renameArtifact(artifactId: string, nextTitle: string): boolean {
    const trimmed = nextTitle.trim();
    if (trimmed.length === 0) return false;
    if (!canWriteDoc()) return false;
    let mutated = false;
    doc.transact(() => {
      const artifact = getArtifactEntry(doc, artifactId);
      if (artifact !== null) {
        if (artifact.get("title") === trimmed) return;
        artifact.set("title", trimmed);
        artifact.set("updatedAt", environment.clock.now());
        mutated = true;
        return;
      }
      const chat = getChatEntry(doc, artifactId);
      if (chat !== null) {
        if (chat.get("title") === trimmed) return;
        chat.set("title", trimmed);
        chat.set("updatedAt", environment.clock.now());
        mutated = true;
        return;
      }
      const agent = getTerminalAgentEntry(doc, artifactId);
      if (agent !== null) {
        if (agent.get("title") === trimmed) return;
        agent.set("title", trimmed);
        agent.set("updatedAt", environment.clock.now());
        mutated = true;
      }
    }, LOCAL_ORIGIN);
    return mutated;
  }

  function pickParentId(
    results: ReadonlyArray<{
      readonly removed: boolean;
      readonly parentId: string | null;
    }>,
  ): string | null {
    for (const r of results) {
      if (r.removed) return r.parentId;
    }
    return null;
  }

  function deleteFromMap(
    map: Y.Map<unknown> | null,
    id: string,
  ): { readonly removed: boolean; readonly parentId: string | null } {
    if (map === null) return { removed: false, parentId: null };
    const entry = map.get(id);
    if (!(entry instanceof Y.Map)) return { removed: false, parentId: null };
    const pid = (entry as Y.Map<unknown>).get("parentId");
    map.delete(id);
    return { removed: true, parentId: typeof pid === "string" ? pid : null };
  }

  // A cancelled entry's tombstone records it as complete: an older host
  // refuses a tombstone whose status it does not know.
  function readTicketStatus(entry: Y.Map<unknown>): 0 | 1 | 2 {
    const value = entry.get("status");
    if (value === 1) return 1;
    if (value === 2 || value === 3) return 2;
    return 0;
  }

  // Record a `deletedArtifacts` tombstone for an artifact we're about to remove
  // optimistically. The host's `epic.deleteArtifact` RPC usually runs AFTER this
  // optimistic delete has already synced in and removed the live entry - taking
  // its `kind` with it - so without the tombstone the host can no longer drive
  // cloud-delete sync and the spec/ticket/review row orphans in the cloud DB.
  // Mirrors the tombstone the host writes in EpicArtifactStorage.delete();
  // recovered there by id. No-op for ids that aren't artifacts (chats/terminal
  // agents).
  function writeDeletedArtifactTombstone(
    artifactsMap: Y.Map<unknown>,
    artifactId: string,
  ): void {
    const entry = artifactsMap.get(artifactId);
    if (!(entry instanceof Y.Map)) return;
    const kind = readArtifactKind(entry);
    if (kind === null) return;
    // SEEDED rather than skipped when absent: an epic whose doc has never
    // carried a tombstone has no `deletedArtifacts` container, and returning
    // here dropped the tombstone for the very first delete in that epic - the
    // one case the cloud-delete sync above cannot recover from.
    let deletedArtifactsMap = getDeletedArtifactsMap(doc);
    if (deletedArtifactsMap === null) {
      deletedArtifactsMap = new Y.Map<unknown>();
      getEpicMap(doc).set("deletedArtifacts", deletedArtifactsMap);
    }
    // The FULL metadata record, not the four-field summary this used to write:
    // the version-history UI revives from a tombstone, so anything omitted here
    // is lost on restore rather than merely absent from the list.
    const relativePath: unknown = entry.get("relativePath");
    const base = {
      id: artifactId,
      layout:
        kind === "file" || entry.get("layout") === "file"
          ? ("file" as const)
          : ("folder" as const),
      relativePath,
      folderName: readMaybeString(entry, "folderName"),
      title: readMaybeString(entry, "title"),
      artifactRoomId: readMaybeString(entry, "artifactRoomId"),
      createdAt: readMaybeNumber(entry, "createdAt"),
      updatedAt: readMaybeNumber(entry, "updatedAt"),
      createdManually: readMaybeBoolean(entry, "createdManually"),
      parentId: readMaybeNullableString(entry, "parentId"),
    };
    const rawHead: unknown = entry.get(ARTIFACT_HEAD_FIELD);
    const rawObject: unknown = entry.get(ARTIFACT_FILE_OBJECT_FIELD);
    const head: unknown = rawHead instanceof Y.Map ? rawHead.toJSON() : rawHead;
    const object: unknown =
      rawObject instanceof Y.Map ? rawObject.toJSON() : rawObject;
    const artifact = epicArtifactSchema.parse({
      ...base,
      kind,
      head,
      object,
      ...(kind === "ticket" || kind === "story"
        ? {
            status: readTicketStatus(entry),
            assignee: readMaybeString(entry, "assignee"),
          }
        : {}),
    });
    const tombstone = buildDeletedEpicArtifact(
      artifact,
      new Date(environment.clock.now()).toISOString(),
    );
    deletedArtifactsMap.set(artifactId, createTypedMap(tombstone));
  }

  function deleteArtifact(artifactId: string): boolean {
    if (!canWriteDoc()) return false;
    let mutated = false;
    doc.transact(() => {
      const artifactsMap = getArtifactsMap(doc);
      const chatsMap = getChatsMap(doc);
      const terminalAgentsMap = getTerminalAgentsMap(doc);
      // Capture the tombstone before the removal below takes the entry's `kind`
      // with it, so the host can still cloud-delete the row.
      if (artifactsMap !== null) {
        writeDeletedArtifactTombstone(artifactsMap, artifactId);
      }
      const fromArtifacts = deleteFromMap(artifactsMap, artifactId);
      const fromChats = fromArtifacts.removed
        ? { removed: false, parentId: null }
        : deleteFromMap(chatsMap, artifactId);
      const fromAgents =
        fromArtifacts.removed || fromChats.removed
          ? { removed: false, parentId: null }
          : deleteFromMap(terminalAgentsMap, artifactId);
      const removed =
        fromArtifacts.removed || fromChats.removed || fromAgents.removed;
      if (!removed) return;
      mutated = true;
      const targetParentId = pickParentId([
        fromArtifacts,
        fromChats,
        fromAgents,
      ]);
      // Re-parent direct children onto the deleted node's parent so the subtree
      // doesn't get orphaned.
      const reparent = (map: Y.Map<unknown>): void => {
        for (const [, entry] of map.entries()) {
          if (!(entry instanceof Y.Map)) continue;
          const child = entry as Y.Map<unknown>;
          if (child.get("parentId") !== artifactId) continue;
          child.set("parentId", targetParentId);
        }
      };
      // Artifact descendants must keep their parent links during the optimistic
      // window. If the host receives this local removal before the
      // `epic.deleteArtifact` RPC runs, subtree deletion still discovers
      // descendants by scanning `parentId`.
      if (!fromArtifacts.removed && artifactsMap !== null) {
        reparent(artifactsMap);
      }
      if (chatsMap !== null) reparent(chatsMap);
      if (terminalAgentsMap !== null) reparent(terminalAgentsMap);
    }, LOCAL_ORIGIN);
    return mutated;
  }

  function reparentArtifact(
    artifactId: string,
    newParentId: string | null,
  ): boolean {
    if (!canWriteDoc()) return false;
    // VALIDATE AGAINST THE PROJECTION, WRITE TO THE DOC. The two are no longer
    // the same surface and have not been since chats-off-YJS: a registry-backed
    // chat or terminal agent has NO doc entry, so the doc evaluator answers
    // `missing-node` for a row the user is plainly dragging. That is not a
    // hypothetical - it rejected every drop onto a record-backed parent, and the
    // rejection THREW, which is how one ordinary drag came to wedge the whole
    // DnD session (4.3a).
    //
    // The projected tree is the union the sidebar renders, so it is the only
    // surface that can judge a drop for every node the user can grab. Cycle
    // detection improves for free: the walk now crosses the doc and record arms,
    // which the doc-only walk could not see.
    //
    // Read before the transaction, deliberately. The tree is projector output,
    // and the projector runs on the doc observer - reading it INSIDE
    // `doc.transact` would still return the pre-write projection, but only by
    // accident of when observers fire. Reading it here says what we mean, and
    // nothing can mutate between these two synchronous statements.
    const tree = sink.read().tree;
    const evaluation = evaluateProjectedReparent(tree, artifactId, newParentId);
    if (!evaluation.ok) {
      if (evaluation.reason === "same-parent") return false; // no-op
      throw projectedReparentRejectionError(
        tree,
        evaluation.reason,
        artifactId,
        newParentId,
      );
    }
    // The projection said yes; now find something to write to. A node with no
    // doc entry is registry-backed, and its parent pointer lives on the host
    // record - `epic.reparentChat` owns that move, and the caller routes it
    // there instead. Returning false rather than throwing is the honest answer:
    // nothing is wrong, there is simply no local write to make.
    const target = resolveReparentNode(doc, artifactId);
    if (target === null) return false;
    let mutated = false;
    doc.transact(() => {
      target.entry.set("parentId", newParentId);
      target.entry.set("updatedAt", environment.clock.now());
      mutated = true;
    }, LOCAL_ORIGIN);
    return mutated;
  }

  function setEpicTitle(nextTitle: string): boolean {
    if (isDisposed()) return false;
    const trimmed = nextTitle.trim();
    if (trimmed.length === 0) return false;
    let mutated = false;
    doc.transact(() => {
      const epic = getEpicMap(doc);
      if (epic.get("title") === trimmed) return;
      epic.set("title", trimmed);
      mutated = true;
    }, LOCAL_ORIGIN);
    return mutated;
  }

  /**
   * The pool's records lane owns the pre-overlay metadata. Keep its last
   * authoritative rows available to capture a gesture during reconnect.
   */
  function readAdoptionRawState(): EpicWriteAdoptionRawState | null {
    if (isDisposed() || attachedHead !== "lane") return null;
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
      !isWritablePermissionRole(session.permissionRole())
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
      !isWritablePermissionRole(session.permissionRole())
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
    for (const byId of [
      slices.artifacts.byId,
      slices.chats.byId,
      slices.tuiAgents.byId,
    ]) {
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
    planeId: EPIC_RECORDS_PLANE_ID,
    dataClass: "records",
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

    apply(event: EpicRootEvent): ReplicaApplyOutcome {
      if (isDisposed()) return { kind: "ignored", reason: "disposed" };
      observedAtMs = environment.clock.now();
      switch (event.kind) {
        case "root-snapshot": {
          // The cross-plane sequencing (role adoption, control's snapshot
          // fields, the lost-role room teardown) belongs to the runtime;
          // this arm is what the seam's `apply` can honestly do alone.
          const divergence = ingestSnapshot(event.meta, event.update);
          publishSnapshotLanded(event.meta, divergence);
          break;
        }
        case "root-update": {
          Y.applyUpdate(doc, event.update, STREAM_ORIGIN);
          coverage.applyUpdate(event.update);
          // Skip the expensive state-vector encode on the steady-stream
          // clean-to-clean case: with no dirty watermark, the coverage check is
          // trivially satisfied and `latestHostStateVectorBase64` would only be
          // consulted after the next local edit, at which point this path
          // recomputes it.
          if (sink.read().dirtyWatermarkStateVectorBase64 === null) break;
          const latestHostStateVectorBase64 = coverage.stateVectorBase64();
          publish(
            resolvePublicDirtyState(
              sink.read().dirtyWatermarkStateVectorBase64,
              latestHostStateVectorBase64,
            ),
          );
          break;
        }
        case "root-awareness":
          applyAwarenessUpdate(awareness, event.frame, "remote");
          break;
      }
      // The `@1` root lane carries a Yjs state vector, not a lane position.
      return { kind: "applied", cursor: null };
    },

    project(): void {
      projector.projectFull();
    },

    watermark: () => null,

    freshness(): ClassFreshness {
      return deriveClassFreshness({
        planeId: EPIC_RECORDS_PLANE_ID,
        dataClass: "records",
        session,
        observedAtMs,
      });
    },

    reset(_cause: ReplicaResetCause): void {
      replica.replaceReplica();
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
      coverage.destroy();
    },

    ingestSnapshot,
    publishSnapshotLanded,
    publishLaneSnapshotLoaded,
    applyEarlyMeta,
    applyLocalUpdate,
    sendAwareness,
    flushPendingRootUpdates,
    emitCurrentAwareness,
    refreshDivergence,

    publishDivergence(): void {
      const state = sink.read();
      publish(
        resolvePublicDirtyState(
          state.dirtyWatermarkStateVectorBase64,
          state.latestHostStateVectorBase64,
        ),
      );
    },

    clearUnsyncedQueue(): void {
      unsynced.clear();
    },

    resetCoverage(): void {
      coverage.replace(null);
    },

    publishFreshCycle(): void {
      publish({
        snapshotLoaded: false,
        unsyncedQueueSize: 0,
        ...knownCleanDirtyState(),
      });
    },

    discardUnsyncedEdits(clearRoomState: () => void): void {
      if (unsynced.isEmpty() && !sink.read().isDirty) return;
      unsynced.clear();
      clearRoomState();
      publish({
        unsyncedQueueSize: 0,
        ...resolvePublicDirtyState(
          null,
          sink.read().latestHostStateVectorBase64,
        ),
      });
    },

    clearLocalWritePaths(): void {
      overlay.interruptWriteSend();
      overlay.invalidateDeleteAssociations();
      unsynced.clear();
      // Access revoked. A client with no role cannot claim the host holds
      // anything for it, so coverage goes and divergence is asserted clean
      // rather than recomputed against a doc nothing will reconcile.
      coverage.replace(null);
      publish({ unsyncedQueueSize: 0, ...knownCleanDirtyState() });
    },

    replaceReplica(): void {
      overlay.interruptWriteSend();
      const localAwarenessState = awareness.getLocalState();
      const previousDoc = doc;
      const previousAwareness = awareness;
      projector.detach();
      doc = new Y.Doc();
      awareness = new Awareness(doc);
      bindCurrentReplica();
      if (localAwarenessState !== null) {
        awareness.setLocalState(localAwarenessState);
      }
      destroyReplica(previousDoc, previousAwareness);
      sources.onRootDocReplaced?.();
      if (attachedHead === "lane") {
        // The lane populations are part of what is being replaced: the arm's
        // own reset republishes them empty a step later, but this replica must
        // not depend on that ordering to stop serving the old rows.
        laneSlices = EMPTY_LANE_STATE_SLICES;
        attachLaneSources();
        return;
      }
      projector.attach(doc, projectorSink);
    },

    readSeedOffer: () => coverage.readSeedOffer(),

    attachLaneHead(): void {
      attachedHead = "lane";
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

    markTuiAgentRecordListNotAuthoritative(): void {
      if (isDisposed() || !sink.read().tuiAgentRecordListAuthoritative) return;
      publish({ tuiAgentRecordListAuthoritative: false });
    },

    markTuiAgentRecordListAuthoritative(): void {
      if (isDisposed() || sink.read().tuiAgentRecordListAuthoritative) return;
      publish({ tuiAgentRecordListAuthoritative: true });
    },

    applyTuiAgentRecords(records, issuedAtSeq): void {
      if (isDisposed()) return;
      publishRecordApply(
        tuiTable,
        () => tuiTable.applyRecords(records, issuedAtSeq),
        tuiAgentRecordPatch,
      );
    },

    applyTuiAgentRecordTouches(patches): void {
      if (isDisposed()) return;
      publishRecordApply(
        tuiTable,
        () => tuiTable.applyTouches(patches),
        (publication) => ({ tuiAgentRecords: publication.tuiAgentRecords }),
      );
    },

    applyTuiAgentRecordDelta(delta): void {
      if (isDisposed()) return;
      publishRecordApply(
        tuiTable,
        () => tuiTable.applyDelta(delta),
        tuiAgentRecordPatch,
      );
    },

    peekTuiAgentIngestSeq: () => tuiTable.ingestSeq(),

    beginPendingChatCreation(pending): void {
      if (isDisposed()) return;
      publishPendingCreationChange(() =>
        chatTable.beginPendingCreation(pending),
      );
    },

    readPendingChatCreations: () => chatTable.retainedCreations(),

    carryProvisionalRecords(chats, tuiAgents, carriedStandIns): void {
      if (isDisposed()) return;
      const chatPublication = chatTable.carryProvisionalRows(
        chats,
        carriedStandIns,
      );
      if (chatPublication !== null) {
        publishRecordSlice({ chatRecords: chatPublication.chatRecords });
      }
      const tuiPublication = tuiTable.carryProvisionalRows(tuiAgents);
      if (tuiPublication !== null) {
        publishRecordSlice({ tuiAgentRecords: tuiPublication.tuiAgentRecords });
      }
    },

    retireProvisionalRecords(plane): void {
      if (isDisposed()) return;
      if (plane === "chats") {
        const publication = chatTable.retireProvisionalRows();
        if (publication !== null) {
          publishRecordSlice({ chatRecords: publication.chatRecords });
        }
        return;
      }
      const publication = tuiTable.retireProvisionalRows();
      if (publication !== null) {
        publishRecordSlice({ tuiAgentRecords: publication.tuiAgentRecords });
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
      const agents = tuiTable.republishForCurrentUser();
      if (agents !== null) {
        publishRecordSlice({ tuiAgentRecords: agents.tuiAgentRecords });
      }
    },

    readArtifactRoomId(artifactId): string | null {
      const entry = getArtifactEntry(doc, artifactId);
      if (entry === null) return null;
      const v = entry.get("artifactRoomId");
      return typeof v === "string" && v.length > 0 ? v : null;
    },

    readArtifactTitle(artifactId): string | null {
      const artifact = getArtifactEntry(doc, artifactId);
      if (artifact !== null) {
        const title = artifact.get("title");
        if (typeof title === "string") return title;
      }
      const chat = getChatEntry(doc, artifactId);
      if (chat !== null) {
        const title = chat.get("title");
        if (typeof title === "string") return title;
      }
      const agent = getTerminalAgentEntry(doc, artifactId);
      if (agent !== null) {
        const title = agent.get("title");
        if (typeof title === "string") return title;
      }
      return null;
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

    renameArtifact,
    deleteArtifact,
    reparentArtifact,
    setEpicTitle,
    beginRenameMutation,
    beginEpicTitleMutation,
    beginReparentMutation,
    stampWriteCommand,

    detach(keepFrozenProjection): void {
      overlay.interruptWriteSend();
      overlay.dropLandedOnDetach();
      publishOccupiedWriteFields();
      // A size refusal freezes the task lanes while a unary write can still
      // settle. Keep projecting its rollback against the last confirmed rows.
      if (!keepFrozenProjection) projector.detach();
    },

    start(): void {
      // Wired last so the initial full projection runs after the consumer is
      // fully constructed - otherwise the publication from `attach` would race
      // with the persist middleware's hydration write.
      attachedHead = "doc";
      laneSlices = EMPTY_LANE_STATE_SLICES;
      sink.transact(() => {
        publishLaneCommentThreads();
        projector.attach(doc, projectorSink);
      });
    },

    unsyncedQueueSize: () => unsynced.size(),
  };

  return replica;
}
