import { taskArtifactModeUsesIndex } from "@/stores/epics/open-epic/artifact-record";
import type { BodyOwnerCoverage } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { STATE_STREAM_VERSION_UNAVAILABLE } from "@traycer/protocol/host-transport/remote/stream-codec";
import type {
  ArtifactBodyCarryManifest,
  ArtifactBodyReplaySource,
  ArtifactPublishedSeqDemand,
  BodyCutCoverage,
  BodyOffered,
  BodyPlacedRefused,
  ArtifactBodyTakeoverSeed,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type {
  RuntimeWorkerCallRequest,
  RuntimeWorkerCallResponse,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  grantedRole,
  type GrantedPermissionRole,
} from "@traycer/protocol/common/permission-role";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  ConfirmedChatMutation,
  UnlistedChatRows,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
/**
 * Coordinates the task's status, record and requested artifact-body lanes.
 * Publish their coupled transitions in one delivery batch so a renderer
 * cannot observe new permissions with the previous record or body authority.
 */
import * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { RecordListRecencyPatch } from "@traycer/protocol/host/epic/record-list-revision";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type {
  CommandIdFactory,
  CommandQueue,
  CommandRecord,
  CommandResolution,
  ReplicaReplacementReason,
  ReplicaResetCause,
  ReplicaTransitionToken,
  RuntimeEnvironment,
  SendOutcome,
} from "@traycer-clients/shared/replica-runtime";
import {
  authorityEpochTransition,
  createCommandQueue,
  createTransactionalProjectionSink,
} from "@traycer-clients/shared/replica-runtime";
import { jsonByteLength } from "@/stores/replica-memory/json-bytes";
import type { RetainedValueSize } from "@/stores/replica-memory/retained-value-size";
import type { HotDocBudgetSink } from "@/stores/replica-memory/hot-doc-budget";
import type { EpicRuntimeAccountingPort } from "./epic-runtime-accounting-port";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import type {
  ChatsSlice,
  EpicArtifactRoomAvailability,
  RecordStandIns,
} from "../types";
import type {
  PendingChatCreation,
  PendingChatCreationCloudRow,
  RetainedChatCreation,
} from "../pending-chat-creations";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type {
  FatalErrorDetails,
  IncompatibleMethodDetails,
} from "@traycer/protocol/framework/ws-protocol";
import { buildIncompatibleReason } from "@traycer/protocol/framework/compat-helpers";
import type { RetryChatMigrationResponse } from "@traycer/protocol/host/epic/lane-unaries";
import type {
  EpicControlEvent,
  EpicOutboundRequest,
} from "./epic-runtime-events";
import type {
  ArtifactRecordMode,
  EpicControlProjection,
  EpicRecordsProjection,
  EpicRoomsProjection,
  PoolReplacementWriteEvidence,
  PoolTaskUnserved,
} from "./epic-runtime-projection";
import {
  EMPTY_RECORDS_PROJECTION,
  EMPTY_ROOMS_PROJECTION,
  INITIAL_CONTROL_PROJECTION,
} from "./epic-runtime-projection";
import { reloadKeepsTask } from "@/stores/epics/open-epic/task-reload";
import type { EpicRuntimeDelivery } from "./projection-delivery";
import type {
  Admission,
  AttachmentId,
  LanePinEvidence,
  OwedSource,
  RuntimeWriteAdoptionRequest,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type {
  ConfirmedStructuralWrite,
  DependentAdoptionProof,
  EpicWriteAdoptionProof,
  StructuralAdoptionBaseline,
  StructuralWriteIntent,
} from "./epic-write-adoption-baseline";
import { readEpicWriteAdoptionPrefix } from "./epic-write-adoption-prefix";
import { deliverInto } from "./projection-delivery";
import {
  createArtifactBodyTier,
  type ArtifactBodyColdSettlement,
  type ArtifactBodyColdState,
} from "./artifact-body-tier";
import { createEpicRecordsReplica } from "./epic-records-replica";
import { createEpicBodiesReplica } from "./epic-bodies-replica";
import { createEpicControlReplica } from "./epic-control-replica";
import type {
  ArtifactStreamClientFactory,
  EpicStateStreamClientFactory,
  EpicStatusStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import { createEpicLaneArm } from "./epic-lane-arm";
import { EPIC_LANE_METHODS } from "@traycer-clients/shared/epic-lanes";
import type {
  EpicAdapterArm,
  EpicMethodSupportReader,
} from "./epic-adapter-selection";
import {
  carriedLaneAdmission,
  classifyEpicWriteCommandFailure,
  epicWriteCommandOwesWork,
  isLaneWriteIntent,
  laneWriteTarget,
  laneWriteTouches,
  setsSameLaneField,
  withConfirmed,
  writeMayHaveRun,
  attemptDidNotRun,
  REFUSED_RETRY_IN_DOUBT,
  UNCONFIRMED_WRITE_EXPIRY,
  EpicWriteCommandTransportUnavailableError,
  RelayedWriteCommandFailureError,
  type EpicWriteCommandIntent,
  type EpicWriteCommandSender,
  type LaneWriteAdmission,
} from "./epic-write-command";
import { createLaneWriteOutcomes } from "./lane-write-outcomes";

export interface EpicReplicaRuntimeOptions {
  readonly epicId: string;
  /**
   * No `hostId`. 4e moved holder-id composition into the accounting port, and
   * that was this option's only remaining reader - the write path takes the
   * host it actually attempted from `writeCommandSender.currentHostId()`,
   * which is a live read rather than a construction-time capture.
   */
  readonly environment: RuntimeEnvironment;
  /**
   * Where the planes publish. Supplied by the consumer because delivery is a
   * consumer concern - a zustand `setState` today, a `postMessage` once the
   * runtime is in a worker.
   */
  readonly delivery: EpicRuntimeDelivery;
  readonly onBodyCutCoverage?: (coverage: BodyCutCoverage) => void;
  readonly onBodyOffered?: (offered: BodyOffered) => void;
  readonly onPlacedRefused?: (refused: BodyPlacedRefused) => void;
  /**
   * Where this runtime's bytes are reported.
   *
   * Supplied, never reached for. The accountant is a module-scoped singleton
   * whose app-wideness comes from MODULE IDENTITY, so a worker that imported
   * it would silently keep a second copy of the books — invisible in-process,
   * where there is only ever one. Taking the port as an option is what moves
   * that import onto main's graph and off this file's; the worker-graph
   * ratchet is what keeps it there.
   */
  readonly accounting: EpicRuntimeAccountingPort;
  /**
   * The signed-in user's id, read live. The runtime never imports the auth
   * store; identity arrives from the UI side of the seam.
   */
  readonly getCurrentUserId: () => string | null;
  /**
   * Invoked when the host closes the epic stream with an `UNAUTHORIZED` fatal
   * error. Production wires this to `AuthService.revalidateCurrentContext()`.
   * May be `null` in tests that do not exercise the auth-recovery path.
   */
  readonly onAuthError: (() => void) | null;
  readonly commandIdFactory: CommandIdFactory;
  readonly writeCommandSender: EpicWriteCommandSender;
  readonly laneSelection: EpicLaneSelectionSources;
}

/** Streams and unaries used by a task session. */
export interface EpicLaneSelectionSources {
  /**
   * Negotiated support on the current connection. Unknown support during
   * reconnect can hold installed lanes while the new handshake settles.
   */
  readonly support: EpicMethodSupportReader;
  /** Notified whenever any method's support changes. Returns an unsubscribe. */
  readonly subscribeSupport: (listener: () => void) => () => void;
  readonly taskSelectedState?: (() => boolean) | undefined;
  readonly stateStreamClientFactory: EpicStateStreamClientFactory;
  readonly statusStreamClientFactory: EpicStatusStreamClientFactory;
  /**
   * One body lane per artifact whose body is being shown. Over the SAME
   * session transport as the other two - the session owns one durable socket
   * and every lane is a method on it, so a per-tile body does not dial.
   */
  readonly artifactStreamClientFactory: ArtifactStreamClientFactory;
  /** Workspace context and migration retry on this task's requester. */
  readonly unaries: EpicLaneUnaries;
}

/**
 * `epic.getWorkspaceContext@1.0` and `epic.retryMigration@1.0`, as this runtime
 * consumes them.
 *
 * Injected, never dialled here, for the same reason `writeCommandSender` is:
 * these are UNARIES, they ride the main thread's requester, and the requester
 * reaches a module-scoped process-wide `RemoteSession` cache that must not be
 * copied into a worker. What crosses is `main/lane-unary`; see `MainCallMap`.
 *
 * No `epicId` parameter on either. The session owns it, so a caller that could
 * name an epic is a caller that could name the wrong one.
 */
export interface EpicLaneUnaries {
  /**
   * The workspace context - repos, workspaces, repo mapping, resolved folders,
   * `epicLight`, permission role. Exactly `earlyMeta`'s payload.
   *
   * REJECTS rather than answering `null` on failure, because the refresh policy
   * distinguishes a failed read (retried on the next trigger, and possibly a
   * host that does not serve the method) from a delivered one, and a nullable
   * answer would collapse them.
   */
  getWorkspaceContext(): Promise<EarlyMetaEpic>;
  /**
   * Re-run a failed major migration. Resolves when the host ACCEPTED the retry;
   * progress arrives on the status lane, not here.
   *
   * A refusal is a rejection - the contract's two refusals (no write access, no
   * failed migration to retry) are typed RPC errors, and a boolean would
   * collapse them into one indistinguishable "no".
   */
  retryMigration(): Promise<void>;
  /**
   * The chat migration's Try again (`epic.retryChatMigration@1.0`). Resolves
   * with the host's answer, a started or joined run or a typed refusal; the
   * run's result arrives on the status lane, not here. Rejects when the call
   * failed, including on a host that does not serve the method.
   */
  retryChatMigration(): Promise<RetryChatMigrationResponse>;
}

export interface EpicReplicaRuntime {
  artifactRecordMode(): ArtifactRecordMode | null;

  /** Attach the projector and open the stream. Called once, after the consumer is live. */
  start(): void;

  // ── Local writes ────────────────────────────────────────────────────────
  discardUnsyncedEdits(): void;
  requestFreshSnapshot(hostChanged: boolean): void;
  refreshArtifactMembership(): Promise<boolean>;
  retryMigration(): void;
  /**
   * Ask the status lane's host to run the chat migration again. Pending until
   * the host answers, whatever it answers; the row changes only when the
   * status lane's result does.
   */
  retryChatMigration(): void;
  enqueueWriteCommand(
    intent: EpicWriteCommandIntent,
  ): CommandRecord<EpicWriteCommandIntent> | null;
  adoptReplacementWrites(request: RuntimeWriteAdoptionRequest): boolean;
  retryWriteCommand(commandId: string): void;
  discardWriteCommand(commandId: string): void;
  /** The index lane's pin answers for this device's lane writes, from main. */
  observeLanePins(evidence: LanePinEvidence): void;

  // ── Record channels ─────────────────────────────────────────────────────
  applyChatRecords(
    records: readonly CompatibleChatRecordSummary[],
    issuedAtSeq: number | null,
  ): void;
  /**
   * The `unchanged` arm's recency patches - see
   * {@link EpicRecordsReplica.applyChatRecordTouches}.
   */
  applyChatRecordTouches(patches: readonly RecordListRecencyPatch[]): void;
  peekChatIngestSeq(): number;
  markChatRecordListAuthoritative(): void;
  noteChatRecordListCycle(statusCycle: number): void;
  /** Withdraw the record list's authority for a new viewer. */
  markChatRecordListNotAuthoritative(): void;
  applyChatRecordDeltas(deltas: readonly ChatRecordDelta[]): void;
  applyConfirmedChatMutation(mutation: ConfirmedChatMutation): void;
  applyUnlistedChatRows(change: UnlistedChatRows): void;
  republishRecordsForCurrentUser(): void;
  /**
   * Re-run the projection because the VIEWER changed, not because the doc did.
   *
   * The projector's owner-visibility filter reads the signed-in id at
   * projection time, so a user switch changes the projection even when neither
   * the doc nor the record tables moved - and the record tables' own change
   * gates would correctly report "nothing new" and publish nothing.
   *
   * A no-op while the projector is detached. That is a deliberate difference
   * from the closure, which wrote `projectFull()`'s return value into the store
   * unconditionally at this one call site while guarding it everywhere else -
   * so a user switch on a RETAINED handle would have blanked every projected
   * slice, contradicting the retention contract that its display freezes.
   */
  reprojectForViewerChange(): void;
  beginPendingChatCreation(pending: PendingChatCreation): void;
  carryPendingChatCreations(creations: readonly RetainedChatCreation[]): void;
  readPendingChatCreations(): readonly RetainedChatCreation[];
  carryProvisionalRecords(chats: ChatsSlice, standIns: RecordStandIns): void;
  retireProvisionalRecords(): void;
  clearPendingChatCreation(chatId: string): void;
  expirePendingChatCreationForCloudRow(row: PendingChatCreationCloudRow): void;

  // ── Doc mutations and the optimistic overlay ────────────────────────────
  beginRenameMutation(nodeId: string, nextTitle: string): string | null;
  beginEpicTitleMutation(nextTitle: string): string | null;
  beginReparentMutation(
    nodeId: string,
    newParentId: string | null,
  ): string | null;
  retirePendingMutation(
    requestId: string,
    outcome: "landed" | "failed",
  ): boolean;
  isLatestRenameStamp(nodeId: string, requestId: string): boolean;

  // ── Live-Y escape hatches ───────────────────────────────────────────────
  getArtifactFragment(artifactId: string): Y.XmlFragment | null;
  getArtifactBodyAwareness(artifactId: string): Awareness | null;
  getArtifactBodyAvailability(artifactId: string): EpicArtifactRoomAvailability;
  /**
   * The key the artifact-body tier holds this artifact's live `Y.Doc` under, or
   * `null` when there is none.
   *
   * Deliberately NOT "the room id" any more, though that is what it returns on
   * the `@1` arm. The two arms disagree about what a body's doc IS: `@1` serves
   * an artifact ROOM whose doc carries one
   * `artifactBodyFragmentName(artifactId)` fragment per artifact assigned to it,
   * while `artifact.subscribe` serves ONE artifact's body as its own doc and has
   * no rooms at all. The tier does not care - its keys are opaque strings - so
   * the only thing that differs is what to key by, and this is that one fact.
   *
   * Callers use it for exactly one thing: re-taking a body lease when the doc
   * behind an artifact changes identity. An artifact reassigned between two
   * already-`ready` rooms produces no availability transition, so keying that on
   * availability alone would strand the lease on the stale doc.
   */
  getArtifactBodyDocKey(artifactId: string): string | null;
  getArtifactBodyAttachment(docKey: string): AttachmentId | null;
  noteOfferedArtifactBodyAttachment(
    docKey: string,
    attachment: AttachmentId,
  ): void;
  getArtifactBodyWriteEpoch(): number;
  readArtifactBodyOwedSources(docKey: string): readonly OwedSource[];
  admitArtifactBodyUpdate(
    input: RuntimeWorkerCallRequest<"body/update">,
  ): Admission["kind"];
  /**
   * The cold bytes for a body doc, or `null` when the tier does not hold it.
   *
   * The runtime's face on the tier's own arithmetic. `null` is NOT empty
   * bytes: a zero-length update applies cleanly and yields an empty document.
   */
  encodeArtifactBodyColdState(docKey: string): ArtifactBodyColdState | null;
  /** The position the server named for the copy held now. */
  artifactBodyPublishedSeq(docKey: string): number | undefined;
  /**
   * Observe a materialized body doc; returns the detach.
   *
   * The tier has no per-room change callback (only `onDivergenceChanged`), so
   * this is a direct observation of the replica's doc. A no-op detach when the
   * room is not materialized - there is nothing to watch, and answering with a
   * detach anyway keeps the caller's lifetime bookkeeping total.
   */
  observeArtifactBodyDoc(
    docKey: string,
    onUpdate: (update: Uint8Array) => void,
  ): () => void;
  /**
   * A local presence frame from the main-thread editor, on its way out.
   *
   * Not `applyArtifactRoomAwareness`, and the difference is invisible at a
   * call site: that one is the INBOUND path and stamps the room's remote
   * origin, which is exactly the origin the room's own update handler skips.
   * A local frame sent through it would be applied, would notify local
   * observers, and would never reach the wire - with no error anywhere,
   * because the guard doing the dropping is working as designed.
   *
   * `localClientId` is the main-side `Awareness.clientID`; the room needs it
   * to keep telling its own presence apart from a collaborator's, which is a
   * materialisation pin rather than a cosmetic distinction.
   */
  sendArtifactBodyAwareness(
    docKey: string,
    frame: Uint8Array,
    localClientId: number,
    docGuid: string | null,
  ): void;
  /**
   * Is this body pinned by tier state? See the tier member - the lease arm is
   * excluded, because the caller asking is the one releasing.
   */
  isArtifactBodyPinned(docKey: string): boolean;
  /** This body's known remote peers, to ride the materialize. See the tier. */
  encodeArtifactBodyPeerAwareness(docKey: string): readonly Uint8Array[];
  /**
   * Observe a materialized body's presence; returns the detach.
   *
   * The inbound counterpart: remote peers land in the room's `Awareness`, and
   * the editor rendering them is on the other thread. No-op detach when the
   * room is not materialized, matching {@link observeArtifactBodyDoc}.
   */
  observeArtifactBodyAwareness(
    docKey: string,
    onFrame: (frame: Uint8Array) => void,
  ): () => void;
  /**
   * Take a body doc's encoded state back. Refuses a moved identity rather than
   * splicing two histories - see `ArtifactBodyColdSettlement`.
   */
  settleArtifactBodyColdState(
    docKey: string,
    update: Uint8Array,
    expectedDocGuid: string,
  ): ArtifactBodyColdSettlement;
  /** A local body edit on its way to the lane. The lane's own verdict. */
  sendArtifactBodyUpdate(
    input: RuntimeWorkerCallRequest<"body/update">,
  ): SendOutcome;
  acceptArtifactBodyCarry(
    input: RuntimeWorkerCallRequest<"body/accept-carry">,
    isCurrentTarget: () => boolean,
  ): Promise<boolean>;
  cancelArtifactBodyCarryAvailability(docKey: string): void;
  readArtifactBodyTakeoverSeed(
    input: RuntimeWorkerCallRequest<"body/takeover-seed">,
  ): Promise<ArtifactBodyTakeoverSeed | null>;
  readArtifactBodySessionRecords(
    input: RuntimeWorkerCallRequest<"body/session-records">,
  ): Promise<RuntimeWorkerCallResponse<"body/session-records">>;
  readArtifactBodyCarryManifest(
    input: RuntimeWorkerCallRequest<"body/read-carry">,
  ): ArtifactBodyCarryManifest;
  pauseArtifactBodySending(paused: boolean): void;
  readArtifactBodyReplaySource(
    docKey: string,
    sourceDocGuid: string | null,
    targetDocGuid: string,
  ): ArtifactBodyReplaySource | null;
  settleBodyCarryOwners(input: BodyOwnerCoverage): void;
  retryArtifactBody(artifactId: string, refusal: string | undefined): void;
  setArtifactPublishedSeqDemand(
    artifactId: string,
    need: ArtifactPublishedSeqDemand | null,
  ): void;
  acquireArtifactBodyLease(artifactId: string): () => void;

  // ── Lifecycle ───────────────────────────────────────────────────────────
  /** Stop the socket, keep every replica and every unsynced edit addressable. */
  detachTransport(): void;
  dispose(): void;
  isDisposed(): boolean;
  /** Ids of the artifact rooms currently materialized as live `Y.Doc`s. */
  materializedArtifactRoomIds(): readonly string[];
}

/**
 * A `command/adopt-replacement` request as it arrived. The bridge checks only
 * a call's envelope, so the payload may be anything, or nothing.
 */
interface ReceivedAdoption {
  readonly phase: unknown;
  readonly commands: unknown;
  readonly proven: unknown;
}

function readAdoptionRequest(value: unknown): ReceivedAdoption {
  return typeof value === "object" && value !== null
    ? {
        phase: Reflect.get(value, "phase"),
        commands: Reflect.get(value, "commands"),
        proven: Reflect.get(value, "proven"),
      }
    : { phase: null, commands: null, proven: null };
}

/** A write ended uncommitted, or abandoned, ahead of unsent lane writes. */
interface FailedWrite {
  readonly intent: EpicWriteCommandIntent;
  /** See `laneWriteTouches`. */
  readonly mayStillRun: boolean;
}

/** The code of a non-retryable fatal close, else `null`. */
function terminalFatalCode(
  event: Extract<EpicControlEvent, { kind: "transport-status" }>,
): string | null {
  return event.reason?.kind === "fatalError" &&
    event.reason.details.retryable !== true
    ? event.reason.details.code
    : null;
}

export function createEpicReplicaRuntime(
  options: EpicReplicaRuntimeOptions,
): EpicReplicaRuntime {
  const {
    epicId,
    environment,
    delivery,
    accounting,
    getCurrentUserId,
    onAuthError,
    commandIdFactory,
    writeCommandSender,
    laneSelection,
  } = options;
  const onPool = writeCommandSender.currentHostId() === POOL_HOST_ID;

  let disposed = false;
  /**
   * Set by `detachTransport`. Deliberately NOT `disposed`: a detached handle
   * must keep serving local-state actions (`discardUnsyncedEdits` above all),
   * which every dispose guard would turn into silent no-ops - leaving the user
   * a retained buffer they can see and cannot drain.
   */
  let transportDetached = false;
  // Each adapter fences retired callbacks. Keep only the lead of each
  // current subscription, including across a held/continued connection.
  let statusRole: GrantedPermissionRole | null = null;
  let statusAuthority: string | null = null;
  let recordsAuthority: string | null = null;
  let artifactMembershipNeedsSnapshot = false;
  let membershipRead: PromiseWithResolvers<boolean> | null = null;
  interface MembershipLane {
    endReason: string | null;
  }
  let membershipLane: MembershipLane = { endReason: null };
  // Only the queue head can be sending. Its lane can end before the
  // transport tells us whether that attempt ran.
  let needsRecordsAfterSecurityReset = false;
  let taskReady = false;
  let poolOpenRecordsDenied = false;
  let poolOpenStatus: "pending" | "closed" | "failed" = "pending";
  let taskFenced = false;
  /**
   * Why the pool cannot serve this task where Retry cannot help, once a lane
   * or the manifest has said so. Read when the task is fenced, so a failure
   * that settles later (a records verdict after a refused status lane) is
   * still published as this cause.
   */
  let unservedCause: PoolTaskUnserved | null = null;
  let permissionTransition = false;
  let rolePermissionTransition = false;
  /**
   * Bumped each time the replica is replaced, and stamped on the artifact
   * record mode published under it.
   */
  let replicaGenerationCounter = 0;
  let currentArtifactRecordMode: ArtifactRecordMode | null = null;
  let hasUsedState2Records = false;
  let legacyRecordsAuthority: string | null = null;
  /**
   * The authority TRANSITION this replica was last rebuilt for.
   *
   * This is what makes {@link replaceForAuthority} idempotent per event rather
   * than per call. One epoch change is legitimately reported more than once -
   * the state and status lanes both see it, and a body lane reports a stale
   * epoch through both its translated `doc-unavailable` and the adapter's own
   * `requestReplacement` - and every one of those is a true statement about
   * the SAME event.
   *
   * A transition token and not a reason, and never cleared. See
   * {@link replaceForAuthority} for why a reason can neither identify one
   * occurrence nor survive to the moment the second lane reports it, and
   * {@link ReplicaTransitionToken} for how the tokens are built. Keeping only
   * the LAST one is what keeps this a coalescer rather than a latch: any
   * transition that is not the one just handled rebuilds.
   */
  let replacementSettledForTransition: ReplicaTransitionToken | null = null;
  const isDisposed = (): boolean => disposed;
  let laneRowSize: RetainedValueSize = {
    rawBytes: 0,
    estimatedHeapBytes: 0,
  };
  let recordRowSize: RetainedValueSize = {
    rawBytes: 0,
    estimatedHeapBytes: 0,
  };
  let metadataOverlaySize: RetainedValueSize = {
    rawBytes: 0,
    estimatedHeapBytes: 0,
  };
  const replicaDataSize = (): RetainedValueSize => ({
    rawBytes:
      laneRowSize.rawBytes +
      recordRowSize.rawBytes +
      metadataOverlaySize.rawBytes,
    estimatedHeapBytes:
      laneRowSize.estimatedHeapBytes +
      recordRowSize.estimatedHeapBytes +
      metadataOverlaySize.estimatedHeapBytes,
  });
  const settleReplicaData = (): void => {
    if (disposed) return;
    const size = replicaDataSize();
    accounting.settleReplicaDataBytes(size.rawBytes, size.estimatedHeapBytes);
  };
  const budgetSink: HotDocBudgetSink = {
    settle: (artifactRoomId, bytes) => {
      if (!disposed) accounting.settleHotDocBytes(artifactRoomId, bytes);
    },
    settleCold: (artifactRoomId, bytes) => {
      if (!disposed) accounting.settleColdRoomBytes(artifactRoomId, bytes);
    },
    chargeProvisional: (artifactRoomId, bytes) => {
      if (!disposed) accounting.chargeHotDocProvisional(artifactRoomId, bytes);
    },
    release: (artifactRoomId) => {
      if (!disposed) accounting.releaseHotDoc(artifactRoomId);
    },
  };

  // Explicit type arguments on every sink, and typed constants rather than
  // object literals for the seeds: the shared factory infers its projection
  // from the initial value, and a literal seed would lock the parameter to the
  // literal's own shape.
  const recordsSink = createTransactionalProjectionSink<EpicRecordsProjection>(
    EMPTY_RECORDS_PROJECTION,
    deliverInto<EpicRecordsProjection>(delivery),
  );
  const roomsSink = createTransactionalProjectionSink<EpicRoomsProjection>(
    EMPTY_ROOMS_PROJECTION,
    deliverInto<EpicRoomsProjection>(delivery),
  );
  const controlSink = createTransactionalProjectionSink<EpicControlProjection>(
    INITIAL_CONTROL_PROJECTION,
    deliverInto<EpicControlProjection>(delivery),
  );

  // ── Planes ────────────────────────────────────────────────────────────────
  //
  // Constructed in dependency order, with the two genuine cycles broken by
  // lazy reads rather than by a mediator object: the control plane's facts are
  // what the other two gate on, and the records plane's divergence is what the
  // doc plane's frames move.

  const control = createEpicControlReplica({
    epicId,
    environment,
    sink: controlSink,
    effects: {
      clearLocalWritePaths: () => {
        // Rooms first, then the root: the root's publish recomputes divergence,
        // and it has to see rooms that are already clear.
        tier.clearAllPending("permission-loss");
        if (!onPool) {
          // Resolving the head pumps its successor. Retire the unsent tail
          // first and leave any write already handed to a host to reconcile.
          for (const { commandId } of commandQueue.pending().toReversed()) {
            if (!attemptedHostByCommandId.has(commandId))
              commandQueue.resolve(commandId, { kind: "abandoned" });
          }
        }
        records.clearLocalWritePaths();
      },
      drainWritePathsAfterReconnect: () => drainWritePathsAfterReconnect(),
    },
    onAuthError,
    isDisposed,
    holdsStatusSnapshot: () => statusAuthority !== null,
  });

  function sendOutbound(request: EpicOutboundRequest): SendOutcome {
    if (taskFenced || laneRefused || installedArm === null) {
      return { kind: "dropped", reason: "no-transport" };
    }
    switch (request.kind) {
      case "room-update":
        return laneArm.bodies.sendUpdate(
          request.artifactRoomId,
          request.update,
          request.placed,
        );
      case "room-awareness":
        return laneArm.bodies.sendAwareness(
          request.artifactRoomId,
          request.frame,
        );
    }
  }

  const tier = createArtifactBodyTier({
    environment,
    session: control.facts,
    send: (request) => sendOutbound(request),
    // The GATED form: these fire on every keystroke-level room edit and every
    // inbound room frame, and the closure gated them for that reason.
    onDivergenceChanged: () => records.refreshDivergence(),
    onBodyCutCoverage: (coverage) => options.onBodyCutCoverage?.(coverage),
    onBodyOffered: (offered) => options.onBodyOffered?.(offered),
    onPlacedRefused: (refused) => options.onPlacedRefused?.(refused),
    onSentBatchRevoked: (artifactId) => {
      if (installedArm === "lanes")
        laneArm.bodies.retireAfterPermissionLoss(artifactId);
    },
    isDisposed,
    budget: budgetSink,
  });

  const rooms = createEpicBodiesReplica({
    environment,
    retainBodySyncOnSeed: onPool,
    session: control.facts,
    tier,
    sink: roomsSink,
    publishDivergence: () => records.publishDivergence(),
    isDisposed,
  });

  const records = createEpicRecordsReplica({
    epicId,
    onRetainedRowsChanged: (size) => {
      recordRowSize = size;
      settleReplicaData();
    },
    onRetainedOverlayChanged: (size) => {
      metadataOverlaySize = size;
      settleReplicaData();
    },
    environment,
    session: control.facts,
    sink: recordsSink,
    getCurrentUserId,
    servingHostId: () => writeCommandSender.currentHostId(),
    divergentRoomIds: () => tier.divergentRoomIds(),
    isDisposed,
    commandIdFactory,
    onCommandReconciled: (commandId, outcome, via) => {
      reconcileWriteCommand(commandId, outcome, via);
    },
  });

  metadataOverlaySize = records.overlay.retainedSize();

  function applyControlEvent(event: EpicControlEvent): void {
    if (
      (event.kind === "permission-changed" && event.role === null) ||
      event.kind === "epic-deleted"
    )
      publishArtifactRecordMode(null);
    if (event.kind === "permission-changed" && event.role === null) {
      statusRole = null;
      if (onPool) abandonUnsentAdoptions();
    }
    control.apply(event);
    if (
      installedArm === "lanes" &&
      (event.kind === "control-snapshot" ||
        event.kind === "permission-changed") &&
      control.facts.isWritableRole()
    ) {
      laneArm.bodies.reopenAfterPermissionGrant();
      if (
        event.kind === "permission-changed" &&
        currentArtifactRecordMode !== null
      )
        drainWritePathsAfterReconnect();
    }
    if (!control.facts.hasFreshRootSnapshotForOpenCycle()) {
      records.overlay.interruptWriteSend();
    }
  }

  const attemptedHostByCommandId = new Map<string, string>();
  // Only the originating worker can prove that an admitted command has
  // never passed its send gate. A subsequent retry does not restore proof.
  const unsentPoolCommands = new Set<string>();
  const writeAdoptionBaselines = new Map<string, EpicWriteAdoptionProof>();
  const adoptedBeforeSend = new Set<string>();
  let attemptedAdoptedId: string | null = null;
  interface StructuralPredecessorSend {
    readonly intent: StructuralWriteIntent;
    readonly witness: StructuralAdoptionBaseline;
    readonly recordsAuthority: string | null;
    readonly revision: number | null;
    confirmed: boolean;
  }
  const predecessorSends = new Map<string, StructuralPredecessorSend | null>();
  let adoptedOrder: readonly string[] = [];
  /** Each carried lane write's send attempts as this session bound it. */
  const adoptedAttempts = new Map<string, number>();
  /**
   * Each pending write's place in issue order on a pool session: a carried
   * prefix first, in its order, then each write admitted here.
   */
  const issueOrder = new Map<string, number>();
  let nextIssue = 0;
  /**
   * The unsent lane writes behind a write that ended uncommitted and touched
   * them (`laneWriteTouches`). None of them moves on to a replacement.
   */
  const dependencyFailed = new Set<string>();
  let adoptionPrepared = false;
  let adoptionViewerId: string | null = null;
  let poolReplacementWriteEvidence:
    | readonly PoolReplacementWriteEvidence[]
    | null = null;
  const commandQueue: CommandQueue<EpicWriteCommandIntent> =
    createCommandQueue<EpicWriteCommandIntent>({
      environment,
      idFactory: commandIdFactory,
      accept: ({ intent }) =>
        !disposed &&
        poolReplacementWriteEvidence === null &&
        (membershipLane.endReason === null || !isGuardedArtifactDelete(intent)),
      onEnqueued: (command) => {
        const lane = laneAdmissionOf(command.intent);
        if (lane !== null) {
          // Admitted on its own record mode, with no projection stamp. Its
          // adoption proof is its own enqueue evidence, where complete.
          if (
            !laneModeAdmits(lane.authorityEpoch) ||
            !control.facts.isWritableRole() ||
            !laneOutcomes.admit(command)
          ) {
            return false;
          }
          if (onPool) {
            unsentPoolCommands.add(command.commandId);
            issueOrder.set(command.commandId, nextIssue++);
            if (carriedLaneAdmission(command.intent) !== null) {
              writeAdoptionBaselines.set(command.commandId, {
                kind: "lane",
                confirmedTargets: [],
              });
            }
          }
          return true;
        }
        const baseline = onPool
          ? captureQueuedWriteProof(command.intent)
          : null;
        if (!records.stampWriteCommand(command)) return false;
        if (onPool) {
          unsentPoolCommands.add(command.commandId);
          issueOrder.set(command.commandId, nextIssue++);
          if (baseline !== null)
            writeAdoptionBaselines.set(command.commandId, baseline);
        }
        return true;
      },
      onUnknownOutcome: (command) => {
        abandonDependentsOf(command.commandId);
        records.overlay.markUnknownOutcome(command.commandId);
      },
      onResolved: (command) => {
        const wentOut = !unsentPoolCommands.has(command.commandId);
        records.overlay.finishWriteSend(command.commandId);
        records.overlay.retire(
          command.commandId,
          command.state === "committed" ? "landed" : "failed",
        );
        attemptedHostByCommandId.delete(command.commandId);
        unsentPoolCommands.delete(command.commandId);
        adoptedBeforeSend.delete(command.commandId);
        adoptedAttempts.delete(command.commandId);
        if (attemptedAdoptedId === command.commandId) attemptedAdoptedId = null;
        releaseSettledAdoptionProofs();
        noteEnded(command, wentOut);
        writeAdoptionBaselines.delete(command.commandId);
      },
      classifyFailure: classifyEpicWriteCommandFailure,
      send: async (command) => {
        // A queued command from an older app can still carry its original
        // confirmation. Keep that command fenced to the lane that checked it.
        const confirmedLane = isUnsentGuardedDelete(command)
          ? membershipLane
          : null;
        if (confirmedLane !== null && confirmedLane.endReason !== null)
          return refusedUnsent(command);
        const hostId = writableCommandHostId();
        if (hostId === null)
          throw new EpicWriteCommandTransportUnavailableError();
        if (artifactMembershipNeedsSnapshot && isUnsentGuardedDelete(command)) {
          if (startArtifactMembershipRead() === null)
            return refusedUnsent(command);
          throw new EpicWriteCommandTransportUnavailableError();
        }
        if (!laneModeHolds(command) || !prepareWriteSend(command)) {
          return refusedUnsent(command);
        }
        attemptedHostByCommandId.set(command.commandId, hostId);
        unsentPoolCommands.delete(command.commandId);
        try {
          return await deliverWriteCommand(command);
        } catch (error: unknown) {
          if (
            confirmedLane !== null &&
            confirmedLane.endReason !== null &&
            classifyEpicWriteCommandFailure(error).kind === "queued" &&
            !writeMayHaveRun(error)
          )
            return refusedUnsent(command);
          throw error;
        }
      },
    });

  function writableCommandHostId(): string | null {
    if (
      transportDetached ||
      taskFenced ||
      control.facts.transportStatus() !== "open" ||
      !control.facts.hasFreshRootSnapshotForOpenCycle() ||
      (installedArm === "lanes" && !control.facts.isWritableRole()) ||
      !canSendWithArtifactRecords()
    )
      return null;
    return writeCommandSender.currentHostId();
  }

  function finishDeleteSend(
    command: CommandRecord<EpicWriteCommandIntent>,
    deleted: boolean | undefined,
  ): "refused" | "recorded" {
    if (
      command.intent.kind === "delete-artifact" &&
      !taskFenced &&
      !transportDetached
    ) {
      records.overlay.finishDelete(command.commandId, deleted === true);
    }
    return deleted === false && command.intent.kind === "delete-artifact"
      ? "refused"
      : "recorded";
  }

  const laneOutcomes = createLaneWriteOutcomes({
    environment,
    queue: commandQueue,
    scope: () =>
      taskArtifactModeUsesIndex(currentArtifactRecordMode)
        ? {
            authorityEpoch: currentArtifactRecordMode.authorityEpoch,
            cycle: currentArtifactRecordMode.cycle,
          }
        : null,
    attemptedHost: (commandId) =>
      attemptedHostByCommandId.get(commandId) ?? null,
  });

  function laneAdmissionOf(
    intent: EpicWriteCommandIntent,
  ): LaneWriteAdmission | null {
    return (intent.kind === "rename-artifact" ||
      intent.kind === "update-artifact-status" ||
      intent.kind === "reparent-artifact") &&
      intent.lane !== undefined
      ? intent.lane
      : null;
  }

  /**
   * Whether the current record mode is the state@2 one under `authorityEpoch`:
   * the one a lane write was made on, or the one this session bound a carried
   * write to.
   */
  function laneModeAdmits(authorityEpoch: string): boolean {
    return (
      taskArtifactModeUsesIndex(currentArtifactRecordMode) &&
      currentArtifactRecordMode.authorityEpoch === authorityEpoch
    );
  }

  /**
   * A lane write's send guard, behind the records gate, which holds every
   * write while the task's records are not current. Once they are, a lane
   * write whose record mode is no longer the current one does not go out: the
   * task now reads its records another way, as after a fall back to state 1,
   * or under another authority. Main judges the rest, and it alone judges a
   * pin's answer: this side can still be behind the one main holds.
   */
  function laneModeHolds(
    command: CommandRecord<EpicWriteCommandIntent>,
  ): boolean {
    const authorityEpoch = laneOutcomes.authorityOf(command);
    return authorityEpoch === null || laneModeAdmits(authorityEpoch);
  }

  /**
   * An attempt this side refuses before it goes out ends the write as never
   * sent, unless an earlier attempt of it may have run: that one stays in
   * doubt.
   */
  function refusedUnsent(
    command: CommandRecord<EpicWriteCommandIntent>,
  ): CommandResolution {
    if (
      laneAdmissionOf(command.intent) === null ||
      command.mayHaveRun !== true
    ) {
      return { kind: "abandoned" };
    }
    throw new RelayedWriteCommandFailureError(
      REFUSED_RETRY_IN_DOUBT,
      true,
      false,
    );
  }

  async function deliverWriteCommand(
    command: CommandRecord<EpicWriteCommandIntent>,
  ): Promise<CommandResolution> {
    const { intent } = command;
    const sentTitle =
      intent.kind === "update-epic-title" || intent.kind === "rename-artifact"
        ? intent.title
        : null;
    records.overlay.beginWriteSend(command.commandId, sentTitle);
    if (intent.kind === "delete-artifact") {
      records.overlay.beginDelete(command.commandId, () => {
        const witness = intent.confirmedWitness;
        if (witness !== undefined) {
          return witness?.taskId === epicId &&
            witness.artifact.id === intent.artifactId
            ? witness
            : null;
        }
        // Only correlate a first send or an attempt known to have stayed
        // unsent, on the same authority that granted the write.
        if (
          command.mayHaveRun === true ||
          recordsAuthority === null ||
          recordsAuthority !== statusAuthority ||
          taskArtifactModeUsesIndex(currentArtifactRecordMode)
        ) {
          return null;
        }
        const current = records.captureDeleteSendWitness(intent);
        // A resumed list can identify the root's incarnation, which must
        // match the tombstone, but can't prove its current descendants.
        return current !== null && artifactMembershipNeedsSnapshot
          ? { ...current, descendants: [] }
          : current;
      });
    }
    try {
      const result = await writeCommandSender.send(
        command.commandId,
        command.intent,
        command.attempts,
        laneOutcomes.fieldValues(command),
      );
      // Before the queue publishes the commit this returns.
      laneOutcomes.applied(command, result.lane);
      if (finishDeleteSend(command, result.deleted) === "refused") {
        return {
          kind: "superseded",
          observedAtMs: environment.clock.now(),
          via: "authoritative-projection",
        };
      }
      const predecessor = predecessorSends.get(command.commandId);
      if (predecessor !== undefined && predecessor !== null) {
        predecessor.confirmed = true;
      }
      return {
        kind: "committed",
        hostId: result.hostId,
        entityVersion: null,
      };
    } catch (error) {
      finishDeleteSend(command, false);
      const failure = classifyEpicWriteCommandFailure(error);
      if (writeMayHaveRun(error))
        commandQueue.noteMayHaveRun(command.commandId);
      if (attemptDidNotRun(error)) laneOutcomes.didNotRun(command);
      // Keep the send's observation until the queue has entered unknown
      // delivery. The overlay reconciles once that transition is visible.
      if (failure.kind === "unknown-outcome") throw error;
      if (records.overlay.finishWriteSend(command.commandId) === null)
        throw error;
      if (failure.kind === "rejected") return failure.resolution;
      return {
        kind: "superseded",
        observedAtMs: environment.clock.now(),
        via: "authoritative-projection",
      };
    }
  }

  function prepareWriteSend(
    command: CommandRecord<EpicWriteCommandIntent>,
  ): boolean {
    const { commandId, intent } = command;
    if (!adoptedBeforeSend.has(commandId) && attemptedAdoptedId !== commandId) {
      if (
        installedArm === "lanes" &&
        intent.kind === "delete-artifact" &&
        intent.confirmedWitness !== undefined &&
        command.mayHaveRun !== true &&
        (intent.confirmedWitness === null ||
          !records.validateDeleteConfirmation(intent, intent.confirmedWitness))
      )
        return false;
      // A lane write's proof stays until it settles: its commit passes the
      // values it was confirmed on to the writes behind it.
      if (writeAdoptionBaselines.get(commandId)?.kind !== "lane") {
        writeAdoptionBaselines.delete(commandId);
      }
      return true;
    }
    if (!stampAdoptedWriteForSend(command)) return false;
    notePredecessorSend(command);
    adoptedBeforeSend.delete(commandId);
    // A safe refusal can put this head back in the queue. Keep its proof
    // until settlement, independently of the one-way fence evidence.
    attemptedAdoptedId = commandId;
    return true;
  }

  function captureQueuedWriteProof(
    intent: EpicWriteCommandIntent,
  ): EpicWriteAdoptionProof | null {
    const independent = records.captureWriteAdoptionBaseline(intent);
    if (
      independent !== null ||
      (intent.kind !== "reparent-artifact" && intent.kind !== "delete-artifact")
    ) {
      return independent;
    }
    // A lane write is no projection write: no dependent proof names it.
    const earlierIds = commandQueue.pending().flatMap(({ commandId }) => {
      const proof = writeAdoptionBaselines.get(commandId);
      return unsentPoolCommands.has(commandId) &&
        proof !== undefined &&
        proof.kind !== "lane"
        ? [commandId]
        : [];
    });
    return records.captureDependentWriteAdoption(intent, earlierIds);
  }

  function notePredecessorSend(
    command: CommandRecord<EpicWriteCommandIntent>,
  ): void {
    if (!predecessorSends.has(command.commandId)) return;
    const { intent } = command;
    const proof = writeAdoptionBaselines.get(command.commandId);
    const witness = proof?.kind === "dependent" ? proof.witness : proof;
    if (
      (intent.kind !== "reparent-artifact" &&
        intent.kind !== "delete-artifact") ||
      (witness?.kind !== "reparent-artifact" &&
        witness?.kind !== "delete-artifact")
    ) {
      return;
    }
    predecessorSends.set(command.commandId, {
      intent,
      witness,
      recordsAuthority,
      revision: laneArm.artifactRevision(intent.artifactId) ?? null,
      confirmed: false,
    });
  }

  function abandonDependentsOf(predecessorId: string): void {
    if (!predecessorSends.has(predecessorId)) return;
    predecessorSends.set(predecessorId, null);
    const refused = new Set([predecessorId]);
    for (const { commandId } of commandQueue.pending()) {
      const proof = writeAdoptionBaselines.get(commandId);
      if (
        adoptedBeforeSend.has(commandId) &&
        proof?.kind === "dependent" &&
        proof.predecessorIds.some((id) => refused.has(id))
      ) {
        refused.add(commandId);
        commandQueue.resolve(commandId, { kind: "abandoned" });
      }
    }
  }

  function validateDependentHead(
    command: CommandRecord<EpicWriteCommandIntent>,
    proof: DependentAdoptionProof,
  ): boolean {
    const { commandId, intent } = command;
    if (
      intent.kind !== "reparent-artifact" &&
      intent.kind !== "delete-artifact"
    ) {
      return false;
    }
    const confirmed = new Map<string, ConfirmedStructuralWrite>();
    for (const id of proof.predecessorIds) {
      const sent = predecessorSends.get(id);
      if (sent?.confirmed !== true) continue;
      confirmed.set(id, {
        intent: sent.intent,
        witness: sent.witness,
        // A newer row can be a coalesced move away and back. Do not hide
        // that authoritative parent with the predecessor's local stamp.
        unchangedSinceSend:
          sent.recordsAuthority === recordsAuthority &&
          sent.revision !== null &&
          laneArm.artifactRevision(sent.intent.artifactId) === sent.revision,
      });
    }
    return records.stampDependentWriteAdoption({
      commandId,
      intent,
      proof,
      confirmed,
      earlierIds: adoptedOrder.slice(0, adoptedOrder.indexOf(commandId)),
    });
  }

  function releaseSettledAdoptionProofs(): void {
    if (adoptedBeforeSend.size !== 0 || attemptedAdoptedId !== null) return;
    predecessorSends.clear();
    adoptedOrder = [];
  }

  /** The unsent pending writes issued after `issued`, in queue order. */
  function unsentIssuedAfter(
    issued: number,
  ): CommandRecord<EpicWriteCommandIntent>[] {
    return commandQueue
      .pending()
      .filter(
        ({ commandId }) =>
          unsentPoolCommands.has(commandId) &&
          (issueOrder.get(commandId) ?? issued) > issued,
      );
  }

  /**
   * What a write that just ended on a pool session means for the unsent lane
   * writes issued after it. A committed one confirms what it set
   * (`confirmTarget`). An uncommitted one fails each of them it touches, and
   * what fails among the writes carried here is abandoned. One that `wentOut`
   * and that the host did not refuse may have run, or may still: a
   * superseded write, an expired unknown outcome among them. Read before the
   * write's own proof is dropped.
   */
  function noteEnded(
    command: CommandRecord<EpicWriteCommandIntent>,
    wentOut: boolean,
  ): void {
    const issued = issueOrder.get(command.commandId);
    issueOrder.delete(command.commandId);
    dependencyFailed.delete(command.commandId);
    if (issued === undefined) return;
    const later = unsentIssuedAfter(issued);
    if (command.state === "committed") {
      const proof = writeAdoptionBaselines.get(command.commandId);
      confirmTarget(
        command.intent,
        proof?.kind === "lane" ? proof.confirmedTargets : [],
        later,
      );
      return;
    }
    abandonCarried(
      failDependents(
        [
          {
            intent: command.intent,
            mayStillRun: wentOut && command.state !== "rejected",
          },
        ],
        later,
        null,
      ),
    );
  }

  /**
   * Gives the value a committed lane write set, and the values it was itself
   * confirmed on (`confirmed`), to the proof each write of `later` of its
   * field moves to a replacement with, so they hold after the committed write
   * leaves the queue.
   */
  function confirmTarget(
    intent: EpicWriteCommandIntent,
    confirmed: readonly (string | number | null)[],
    later: readonly CommandRecord<EpicWriteCommandIntent>[],
  ): void {
    if (!isLaneWriteIntent(intent)) return;
    const values = withConfirmed(confirmed, [laneWriteTarget(intent)]);
    for (const { commandId, intent: next } of later) {
      const proof = writeAdoptionBaselines.get(commandId);
      if (proof?.kind !== "lane" || !setsSameLaneField(intent, next)) continue;
      writeAdoptionBaselines.set(commandId, {
        kind: "lane",
        confirmedTargets: withConfirmed(proof.confirmedTargets, values),
      });
    }
  }

  /**
   * Walks `later` in queue order, failing each lane write that touches one of
   * `ended`. Returns the lane writes carried here and not yet sent that may
   * no longer go out: each that failed, and at activation (`proven`), each
   * that main did not prove. Each of those fails what is behind it in turn.
   */
  function failDependents(
    ended: readonly FailedWrite[],
    later: readonly CommandRecord<EpicWriteCommandIntent>[],
    proven: ReadonlySet<string> | null,
  ): string[] {
    const failed = [...ended];
    const abandon: string[] = [];
    for (const { commandId, intent } of later) {
      const lane = laneAdmissionOf(intent);
      if (lane === null || !isLaneWriteIntent(intent)) continue;
      if (
        failed.some((earlier) =>
          laneWriteTouches(earlier.intent, intent, lane, earlier.mayStillRun),
        )
      ) {
        dependencyFailed.add(commandId);
      }
      if (
        adoptedBeforeSend.has(commandId) &&
        writeAdoptionBaselines.get(commandId)?.kind === "lane" &&
        (dependencyFailed.has(commandId) ||
          (proven !== null && !proven.has(commandId)))
      ) {
        abandon.push(commandId);
        // Never sent: it cannot run.
        failed.push({ intent, mayStillRun: false });
      }
    }
    return abandon;
  }

  /**
   * Abandons the carried writes in one batch, so the queue can send none of
   * them while the others are being settled.
   */
  function abandonCarried(commandIds: readonly string[]): void {
    if (commandIds.length === 0) return;
    commandQueue.resolveAll(
      commandIds.map((commandId) => ({
        commandId,
        resolution: { kind: "abandoned" },
      })),
    );
  }

  /**
   * The ids an activation lists as proven. Only an explicit activation whose
   * list names writes of the prepared prefix proves any. Anything else proves
   * none: another phase, no list, or a list that names anything else.
   */
  function provenIdsOf(received: ReceivedAdoption): ReadonlySet<string> {
    const value = received.proven;
    if (received.phase !== "activate" || !Array.isArray(value)) {
      return new Set();
    }
    const listed: readonly unknown[] = value;
    const ids = new Set<string>();
    for (const id of listed) {
      if (typeof id !== "string" || !adoptedOrder.includes(id)) {
        return new Set();
      }
      ids.add(id);
    }
    return ids;
  }

  /**
   * Whether an unsent lane write may move on to a replacement session. One
   * made here may. One carried here may move on only once this session has
   * taken the activation that kept it, and only if no attempt has been made
   * to send it here.
   */
  function mayCarryOn(command: CommandRecord<EpicWriteCommandIntent>): boolean {
    const attempts = adoptedAttempts.get(command.commandId);
    return (
      attempts === undefined ||
      (!adoptionPrepared && command.attempts === attempts)
    );
  }

  function stampAdoptedWriteForSend(
    command: CommandRecord<EpicWriteCommandIntent>,
  ): boolean {
    if (
      getCurrentUserId() !== adoptionViewerId ||
      recordsAuthority === null ||
      recordsAuthority !== statusAuthority
    ) {
      throw new EpicWriteCommandTransportUnavailableError();
    }
    const baseline = writeAdoptionBaselines.get(command.commandId);
    // A carried lane write's proof is its enqueue evidence, which main checks
    // against this session's own pins as each request goes out. The authority
    // it was bound to must still be the one status and records answer for.
    if (baseline?.kind === "lane") {
      return (
        laneOutcomes.authorityOf(command) === recordsAuthority &&
        control.facts.isWritableRole()
      );
    }
    if (baseline?.kind === "dependent") {
      return (
        control.facts.isWritableRole() &&
        validateDependentHead(command, baseline)
      );
    }
    if (
      baseline === undefined ||
      !control.facts.isWritableRole() ||
      !records.validateWriteAdoption(command.intent, baseline)
    )
      return false;
    // A queue predecessor can be answered before its authoritative echo.
    // Check any still-displayed dependencies without replacing the baseline.
    if (
      hasEarlierWriteOverlay(command.commandId) &&
      !records.validateEarlierWriteOverlays(command, baseline)
    )
      return false;
    return (
      records.overlay.overlay().has(command.commandId) ||
      records.stampWriteCommand(command)
    );
  }

  function hasEarlierWriteOverlay(commandId: string): boolean {
    const pending = records.overlay.overlay();
    return adoptedOrder
      .slice(0, adoptedOrder.indexOf(commandId))
      .some((id) => pending.has(id));
  }

  function hasCarriedWritesToSend(): boolean {
    if (adoptedBeforeSend.size > 0) return true;
    const attempted = attemptedAdoptedId;
    return (
      attempted !== null &&
      commandQueue
        .pending()
        .some(
          (command) =>
            command.commandId === attempted && command.delivery === "queued",
        )
    );
  }

  function abandonUnsentAdoptions(): void {
    for (const commandId of adoptedBeforeSend) {
      commandQueue.resolve(commandId, { kind: "abandoned" });
    }
  }

  function adoptReplacementWrites(
    request: RuntimeWriteAdoptionRequest,
  ): boolean {
    if (!onPool || disposed || transportDetached || taskFenced) return false;
    const received = readAdoptionRequest(request);
    // A prepared prefix takes only its activation or its cancellation, as
    // whatever arrives.
    if (received.phase === "prepare" && !adoptionPrepared) {
      const viewerId = getCurrentUserId();
      if (!taskReady || viewerId === null) return false;
      const prefix = readEpicWriteAdoptionPrefix(received.commands);
      if (prefix === null) return false;
      let accepted = false;
      delivery.batch(() => {
        if (
          !commandQueue.adoptQueuedPrefix(prefix.map(({ command }) => command))
        )
          return;
        const adopted = new Map(
          commandQueue.list().map((record) => [record.commandId, record]),
        );
        const unbound: string[] = [];
        for (const { command, baseline, laneAuthority } of prefix) {
          unsentPoolCommands.add(command.commandId);
          issueOrder.set(command.commandId, nextIssue++);
          writeAdoptionBaselines.set(command.commandId, baseline);
          adoptedBeforeSend.add(command.commandId);
          if (baseline.kind === "dependent") {
            for (const id of baseline.predecessorIds)
              predecessorSends.set(id, null);
          }
          const record = adopted.get(command.commandId);
          if (baseline.kind !== "lane" || record === undefined) continue;
          // Bound only to the authority this session's status, records and
          // index lane all answer for now; never to the one it was made on.
          if (
            laneAuthority !== null &&
            laneModeAdmits(laneAuthority) &&
            recordsAuthority === laneAuthority &&
            statusAuthority === laneAuthority
          ) {
            laneOutcomes.adopt(
              record,
              laneAuthority,
              baseline.confirmedTargets,
            );
            adoptedAttempts.set(command.commandId, record.attempts);
          } else {
            unbound.push(command.commandId);
          }
        }
        adoptionViewerId = viewerId;
        adoptedOrder = prefix.map(({ command }) => command.commandId);
        adoptionPrepared = true;
        // Once the order is known, so that what depends on them goes too.
        abandonCarried(unbound);
        accepted = true;
      });
      return accepted;
    }
    if (!adoptionPrepared) return false;
    delivery.batch(() => {
      if (received.phase === "cancel") abandonUnsentAdoptions();
      else {
        abandonCarried(
          failDependents([], commandQueue.pending(), provenIdsOf(received)),
        );
      }
    });
    adoptionPrepared = false;
    commandQueue.activateAdoptedPrefix();
    return true;
  }

  function reconcileWriteCommand(
    commandId: string,
    outcome: "echo" | "superseded",
    via: "authoritative-projection" | "landed-overlay-ttl",
  ): void {
    const command = commandQueue
      .list()
      .find((candidate) => candidate.commandId === commandId);
    if (command === undefined) return;
    if (outcome === "echo") {
      if (
        command.state !== "pending" ||
        command.delivery !== "unknown-outcome"
      ) {
        return;
      }
      const hostId = attemptedHostByCommandId.get(commandId);
      if (hostId === undefined) return;
      commandQueue.resolve(commandId, {
        kind: "committed",
        hostId,
        entityVersion: null,
      });
      return;
    }
    commandQueue.resolve(commandId, {
      kind: "superseded",
      observedAtMs: environment.clock.now(),
      via:
        via === "landed-overlay-ttl" && command.delivery === "unknown-outcome"
          ? UNCONFIRMED_WRITE_EXPIRY
          : via,
    });
  }

  function publishWriteCommands(): void {
    const writeCommands = commandQueue.list();
    const evidence = fencedEnds(writeCommands);
    // One patch, so main never reads an end the evidence does not hold yet.
    delivery.batch(() => {
      recordsSink.publish({ ...recordsSink.read(), writeCommands });
      if (evidence === null) return;
      poolReplacementWriteEvidence = evidence;
      delivery.publish({ poolReplacementWriteEvidence });
    });
    accounting.settleCommandOverlayBytes(
      jsonByteLength(commandQueue.pending()),
    );
  }

  /**
   * The fence's evidence with how each write it listed has ended, as the
   * queue lists them now. `null` where none ended since it was last noted.
   */
  function fencedEnds(
    writeCommands: readonly CommandRecord<EpicWriteCommandIntent>[],
  ): readonly PoolReplacementWriteEvidence[] | null {
    const evidence = poolReplacementWriteEvidence;
    if (evidence === null) return null;
    const states = new Map(
      writeCommands.map(({ commandId, state }) => [commandId, state]),
    );
    const noted = evidence.map((entry) => {
      const state = states.get(entry.command.commandId);
      return entry.ended !== null || state === undefined || state === "pending"
        ? entry
        : { ...entry, ended: state };
    });
    return noted.every((entry, index) => entry === evidence[index])
      ? null
      : noted;
  }

  const unsubscribeCommandQueue = commandQueue.subscribe(publishWriteCommands);

  accounting.registerBooks({
    materializedRoomIds: () => tier.materializedIds(),
    demoteColdestUnpinned: (overBytes) => tier.demoteColdestUnpinned(overBytes),
    measureRootBytes: () => 0,
    measureReplicaDataBytes: replicaDataSize,
    projectionCounts: () => {
      const projection = records.sink.read();
      return {
        artifacts: projection.artifacts.allIds.length,
        chats: projection.chats.allIds.length,
        deletedArtifacts: projection.deletedArtifacts.allIds.length,
        treeNodes: Object.keys(projection.tree.nodeById).length,
      };
    },
  });
  settleReplicaData();

  // ── Sequencing ────────────────────────────────────────────────────────────

  /**
   * Drain both write paths after a reconnect settles.
   *
   * Gated on the transport being open AND this cycle having its root snapshot:
   * a drain before the snapshot would ship bytes against a role the host has
   * not confirmed, which is the fail-open half of the permission gate.
   */
  function drainWritePathsAfterReconnect(): void {
    if (control.facts.transportStatus() !== "open") return;
    if (!control.facts.hasFreshRootSnapshotForOpenCycle()) return;
    if (installedArm === "lanes" && !control.facts.isWritableRole()) return;
    tier.flushAllPending();
    if (canSendWithArtifactRecords()) commandQueue.retryPending();
  }

  function hasCurrentArtifactRecords(): boolean {
    if (installedArm !== "lanes" || currentArtifactRecordMode !== null)
      return true;
    if (laneArm.requiresMatchedArtifactMode()) return false;
    return !hasUsedState2Records || hasCurrentLegacyRecordsAfterDowngrade();
  }

  function hasCurrentLegacyRecordsAfterDowngrade(): boolean {
    return (
      hasUsedState2Records &&
      !laneArm.requiresMatchedArtifactMode() &&
      legacyRecordsAuthority !== null &&
      legacyRecordsAuthority === statusAuthority
    );
  }

  function canSendWithArtifactRecords(): boolean {
    return (
      hasCurrentArtifactRecords() &&
      ((!hasUsedState2Records && !laneArm.requiresMatchedArtifactMode()) ||
        control.facts.isWritableRole())
    );
  }

  function rereadPoolRecordsAfterResume(): void {
    // A pool resume can be followed by replay deltas. If the subscribe was
    // already in flight when an adoption was prepared, ask for a full records
    // answer before sending.
    if (!onPool || !hasCarriedWritesToSend()) return;
    environment.scheduler.scheduleMicrotask(() => {
      if (
        !isDisposed() &&
        !taskFenced &&
        !transportDetached &&
        recordsAuthority === null &&
        hasCarriedWritesToSend()
      )
        laneArm.reopenRecordsTransport();
    });
  }

  function publishArtifactRecordMode(
    mode: Omit<ArtifactRecordMode, "replicaGeneration"> | null,
  ): void {
    const controlState = control.sink.read();
    const next =
      mode !== null &&
      !taskFenced &&
      !transportDetached &&
      !laneRefused &&
      !controlState.accessLost &&
      controlState.epicDeleted === null
        ? { ...mode, replicaGeneration: replicaGenerationCounter }
        : null;
    if (next?.cycle === currentArtifactRecordMode?.cycle) return;
    currentArtifactRecordMode = next;
    laneOutcomes.followRecordMode();
    const recoveredVersion =
      next !== null &&
      controlState.snapshotFetchError?.code ===
        STATE_STREAM_VERSION_UNAVAILABLE;
    delivery.publish({
      artifactRecordMode: next,
      ...(recoveredVersion ? { snapshotFetchError: null } : {}),
    });
    if (next === null) return;
    if (taskArtifactModeUsesIndex(next)) hasUsedState2Records = true;
    noteTaskReady();
    // A synchronous control handler may run before the status and records
    // callbacks finish. Recheck this exact result at the drain.
    environment.scheduler.scheduleMicrotask(() => {
      if (currentArtifactRecordMode === next) drainWritePathsAfterReconnect();
    });
  }

  const laneArm = createEpicLaneArm({
    onRetainedRowsChanged: (size) => {
      laneRowSize = size;
      settleReplicaData();
    },
    epicId,
    environment,
    stateStreamClientFactory: (id, callbacks, resume, taskSelection) =>
      laneSelection.stateStreamClientFactory(
        id,
        {
          ...callbacks,
          // A records-only reseed carries both the reset and the replacement rows.
          onSnapshot: (frame) =>
            delivery.batch(() => callbacks.onSnapshot(frame)),
          onV2Frame: (frame) =>
            delivery.batch(() => {
              callbacks.onV2Frame?.(frame);
              if (frame.kind === "resumed") rereadPoolRecordsAfterResume();
            }),
          onResumed: (frame) => {
            callbacks.onResumed(frame);
            rereadPoolRecordsAfterResume();
          },
        },
        onPool ? () => (hasCarriedWritesToSend() ? null : resume()) : resume,
        taskSelection,
      ),
    statusStreamClientFactory: (id, callbacks) =>
      laneSelection.statusStreamClientFactory(id, {
        ...callbacks,
        onSnapshot: (frame, durability) => {
          // A positive loss on the epoch-changing frame must reach the old view.
          // A frame naming an artifact pair may not have answered the role yet.
          const roleMayBeUnanswered =
            "artifactPair" in frame && frame.artifactPair !== "none";
          permissionTransition =
            (!roleMayBeUnanswered &&
              grantedRole(frame.permissionRole) === null &&
              frame.deletion.state !== "unknown") ||
            frame.deletion.state === "deleted";
          try {
            delivery.batch(() => callbacks.onSnapshot(frame, durability));
          } finally {
            permissionTransition = false;
          }
        },
        onTransition: (frame, durability) => {
          permissionTransition =
            (frame.kind === "permissionChanged" &&
              grantedRole(frame.permissionRole) === null) ||
            frame.kind === "epicDeleted";
          rolePermissionTransition =
            frame.kind === "permissionChanged" &&
            grantedRole(frame.permissionRole) !== null;
          try {
            delivery.batch(() => callbacks.onTransition(frame, durability));
          } finally {
            permissionTransition = false;
            rolePermissionTransition = false;
          }
        },
      }),
    getCurrentUserId,
    isDisposed: () => isDisposed() || taskFenced || laneRefused,
    onArtifactRecordMode: publishArtifactRecordMode,
    onArtifactIndexNotice: (frame) => {
      const mode = currentArtifactRecordMode;
      if (
        mode?.pair === "state2Read1" &&
        mode.authorityEpoch === frame.authorityEpoch
      )
        delivery.publish({ artifactIndexNotice: { cycle: mode.cycle, frame } });
    },
    hasFreshStatusSnapshot: () =>
      control.facts.hasFreshRootSnapshotForOpenCycle(),
    taskSelectedState:
      laneSelection.taskSelectedState !== undefined
        ? {
            // The status lane's own grant in its current cycle, never the
            // retained confirmed role. It only opens the selected records
            // line; the role writes and the app use is the status+records
            // join in `reconcileLaneRole`.
            hasReadGrant: () =>
              statusRole !== null &&
              statusAuthority !== null &&
              control.facts.hasFreshRootSnapshotForOpenCycle(),
            indexSupport: () => laneSelection.support("epic.index.subscribe"),
            hasDeclarationProof: laneSelection.taskSelectedState,
          }
        : undefined,
    needsLegacyRecordsProof: () => hasUsedState2Records,
    onLegacyRecordsResumed: (authorityEpoch) => {
      legacyRecordsAuthority = authorityEpoch;
      drainWritePathsAfterReconnect();
    },
    onStateSlices: (slices) => {
      delivery.batch(() => {
        records.applyLaneState(slices);
      });
    },
    onStateLeadSnapshot: (authorityEpoch, resumed, wholeList) => {
      if (taskFenced) return;
      // Carried writes need the full records answer requested above.
      if (resumed && onPool && hasCarriedWritesToSend()) return;
      delivery.batch(() => {
        if (membershipLane.endReason !== null)
          membershipLane = { endReason: null };
        const membershipNeedsSnapshot = resumed && wholeList;
        if (artifactMembershipNeedsSnapshot !== membershipNeedsSnapshot) {
          artifactMembershipNeedsSnapshot = membershipNeedsSnapshot;
          delivery.publish({ artifactMembershipNeedsSnapshot });
        }
        if (!wholeList) failArtifactMembership();
        if (!resumed) records.publishLaneSnapshotLoaded();
        recordsAuthority = authorityEpoch;
        if (hasUsedState2Records && !laneArm.requiresMatchedArtifactMode())
          legacyRecordsAuthority = authorityEpoch;
        needsRecordsAfterSecurityReset = false;
        if (onPool && poolOpenStatus === "failed") {
          fenceTask("failed");
          return;
        }
        reconcileLaneRole();
      });
    },
    onControlEvent: (event) => {
      delivery.batch(() => {
        if (event.kind === "control-snapshot") {
          // The adapter restates permission immediately after this
          // boundary. Only guarded callbacks reach the join.
          setStatusAuthority(laneArm.observedAuthorityEpoch());
          // A current control snapshot settles stale overlays even
          // when the role cannot yet authorize a new action.
          control.noteControlSnapshot();
          if (event.role === null) {
            statusRole = null;
            reconcileLaneRole();
          }
          return;
        }
        if (event.kind === "permission-changed") {
          statusRole = grantedRole(event.role);
          if (statusRole === null && permissionTransition) {
            applyControlEvent(event);
            return;
          }
          // A demotion the status lane states applies before the join.
          if (statusRole !== null) {
            control.lowerConfirmedRole(statusRole);
            if (rolePermissionTransition) control.notePermissionChange();
          }
          reconcileLaneRole();
          return;
        }
        if (event.kind === "transport-status") applyLaneTransportStatus(event);
        else applyControlEvent(event);
      });
    },
    getWorkspaceContext: () => laneSelection.unaries.getWorkspaceContext(),
    // The status lane owns permissions. Workspace context can come
    // from a cached mirror with no role, or finish after a revocation;
    // it updates record metadata only. Unlike @1's earlyMeta bootstrap,
    // it must never overwrite the status lane's displayed role.
    //
    // This used to be the ONE lane callback that deliberately skipped
    // `noteInboundFrameApplied`, so that a unary answer a replacement
    // itself triggers could not clear the replacement's own guard. The
    // guard is keyed on the TRANSITION now and is never cleared by a
    // frame at all, so the hook - and the carve-out it needed - are both
    // gone. What that carve-out was working around is stated in full on
    // `replaceForAuthority`.
    onWorkspaceContext: (context) => {
      delivery.batch(() => {
        records.applyEarlyMeta(context);
      });
    },
    onReplacementRequested: (reason, transition) => {
      replaceForAuthority(reason, transition);
    },
    artifactStreamClientFactory: laneSelection.artifactStreamClientFactory,
    // The tier IS the seed authority: a body it does not hold offers
    // nothing, so the host answers with a full seed rather than a delta
    // against state this client threw away.
    readDocSeed: (artifactId) => tier.readDocSeedOffer(artifactId),
    readBodyPosition: (artifactId, docGuid) => {
      const { accessLost, epicDeleted } = control.sink.read();
      if (disposed || transportDetached || accessLost || epicDeleted !== null) {
        return null;
      }
      const { artifactRooms } = roomsSink.read();
      if (
        artifactRooms.onChainByArtifactId?.[artifactId] !== true ||
        artifactRooms.docGuidByArtifactId?.[artifactId] !== docGuid ||
        artifactRooms.readOnlyByArtifactId?.[artifactId] === true
      ) {
        return null;
      }
      return artifactRooms.bodyPublishedSeqByArtifactId?.[artifactId] ?? null;
    },
    onRoomEvent: (event, bodyMoved) => {
      if (taskFenced) return;
      if (bodyMoved) rooms.noteBodyMoved(event.artifactRoomId);
      if (bodyMoved && tier.holdsBody(event.artifactRoomId)) {
        // Retire the worker attachment and archive its basis. The renderer
        // keeps the mounted editor while the replacement lane opens.
        tier.invalidate(event.artifactRoomId, true);
        return;
      }
      if (
        event.kind === "room-snapshot" &&
        // A computer serves a document read only once the cloud has refused the
        // task. It is shown in place: a new session would only be refused.
        (onPool || (event.readOnly !== true && getCurrentUserId() !== null)) &&
        tier.replacesHeldBody(event.artifactRoomId, event.docGuid)
      ) {
        fenceTask("replace");
        return;
      }
      delivery.batch(() => {
        rooms.apply(event);
      });
    },
    onProbeSucceeded: () => {
      if (!onPool) installLanes();
    },
    onArtifactMembershipLaneEnded: endArtifactMembershipLane,
    onArtifactMembershipReadSettled: (applied) => {
      if (applied) settleArtifactMembershipRead(true);
      else failArtifactMembership();
    },
    onRequiredLaneUnsupported: applyRequiredLaneUnsupported,
  });

  let installedArm: EpicAdapterArm | null = null;
  let laneRefused = false;
  let awaitingFreshLaneSupport = false;
  let refusalRequiresProbeHandshake = false;
  let rejoiningRefusedLanes = false;
  let stopRefusalProbe: (() => void) | null = null;
  let unsubscribeLaneSupport: (() => void) | null = null;

  function settlePoolOpenDenial(): void {
    if (!poolOpenRecordsDenied || poolOpenStatus === "pending") return;
    const { accessLost, epicDeleted } = control.sink.read();
    if (!accessLost && epicDeleted === null) {
      applyControlEvent({ kind: "permission-changed", role: null });
    }
  }

  function endPoolOpenStatus(outcome: "closed" | "failed"): void {
    poolOpenStatus = outcome;
    settlePoolOpenDenial();
    if (
      outcome === "failed" &&
      !poolOpenRecordsDenied &&
      recordsAuthority !== null
    ) {
      fenceTask("failed");
    }
  }

  function applyPoolAccessDenied(ownsControlCycle: boolean): void {
    if (!ownsControlCycle) {
      if (!taskReady) {
        poolOpenRecordsDenied = true;
        settlePoolOpenDenial();
      }
      return;
    }
    if (!control.sink.read().accessLost)
      applyControlEvent({ kind: "permission-changed", role: null });
    if (!taskReady) fenceTask("failed");
  }

  function applyLaneTransportStatus(
    event: Extract<EpicControlEvent, { kind: "transport-status" }>,
  ): void {
    if (event.status === "closed") rejoiningRefusedLanes = false;
    if (event.continuity === null) {
      if (event.carriesRecords) {
        recordsAuthority = null;
        legacyRecordsAuthority = null;
      }
      if (event.ownsControlCycle) {
        setStatusAuthority(null);
        statusRole = null;
      }
      applyControlEvent({ kind: "control-snapshot", role: null });
      // A reconnect keeps the last confirmed role in force; a lane the
      // computer refuses for good does not.
      if (onPool && laneAccessRefused(event)) control.lowerConfirmedRole(null);
    }
    applyControlEvent(event);
    if (onPool) applyPoolLaneStatus(event);
    else if (laneAccessRefused(event) && !notFoundBeforeOpen(event))
      applyControlEvent({ kind: "permission-changed", role: null });
    if (event.status === "closed")
      endArtifactMembershipLane(
        event.reason?.kind === "fatalError"
          ? event.reason.details.code
          : "closed",
      );
  }

  /**
   * A new task is opened before its create reaches the computer, so its first
   * answer can be "not found". Nobody had access to lose then: the error alone
   * lets the access coordinator try again.
   */
  function notFoundBeforeOpen(
    event: Extract<EpicControlEvent, { kind: "transport-status" }>,
  ): boolean {
    return (
      event.reason?.kind === "fatalError" &&
      event.reason.details.code === "NOT_FOUND" &&
      control.sink.read().confirmedPermissionRole === null
    );
  }

  function laneAccessRefused(
    event: Extract<EpicControlEvent, { kind: "transport-status" }>,
  ): boolean {
    if (
      event.status !== "closed" ||
      event.reason?.kind !== "fatalError" ||
      event.reason.details.retryable === true
    )
      return false;
    const code = event.reason.details.code;
    return (
      code === "EPIC_ACCESS_DENIED" ||
      code === "EPIC_NOT_FOUND" ||
      code === "FORBIDDEN" ||
      code === "NOT_FOUND"
    );
  }

  function setStatusAuthority(authorityEpoch: string | null): void {
    statusAuthority = authorityEpoch;
    control.publishStatusAuthority(authorityEpoch);
  }

  function resetLaneRole(securityReset: boolean): void {
    recordsAuthority = null;
    statusRole = null;
    if (!securityReset) setStatusAuthority(null);
    needsRecordsAfterSecurityReset = securityReset;
    applyControlEvent({ kind: "control-snapshot", role: null });
  }

  function applyPoolLaneStatus(
    event: Extract<EpicControlEvent, { kind: "transport-status" }>,
  ): void {
    if (event.status !== "closed") return;
    const fatal = terminalFatalCode(event);
    if (fatal === "EPIC_ACCESS_DENIED") {
      if (event.ownsControlCycle || event.carriesRecords)
        applyPoolAccessDenied(event.ownsControlCycle);
      return;
    }
    // EPIC_NOT_FOUND is the pool's task-wide refusal. An independent status
    // failure can precede the records verdict, so leave records alive for it.
    if (!taskReady && event.ownsControlCycle && fatal !== "EPIC_NOT_FOUND") {
      endPoolOpenStatus(fatal === null ? "closed" : "failed");
      return;
    }
    if (fatal === "EPIC_NOT_FOUND") refusePoolTask(event);
    else if (
      fatal !== null ||
      (event.carriesRecords && poolOpenStatus === "failed")
    )
      fenceTask("failed");
  }

  /**
   * Only the task's computer serves a task the cloud does not hold yet or
   * holds in its old format. Without the field (an older pool), the refusal
   * stays one Retry may clear.
   */
  function refusePoolTask(
    event: Extract<EpicControlEvent, { kind: "transport-status" }>,
  ): void {
    const unavailable =
      event.reason?.kind === "fatalError"
        ? event.reason.details.taskUnavailable
        : undefined;
    if (unavailable === "not-in-cloud" || unavailable === "old-format")
      unservedCause = "task";
    fenceTask("refused");
  }

  /**
   * Ready once status and records answer for one authority under the status
   * lane's grant, and the task's artifact records are current.
   */
  function noteTaskReady(): void {
    if (
      taskFenced ||
      taskReady ||
      (onPool &&
        laneSelection.taskSelectedState !== undefined &&
        !servesConnectionLanes()) ||
      !hasCurrentArtifactRecords() ||
      statusRole === null ||
      statusAuthority === null ||
      statusAuthority !== recordsAuthority
    )
      return;
    taskReady = true;
    delivery.publish({ poolTaskStatus: "status-ready" });
  }

  function reconcileLaneRole(): void {
    const role =
      statusAuthority !== null && statusAuthority === recordsAuthority
        ? statusRole
        : null;
    if (role !== null) {
      refusalRequiresProbeHandshake = false;
      rejoiningRefusedLanes = false;
    }
    applyControlEvent({ kind: "control-snapshot", role });
    if (role !== null) {
      noteTaskReady();
      drainWritePathsAfterReconnect();
    } else if (needsRecordsAfterSecurityReset && statusRole !== null) {
      // A security change discarded the rows without changing the
      // authority. The still-open records stream owes no new snapshot.
      needsRecordsAfterSecurityReset = false;
      laneArm.reopenRecordsTransport();
    }
  }

  function fenceTask(outcome: "replace" | "failed" | "refused"): void {
    if (taskFenced) return;
    taskFenced = true;
    const unserved = outcome === "replace" ? null : unservedCause;
    if (onPool && outcome === "replace") {
      poolReplacementWriteEvidence = commandQueue
        .pending()
        .map((command): PoolReplacementWriteEvidence => {
          const { commandId } = command;
          const unsent = unsentPoolCommands.has(commandId);
          const proof = writeAdoptionBaselines.get(commandId) ?? null;
          return {
            command: {
              commandId,
              intent: command.intent,
              issuedAtMs: command.issuedAtMs,
              attempts: command.attempts,
              expectedEntityVersion: command.expectedEntityVersion,
            },
            ended: null,
            confirmed: proof?.kind === "lane" ? proof.confirmedTargets : [],
            dispatch: unsent ? "not-sent" : "sent-or-possibly-sent",
            baseline:
              unsent &&
              (proof?.kind !== "lane" ||
                (mayCarryOn(command) && !dependencyFailed.has(commandId)))
                ? proof
                : null,
          };
        });
    }
    delivery.batch(() => {
      publishArtifactRecordMode(null);
      records.overlay.interruptWriteSend();
      if (outcome !== "replace") abandonUnsentAdoptions();
      // A lane may be reporting this from inside its own callback.
      environment.scheduler.scheduleMicrotask(detachTransport);
      delivery.publish({
        poolTaskStatus: unserved === null ? outcome : "unserved",
        poolTaskUnserved: unserved,
        poolReplacementWriteEvidence,
      });
    });
  }

  function installLanes(): void {
    if (disposed || transportDetached || laneRefused) return;
    if (installedArm === null) {
      installedArm = "lanes";
      records.attachLaneHead();
      delivery.publish({ installedArm });
    }
    laneArm.attach();
  }

  /**
   * Whether the sockets serving this runtime are replaced as part of the
   * reset, so the transport legs may honestly go back to `connecting`.
   *
   * Enumerated rather than defaulted, for the reason `replacesThePositionSpace`
   * gives: a reason added later is a compile error here, and getting this
   * wrong in either direction is a stuck pill - "reconnecting" forever when
   * the legs are reset under sockets that never re-report, "synced" over a
   * dialing socket when they are kept under ones that were just detached.
   *
   *  - `manifest-changed` is the arm swap: `executeTransition` detaches the
   *    outgoing arm before this reset and attaches the incoming one after.
   *  - `host-repointed` moves the session to another host; nothing carries
   *    over, sockets included.
   *  - A client-origin reset is `requestFreshSnapshot`, which closes and
   *    reopens around the reset itself (it does not reach this function today,
   *    but the answer is the same).
   *
   * The three in-band authority reasons and `resume-too-old` arrive on
   * sessions that stay open.
   */
  function replacesTransportUnderReset(cause: ReplicaResetCause): boolean {
    if (cause.origin === "client") return true;
    switch (cause.reason) {
      case "manifest-changed":
      case "host-repointed":
        return true;
      case "authority-epoch-changed":
      case "security-epoch-changed":
      case "migration-completed":
      case "resume-too-old":
        return false;
    }
  }

  function keepsRecordsShown(cause: ReplicaResetCause): boolean {
    return reloadKeepsTask(cause, records.sink.read(), control.sink.read());
  }

  /**
   * Empty every plane, carrying the cause.
   *
   * The same sequence `requestFreshSnapshot` runs, minus the transport dance:
   * the caller owns the sockets, because a replacement closes BEFORE it
   * discards and opens AFTER, while a targeted authority reset does not close
   * at all.
   *
   * "Does not close at all" is why the control plane takes
   * `beginAuthorityReplacementCycle` for an in-band replacement and NOT
   * `beginFreshCycle`: the sessions stay open, and an open `StreamSession`
   * never re-reports `open`, so a leg reset to `connecting` on this path had
   * nothing left to move it and the pill sat on "Still reconnecting…" over a
   * healthy link. The one caller that DOES swap sockets under this reset -
   * `executeTransition`, which detaches the outgoing arm first and attaches
   * the incoming one after - takes the fresh cycle, because its replacement
   * sessions start from `connecting` and will report `open` themselves;
   * keeping the outgoing arm's `open` there would read as synced while the
   * new sockets are still dialing. {@link replacesTransportUnderReset} is the
   * split.
   */
  function resetAllPlanes(cause: ReplicaResetCause): void {
    const keepShown = keepsRecordsShown(cause);
    records.overlay.invalidateDeleteAssociations();
    resetLaneRole(
      cause.origin === "authority" && cause.reason === "security-epoch-changed",
    );
    legacyRecordsAuthority = null;
    if (taskReady) {
      taskReady = false;
      delivery.publish({ poolTaskStatus: null });
    }
    if (replacesTransportUnderReset(cause)) {
      control.beginFreshCycle(false);
    } else {
      control.beginAuthorityReplacementCycle(false);
    }
    records.replaceReplica(keepShown);
    laneArm.reset(cause);
    if (
      installedArm === "lanes" &&
      cause.origin === "authority" &&
      cause.reason === "authority-epoch-changed"
    ) {
      // Stop the former attachments immediately. Keep their local bodies until
      // the replacement seeds can reconcile them.
      laneArm.bodies.detachAll("superseded");
      rooms.invalidateBindings();
      rooms.project();
    } else {
      rooms.reset(cause);
    }
    // AFTER `rooms.reset`, which is the step that actually discards the
    // bodies. The arm decides whether this cause needs anything - only a
    // security-epoch replacement does, because it is the one authority-side
    // reason that empties the tier without moving the authority epoch the body
    // subscriptions are keyed on, so nothing downstream would reopen them.
    laneArm.rebuildBodiesAfterReset(cause);
    records.publishFreshCycle();
  }

  /**
   * A `resume-too-old` reseed: the records plane only.
   *
   * The state lane's contract distinguishes its two failure bases by HOW MUCH
   * they discard, and this is the smaller one: "`resumeTooOld` keeps the
   * replica's identity, so per-artifact body state stays valid and only the row
   * set re-seeds; `authorityEpochChanged` voids everything, bodies included."
   * Routing it through {@link resetAllPlanes} discarded the control snapshot
   * and every resident body anyway - and nothing owed them back. The authority
   * epoch did not move, so the still-open status and artifact subscriptions
   * have no new snapshot to send: the write gate stayed shut and open editors
   * stayed without bodies, indefinitely, while the state lane restored exactly
   * the one plane that was actually stale.
   *
   * Defined as {@link resetAllPlanes} MINUS exactly two steps, and the two it
   * keeps that look droppable are the point:
   *
   *  - `laneArm.reset(cause)` STAYS. It resets the arm's own state replica -
   *    the records plane's other half - so dropping it would leave the arm
   *    holding the old rows and watermark while the runtime's records plane is
   *    empty. Half a reseed is worse than none.
   *  - `control.beginAuthorityReplacementCycle()` and `rooms.reset(cause)`
   *    GO. They are the control snapshot and the bodies, and both are exactly
   *    what the state lane's contract says a `resumeTooOld` keeps.
   */
  function resetStateRecordsOnly(cause: ReplicaResetCause): void {
    recordsAuthority = null;
    legacyRecordsAuthority = null;
    delivery.batch(() => {
      records.replaceReplica(keepsRecordsShown(cause));
      laneArm.reset(cause);
      records.publishFreshCycle();
    });
  }

  /**
   * The status lane's new epoch, when the rows held here already belong to it.
   *
   * A records lane that held nothing before, as while its task is converted,
   * has no change to report: its first snapshot can land ahead of the status
   * snapshot that names the new epoch. Those rows are sent once, so they stay.
   */
  function resetControlOnly(): void {
    const authority = recordsAuthority;
    resetLaneRole(false);
    recordsAuthority = authority;
    control.beginAuthorityReplacementCycle(true);
  }

  function holdsNamedComputerBody(): boolean {
    return getCurrentUserId() !== null && tier.holdsNamedBody();
  }

  /**
   * An adapter asking for the replica to be rebuilt.
   *
   * COALESCED by construction: every lane routes here, and one transition
   * reported by several produces one rebuild. That is the design the seam names
   * - two lanes each asking once for one real epoch change is two true
   * statements, not two replacements.
   */
  function replaceForAuthority(
    reason: ReplicaReplacementReason,
    transition: ReplicaTransitionToken,
  ): void {
    if (disposed) return;
    if (reason === "resume-too-old") {
      resetStateRecordsOnly({ origin: "authority", reason });
      return;
    }
    // Keyed on the TRANSITION, not the reason, and that is what finally makes
    // the coalescing above true. Two earlier attempts were not:
    //
    //  - A reason cannot IDENTIFY an occurrence. The status lane calls a
    //    completing migration `"migration-completed"` while the state lane
    //    calls the same epoch change `"authority-epoch-changed"`, so that
    //    transition could not be collapsed at all.
    //  - A reason repeats, so a reason-keyed guard had to be CLEARED between
    //    genuine changes - and what cleared it was `noteInboundFrameApplied`,
    //    which the first lane's own accompanying snapshot runs microseconds
    //    later. `requestReplacement` and the `emit` that follows it are one
    //    synchronous adapter callback, so the guard was always spent before
    //    the other lane could report. The stamp-after-the-batch ordering below
    //    was a real fix for the replacement clearing its own guard through the
    //    republication, and it was only ever half the problem.
    //
    // A token names the occurrence, so nothing has to be cleared: the second
    // report of one transition matches, and a later transition simply does
    // not. Only the LAST token is kept, so an authority that returns to an
    // earlier epoch is still a new transition.
    if (replacementSettledForTransition === transition) return;
    replacementSettledForTransition = transition;
    if (
      (onPool || holdsNamedComputerBody()) &&
      taskReady &&
      !permissionTransition &&
      reason === "authority-epoch-changed"
    ) {
      fenceTask("replace");
      return;
    }
    const heldEpoch = laneArm.appliedCursor()?.authorityEpoch;
    // Once the status lane serves the epoch too, naming it again is a body
    // lane's refusal: the host has left that epoch, and its rows go.
    if (
      heldEpoch !== undefined &&
      heldEpoch !== statusAuthority &&
      transition === authorityEpochTransition(heldEpoch)
    ) {
      delivery.batch(resetControlOnly);
      return;
    }
    delivery.batch(() => {
      resetAllPlanes({ origin: "authority", reason });
      replicaGenerationCounter += 1;
    });
  }

  function artifactBodyDocKey(artifactId: string): string | null {
    return installedArm === "lanes" ? artifactId : null;
  }

  /** Both artifact pairs need status, a state major, and the body method. */
  function servesConnectionLanes(): boolean {
    return EPIC_LANE_METHODS.every(
      (method) => laneSelection.support(method) === "supported",
    );
  }

  function refusedLaneMethod(): (typeof EPIC_LANE_METHODS)[number] | undefined {
    return EPIC_LANE_METHODS.find(
      (method) => laneSelection.support(method) === "unsupported",
    );
  }

  function probeRefusedLanes(): void {
    if (stopRefusalProbe !== null) return;
    let handshakeSupportsLanes: boolean | null = null;
    let probeCycle = 0;
    let closeProbe: (() => void) | null = null;
    const stop = (): void => {
      if (stopRefusalProbe !== stop) return;
      stopRefusalProbe = null;
      closeProbe?.();
    };
    stopRefusalProbe = stop;
    // This subscription owns its reconnects. A new endpoint retires it, and
    // only its current handshake and a live status reply can lift the refusal.
    const probe = laneSelection.statusStreamClientFactory(epicId, {
      onHandshake: (supports) => {
        const verdicts = EPIC_LANE_METHODS.map(supports);
        handshakeSupportsLanes = verdicts.includes(null)
          ? null
          : verdicts.every((verdict) => verdict === true);
      },
      onSnapshot: () => {
        const cycle = probeCycle;
        environment.scheduler.scheduleMicrotask(() => {
          if (stopRefusalProbe !== stop || cycle !== probeCycle) return;
          if (handshakeSupportsLanes === true) recoverRefusedLanes(true);
          else if (
            handshakeSupportsLanes === null &&
            !refusalRequiresProbeHandshake &&
            servesConnectionLanes()
          )
            recoverRefusedLanes(true);
          else stop();
        });
      },
      onTransition: () => {},
      onConnectionStatus: (status, reason, _retryCause, continuity) => {
        const cycle = ++probeCycle;
        if (status !== "open") handshakeSupportsLanes = null;
        if (
          status !== "closed" &&
          !(status === "open" && handshakeSupportsLanes === false)
        )
          return;
        environment.scheduler.scheduleMicrotask(() => {
          if (stopRefusalProbe !== stop || cycle !== probeCycle) return;
          if (
            status === "closed" &&
            reason?.kind === "fatalError" &&
            reason.details.retryable !== true &&
            reason.details.code !== "INCOMPATIBLE"
          ) {
            // The probe is still parked, but the peer has now answered with
            // a task or transport verdict. Apply the ordinary status policy.
            refusalRequiresProbeHandshake = true;
            delivery.batch(() =>
              applyLaneTransportStatus({
                kind: "transport-status",
                status,
                continuity,
                reason,
                durabilityStatusNegotiated: true,
                ownsControlCycle: true,
                carriesRecords: false,
              }),
            );
          }
          stop();
        });
      },
    });
    if (stopRefusalProbe === stop) closeProbe = () => probe.close();
    else probe.close();
  }

  function recoverRefusedLanes(allSupported: boolean): void {
    awaitingFreshLaneSupport = false;
    laneArm.detach("superseded");
    laneRefused = false;
    rejoiningRefusedLanes = true;
    control.beginFreshCycle(true);
    if (allSupported) installLanes();
    else laneArm.probe();
    // Keep the newly negotiated transport evidence in place through attach.
    // Closing the probe can synchronously notify the support listener again.
    stopRefusalProbe?.();
  }

  function applySelection(): void {
    if (disposed || taskFenced || transportDetached) return;
    const allSupported = servesConnectionLanes();
    if (laneRefused) {
      if (refusalRequiresProbeHandshake || stopRefusalProbe !== null) return;
      // A repeated advertisement from the connection that just refused a
      // lane cannot open another attempt. Wait for capability to be withdrawn
      // and then established by a fresh handshake.
      if (!allSupported) awaitingFreshLaneSupport = true;
      else if (awaitingFreshLaneSupport) recoverRefusedLanes(true);
      return;
    }
    const refusedMethod = refusedLaneMethod();
    if (refusedMethod !== undefined) {
      if (onPool) {
        unservedCause = "lanes";
        fenceTask("failed");
        return;
      }
      const incompatibleMethods: readonly IncompatibleMethodDetails[] = [
        {
          method: refusedMethod,
          blocking: "no-bridge",
          clientCanonical: null,
          hostCanonical: null,
        },
      ];
      applyRequiredLaneUnsupported(
        refusedMethod === "epic.status.subscribe" ? "status" : "other",
        {
          code: "INCOMPATIBLE",
          reason: buildIncompatibleReason(incompatibleMethods),
          incompatibleMethods,
          upgradeGuidance: null,
        },
      );
      return;
    }
    if (allSupported) {
      installLanes();
    } else if (!onPool && installedArm === null) {
      // Method support can stay unknown over the relay. Start with the status
      // lane and keep any installed lanes during a reconnect's support reset.
      laneArm.probe();
    }
  }

  function applyRequiredLaneUnsupported(
    lane: "status" | "other",
    reason: FatalErrorDetails,
  ): void {
    if (disposed || taskFenced || transportDetached || laneRefused) return;
    if (onPool) {
      endArtifactMembershipLane(reason.code);
      unservedCause = "lanes";
      if (lane === "status" && !taskReady) {
        delivery.batch(() => endPoolOpenStatus("failed"));
      } else {
        fenceTask("failed");
      }
      return;
    }
    laneRefused = true;
    awaitingFreshLaneSupport = !servesConnectionLanes();
    delivery.batch(() => {
      // Subscribers may act on the index before the deferred close runs.
      publishArtifactRecordMode(null);
      applyLaneTransportStatus({
        kind: "transport-status",
        status: "closed",
        continuity: null,
        reason: { kind: "fatalError", details: reason, signInVerdict: null },
        durabilityStatusNegotiated: true,
        ownsControlCycle: true,
        carriesRecords: true,
      });
    });
    // Refusal can arrive inside a stream callback. End the subscriptions
    // without resetting the replicas or the work held for replay.
    environment.scheduler.scheduleMicrotask(() => {
      if (laneRefused && !disposed) laneArm.closeTransport();
    });
  }

  function isGuardedArtifactDelete(intent: EpicWriteCommandIntent): boolean {
    return (
      intent.kind === "delete-artifact" && intent.confirmedWitness !== undefined
    );
  }

  function isUnsentGuardedDelete(
    command: CommandRecord<EpicWriteCommandIntent>,
  ): boolean {
    return (
      command.mayHaveRun !== true && isGuardedArtifactDelete(command.intent)
    );
  }

  function endArtifactMembershipLane(reason: string): void {
    if (membershipLane.endReason !== null) return;
    membershipLane.endReason = reason;
    if (!laneArm.interruptArtifactMembershipRead()) failArtifactMembership();
  }

  function settleArtifactMembershipRead(applied: boolean): void {
    const request = membershipRead;
    membershipRead = null;
    request?.resolve(applied);
  }

  function failArtifactMembership(): void {
    settleArtifactMembershipRead(false);
    delivery.batch(() => {
      commandQueue.resolveAll(
        commandQueue.pending().flatMap((command) =>
          command.delivery === "queued" && isUnsentGuardedDelete(command)
            ? [
                {
                  commandId: command.commandId,
                  resolution: { kind: "abandoned" as const },
                },
              ]
            : [],
        ),
      );
    });
  }

  function startArtifactMembershipRead(): Promise<boolean> | null {
    if (membershipRead !== null) return membershipRead.promise;
    const request = Promise.withResolvers<boolean>();
    membershipRead = request;
    if (!laneArm.refreshArtifactMembership()) {
      settleArtifactMembershipRead(false);
      return null;
    }
    return request.promise;
  }

  function refreshArtifactMembership(): Promise<boolean> {
    if (
      disposed ||
      transportDetached ||
      taskFenced ||
      laneRefused ||
      membershipLane.endReason !== null
    )
      return Promise.resolve(false);
    if (
      currentArtifactRecordMode?.pair !== "state1" &&
      !artifactMembershipNeedsSnapshot
    )
      return Promise.resolve(false);
    return startArtifactMembershipRead() ?? Promise.resolve(false);
  }

  /**
   * Discard the replica and re-subscribe from scratch.
   *
   * The close/open split around the middle is deliberate: the re-subscribe
   * reads the seed offer, so the socket must be gone before coverage is
   * cleared and must not reopen until after - otherwise the host is handed an
   * offer naming state this client has just thrown away.
   */
  function requestFreshSnapshot(hostChanged: boolean): void {
    if (disposed || taskFenced || transportDetached) return;
    if (hostChanged) {
      if (laneRefused) {
        refusalRequiresProbeHandshake = true;
        stopRefusalProbe?.();
        probeRefusedLanes();
      }
      return;
    }
    if (rejoiningRefusedLanes) return;
    if (laneRefused) {
      if (stopRefusalProbe !== null) return;
      if (!refusalRequiresProbeHandshake && refusedLaneMethod() === undefined) {
        recoverRefusedLanes(servesConnectionLanes());
      } else {
        probeRefusedLanes();
      }
      return;
    }
    const cause: ReplicaResetCause = {
      origin: "client",
      intent: "fresh-snapshot-requested",
    };
    delivery.batch(() => {
      const keepShown = keepsRecordsShown(cause);
      // The verdicts of the connections being replaced say nothing about the
      // new ones.
      poolOpenStatus = "pending";
      poolOpenRecordsDenied = false;
      if (installedArm === "lanes") resetLaneRole(false);
      control.beginFreshCycle(false);
      // Close BEFORE discarding and open AFTER: the re-subscribe reads the
      // resume offer (a `@1` seed offer, or the lane's applied cursor), and an
      // offer taken before the discard would name state this client has just
      // thrown away.
      laneArm.closeTransport();
      records.replaceReplica(keepShown);
      laneArm.reset(cause);
      // The rooms plane's reset, carrying its PROVENANCE: nothing is wrong
      // upstream, the client asked. Naming an authority reason here (
      // `"resume-too-old"` is the tempting one) would put a fabricated
      // authority-side event into logs, telemetry and the replay harness, where
      // nothing downstream could tell it from a real one.
      rooms.reset(cause);
      records.publishFreshCycle();
      replicaGenerationCounter += 1;
    });
    laneArm.openTransport();
  }

  function detachTransport(): void {
    if (disposed || transportDetached) return;
    transportDetached = true;
    endArtifactMembershipLane("detached");
    stopRefusalProbe?.();
    tier.cancelCarryWaiters(undefined);
    rooms.cancelTakeoverSeedReads();
    // Fence incoming frames and end subscriptions while keeping the local
    // replica and its unsynced work available for the registry to retain.
    delivery.batch(() => {
      if (onPool && poolOpenRecordsDenied) endPoolOpenStatus("closed");
      if (installedArm === "lanes") resetLaneRole(false);
      records.detach();
      laneArm.detach("transport-only");
      control.noteTransportDetached();
    });
  }

  return {
    artifactRecordMode: () => currentArtifactRecordMode,

    start(): void {
      applySelection();
      unsubscribeLaneSupport = laneSelection.subscribeSupport(() => {
        applySelection();
        laneArm.syncTaskStateSelection();
        if (onPool && laneSelection.taskSelectedState !== undefined)
          noteTaskReady();
      });
    },

    discardUnsyncedEdits(): void {
      delivery.batch(() => {
        records.discardUnsyncedEdits(() => {
          const discardedSentRooms = tier.clearAllPending("discard");
          if (installedArm !== "lanes") return;
          for (const artifactId of discardedSentRooms) {
            laneArm.bodies.restartAfterDiscard(artifactId);
          }
        });
        rooms.republishAvailability();
      });
    },

    requestFreshSnapshot,
    refreshArtifactMembership,

    retryMigration(): void {
      if (disposed || taskFenced || transportDetached) return;
      if (control.migrationStatus() !== "error") return;
      // Migration can keep status open while the host withholds records.
      // The unary needs a live status leg, even before task access can join.
      if (control.sink.read().controlTransportStatus !== "open") {
        requestFreshSnapshot(false);
        // Keep Retry available until a real reopen begins.
        if (!laneRefused && control.migrationStatus() === "idle")
          control.markMigrationRetrying();
        return;
      }
      const retryToken = control.markMigrationRetrying();
      if (installedArm !== "lanes") {
        control.markMigrationRetryRefused(retryToken);
        return;
      }
      void laneSelection.unaries.retryMigration().catch(() => {
        control.markMigrationRetryRefused(retryToken);
      });
    },

    retryChatMigration(): void {
      if (disposed) return;
      // The chat migration rides `epic.status.subscribe@1.3`, which only the
      // lane arm subscribes to.
      if (installedArm !== "lanes") return;
      const binding = control.beginChatMigrationRetry();
      if (binding === null) return;
      // Either way the call is over. An answer on a binding lost since then
      // ends nothing: the loss already did, and a later press is its own.
      const settle = (): void => {
        if (!disposed) control.settleChatMigrationRetry(binding);
      };
      void laneSelection.unaries.retryChatMigration().then(settle, settle);
    },

    enqueueWriteCommand: (intent) =>
      commandQueue.enqueue({ intent, expectedEntityVersion: null }),
    adoptReplacementWrites,
    retryWriteCommand: (commandId) => {
      const command = commandQueue
        .pending()
        .find((pending) => pending.commandId === commandId);
      // The press may arrive late. A lane write queued or out has an attempt
      // already, and needs no other.
      if (
        command !== undefined &&
        laneAdmissionOf(command.intent) !== null &&
        command.delivery !== "unknown-outcome"
      ) {
        return;
      }
      records.overlay.markUnknownOutcomeRetrying(commandId);
      commandQueue.retry(commandId);
    },
    discardWriteCommand: (commandId) => commandQueue.discard(commandId),
    observeLanePins: (evidence) => laneOutcomes.observe(evidence),

    applyChatRecords: (recordRows, issuedAtSeq) => {
      records.applyChatRecords(recordRows, issuedAtSeq);
    },
    applyChatRecordTouches: (patches) => {
      records.applyChatRecordTouches(patches);
    },
    peekChatIngestSeq: () => records.peekChatIngestSeq(),
    markChatRecordListNotAuthoritative: () => {
      records.markChatRecordListNotAuthoritative();
    },
    markChatRecordListAuthoritative: () => {
      records.markChatRecordListAuthoritative();
    },
    noteChatRecordListCycle: (statusCycle) => {
      records.noteChatRecordListCycle(statusCycle);
    },
    applyConfirmedChatMutation: (mutation) => {
      records.applyConfirmedChatMutation(mutation);
    },
    applyUnlistedChatRows: (change) => {
      records.applyUnlistedChatRows(change);
    },
    applyChatRecordDeltas: (deltas) => {
      records.applyChatRecordDeltas(deltas);
    },
    reprojectForViewerChange: () => {
      records.project();
    },
    republishRecordsForCurrentUser: () => {
      // TWO publishes, deliberately un-batched: the closure republished the two
      // record tables through their own seams and then re-projected, and the
      // auth bridge that drives this is the one caller that observes both.
      records.republishRecordsForCurrentUser();
    },
    beginPendingChatCreation: (pending) => {
      records.beginPendingChatCreation(pending);
    },
    carryPendingChatCreations: (creations) => {
      records.carryPendingChatCreations(creations);
    },
    readPendingChatCreations: () => records.readPendingChatCreations(),
    carryProvisionalRecords: (chats, standIns) => {
      records.carryProvisionalRecords(chats, standIns);
    },
    retireProvisionalRecords: () => {
      records.retireProvisionalRecords();
    },
    clearPendingChatCreation: (chatId) => {
      records.clearPendingChatCreation(chatId);
    },
    expirePendingChatCreationForCloudRow: (row) => {
      records.expirePendingChatCreationForCloudRow(row);
    },

    beginRenameMutation: (nodeId, nextTitle) =>
      records.beginRenameMutation(nodeId, nextTitle),
    beginEpicTitleMutation: (nextTitle) =>
      records.beginEpicTitleMutation(nextTitle),
    beginReparentMutation: (nodeId, newParentId) =>
      records.beginReparentMutation(nodeId, newParentId),
    retirePendingMutation: (requestId, outcome) =>
      records.overlay.retire(requestId, outcome),
    isLatestRenameStamp: (nodeId, requestId) =>
      records.overlay.isLatestRenameStamp(nodeId, requestId),

    /**
     * PURE. This runs inside store selectors, so it must not materialize, touch
     * the LRU, reset a cooldown, or evict: an earlier attempt did all four and
     * made an unrelated store update able to extend a room's lifetime, and made
     * cap enforcement able to destroy an unpinned `Y.Doc` while a component
     * rendered earlier in the same pass was still holding its fragment.
     * Materialization belongs to `acquireArtifactBodyLease`.
     */
    getArtifactFragment(artifactId): Y.XmlFragment | null {
      if (rooms.availabilityOfArtifact(artifactId) !== "ready") return null;
      // `artifact.subscribe` serves each body addressed by its artifact id.
      const docKey = artifactBodyDocKey(artifactId);
      if (docKey === null) return null;
      const entry = tier.peek(docKey);
      if (entry === null) return null;
      return entry.doc.getXmlFragment(artifactBodyFragmentName(artifactId));
    },

    getArtifactBodyAwareness(artifactId): Awareness | null {
      if (rooms.availabilityOfArtifact(artifactId) !== "ready") return null;
      const docKey = artifactBodyDocKey(artifactId);
      if (docKey === null) return null;
      // Pure, for the same reason as `getArtifactFragment`.
      const entry = tier.peek(docKey);
      if (entry === null) return null;
      return entry.awareness;
    },

    getArtifactBodyAvailability(artifactId): EpicArtifactRoomAvailability {
      // No room lookup at all: availability is keyed by artifact on both arms.
      return rooms.availabilityOfArtifact(artifactId);
    },

    // `artifact.subscribe` serves one body per doc keyed by artifact id.
    getArtifactBodyDocKey: (artifactId) => artifactBodyDocKey(artifactId),
    getArtifactBodyAttachment: (docKey) => tier.statedAttachment(docKey),
    noteOfferedArtifactBodyAttachment: (docKey, attachment) =>
      tier.noteOfferedAttachment(docKey, attachment),
    getArtifactBodyWriteEpoch: () => tier.writeEpoch(),
    readArtifactBodyOwedSources: (docKey) => tier.readOwedSources(docKey),
    admitArtifactBodyUpdate: ({
      binding,
      docKey,
      docGuid,
      attachment,
      update,
      localSequence,
      rendererOwned,
      completion,
    }) => {
      if (disposed || installedArm !== "lanes" || docGuid === null) {
        return "refused";
      }
      if (
        roomsSink.read().artifactRooms.readOnlyByArtifactId?.[docKey] === true
      ) {
        if (completion === undefined && attachment !== undefined) {
          tier.noteRefusedReadOnlyEdit(docKey, attachment);
        }
        return "refused";
      }
      // The outgoing held editor keeps its live binding after detaching.
      // It can queue ordinary edits for the successor's source capture.
      if (completion !== undefined)
        return transportDetached
          ? "refused"
          : tier.admitReplay(docKey, completion, update, binding);
      return attachment === undefined
        ? "refused"
        : tier.admitLocalEdit(docKey, {
            docGuid,
            attachment,
            update,
            localSequence,
            rendererOwned,
            binding,
          });
    },

    encodeArtifactBodyColdState: (docKey) => tier.encodeColdState(docKey),
    artifactBodyPublishedSeq: (docKey) => rooms.publishedSeq(docKey),
    observeArtifactBodyDoc: (docKey, onUpdate) => {
      const entry = tier.peek(docKey);
      if (entry === null) return () => {};
      const handler = (update: Uint8Array): void => {
        onUpdate(update);
      };
      entry.doc.on("update", handler);
      return () => {
        entry.doc.off("update", handler);
      };
    },
    isArtifactBodyPinned: (docKey) => tier.isRoomPinnedByTierState(docKey),
    encodeArtifactBodyPeerAwareness: (docKey) =>
      tier.encodeRoomPeerAwareness(docKey),
    sendArtifactBodyAwareness: (docKey, frame, localClientId, docGuid) => {
      if (installedArm === "lanes" && tier.statedDocGuid(docKey) !== docGuid) {
        return;
      }
      tier.relayLocalAwareness(docKey, frame, localClientId);
    },
    observeArtifactBodyAwareness: (docKey, onFrame) =>
      tier.observeAwareness(docKey, onFrame),
    settleArtifactBodyColdState: (docKey, update, expectedDocGuid) =>
      tier.settleColdState(docKey, update, expectedDocGuid),
    pauseArtifactBodySending: (paused) =>
      tier.pauseSending(paused ? (docKey) => rooms.isOnChain(docKey) : null),
    settleBodyCarryOwners: (input) => tier.settleCarryOwners(input),
    retryArtifactBody: (artifactId, refusal) => {
      if (installedArm === "lanes") laneArm.bodies.retry(artifactId, refusal);
    },
    setArtifactPublishedSeqDemand: (artifactId, need) => {
      if (installedArm === "lanes") {
        laneArm.bodies.setPublishedSeqDemand(artifactId, need);
      }
    },
    cancelArtifactBodyCarryAvailability: (docKey) =>
      tier.cancelCarryAvailability(docKey),
    acceptArtifactBodyCarry: async (input, isCurrentTarget) => {
      const { artifactId, docGuid, generation } = input;
      // A read check needs the lane served, not writable.
      const readsOnly = input.admission === "read";
      function isCurrentAttachment(): boolean {
        const rooms = roomsSink.read().artifactRooms;
        return (
          !disposed &&
          !transportDetached &&
          installedArm === "lanes" &&
          rooms.docGuidByArtifactId?.[artifactId] === docGuid &&
          rooms.bodyGenerationByArtifactId?.[artifactId] === generation &&
          rooms.reconnectingByArtifactId?.[artifactId] !== true &&
          (readsOnly || rooms.readOnlyByArtifactId?.[artifactId] !== true) &&
          isCurrentTarget()
        );
      }
      if (
        !isCurrentAttachment() &&
        input.admission !== "commit" &&
        input.admission !== "cancel"
      ) {
        return false;
      }
      const settlement = tier.acceptExternalCarry(input, isCurrentAttachment);
      // Commit and cancel consume the exact reservation synchronously. It may
      // have been the only reason a terminal room still projected reconnecting.
      if (
        (input.admission === "cancel" || input.admission === "commit") &&
        roomsSink.read().artifactRooms.stateByArtifactId[artifactId] ===
          "unavailable"
      )
        rooms.republishAvailability();
      const accepted = await settlement;
      // Integration is a fact about the addressed generation, even after it
      // stops serving. The renderer fences publication and ACK separately.
      return accepted && (input.admission === "apply" || isCurrentAttachment());
    },
    readArtifactBodyTakeoverSeed: ({ artifactId, cursor }) =>
      disposed || transportDetached
        ? Promise.resolve(null)
        : rooms.readTakeoverSeed(artifactId, cursor),
    readArtifactBodySessionRecords: async ({
      artifactId,
      docGuid,
      sessions,
      heldSince,
    }) => {
      const readReceipts = () =>
        disposed || transportDetached || installedArm !== "lanes"
          ? null
          : rooms.seedReceipts(artifactId, docGuid);
      const asked = readReceipts();
      if (asked === null) return { records: [] };
      const answer = await laneArm.bodies.readSessionRecords(
        artifactId,
        docGuid,
        sessions,
        heldSince,
      );
      // An answer says what one opening of the document holds. Another opening
      // reads again.
      if (readReceipts() !== asked) return { records: [] };
      return {
        records: [...asked, ...answer.records],
        ...(answer.opening === undefined ? {} : { opening: answer.opening }),
        ...(answer.askAgain === true ? { askAgain: true as const } : {}),
        ...(answer.unreadableEntry === true
          ? { unreadableEntry: true as const }
          : {}),
        ...(answer.missingAsked === true
          ? { missingAsked: true as const }
          : {}),
      };
    },
    readArtifactBodyCarryManifest: (input) => {
      const manifest = tier.readCarryManifest(input);
      const root = recordsSink.read();
      return {
        ...manifest,
        bodyComplete: manifest.complete,
        complete:
          manifest.complete &&
          root.dirtyWatermarkStateVectorBase64 === null &&
          root.unsyncedQueueSize === 0 &&
          !root.writeCommands.some(epicWriteCommandOwesWork),
      };
    },
    readArtifactBodyReplaySource: (docKey, sourceDocGuid, targetDocGuid) =>
      tier.statedDocGuid(docKey) !== targetDocGuid
        ? null
        : tier.readReplaySource(docKey, sourceDocGuid),
    sendArtifactBodyUpdate: ({
      docKey,
      update,
      docGuid,
      localSequence,
      replay,
    }) => {
      if (replay !== undefined) {
        return docGuid !== null &&
          tier.settleReplay(docKey, {
            ...replay,
            targetDocGuid: docGuid,
            update: update.length === 0 ? null : update,
          })
          ? { kind: "sent" }
          : {
              kind: "dropped",
              reason: "artifact replay source was superseded",
            };
      }
      // THROUGH THE TIER ON BOTH ARMS. The tier holds the worker-side replica
      // of every body on every arm - only the TRANSPORT differs - and its own
      // update handler is what owns "send now versus queue for reconnect",
      // moves the dirty watermark, and puts the edit in the next seed offer.
      //
      // The lane arm used to call `laneArm.bodies.sendUpdate` directly, and
      // skipped all three. A body edited while its stream was reconnecting was
      // answered `queued` by a lane that queues nothing - the outcome is a
      // statement to the CALLER that it must retain the bytes, and no caller
      // does - so the main-thread document became the only copy of that edit,
      // the session could still report clean, and closing the tab before a
      // demotion lost it. The lane adapter says as much where it refuses:
      // "the plane that handed this over has already decided whether the bytes
      // are retained (a body edit) or may be lost".
      //
      // Routing here does not bypass the lane: the tier's handler sends
      // through `send` -> `sendOutbound`, which is exactly where the lane arm
      // reaches `bodies.sendUpdate`. One path, two transports, and the queue
      // in front of both.
      //
      // `sent` therefore means ACCEPTED FOR DELIVERY - on the wire or in the
      // tier's queue - rather than acknowledged, which is the question this
      // caller is actually asking: it is deciding whether it still owns the
      // bytes. `dropped` is the only answer that says it does, and it names
      // the one case where nothing took them: a cold room with no live doc to
      // apply to, where buffering would replay the edit on the next
      // materialize as though it had arrived from the host.
      return tier.relayLocalUpdate(docKey, update, docGuid, localSequence)
        ? { kind: "sent" }
        : { kind: "dropped", reason: "artifact room is not materialized" };
    },

    acquireArtifactBodyLease(artifactId): () => void {
      const docKey = artifactBodyDocKey(artifactId);
      if (docKey === null || disposed) return () => {};
      // A body subscription is created on demand. Register demand before
      // leasing the replica so the host's seed can complete the lease.
      const bodyDemanded = installedArm === "lanes";
      if (bodyDemanded) laneArm.bodies.ensureAttached(artifactId);
      const hadReplica = tier.peek(docKey) !== null;
      const grant = rooms.acquireLease(docKey);
      if (grant.kind === "unavailable") {
        // No tier lease was registered, so there is nothing to release there -
        // but the body demand above WAS taken, and must come back off or this
        // artifact stays subscribed for the session. Reached only for a
        // disposed tier.
        if (bodyDemanded) laneArm.bodies.release(artifactId, "superseded");
        return () => {};
      }
      if (!hadReplica && grant.kind === "granted") {
        // A newly materialized doc is a new fragment identity, so the editor
        // has to rebind. Availability is unchanged here - the room was already
        // `ready` - which is exactly why this needs its own invalidation
        // signal. Coalesced because opening a canvas takes one lease per tile.
        //
        // NOT on `"awaiting-seed"`: nothing came up, so nothing is bound and
        // there is no identity to invalidate. The snapshot that eventually
        // seeds this room bumps the epoch itself, through the rooms plane's
        // `"seeded"` outcome.
        rooms.scheduleBindingInvalidation();
      }
      // Released the same way from either lease-bearing arm - "if you got a
      // lease, you release it" - so a holder never has to know whether its
      // room had bytes when it asked.
      //
      // BOTH halves come off, and this closure is the only place that pairing
      // exists. Releasing the tier lease alone would leave the body lane
      // subscribed for the rest of the session and rebuilt on every later
      // epoch change - a leak that grows with every tile ever opened, and one
      // that is invisible because the tier, the projection and the tile all
      // look correct throughout.
      // IDEMPOTENT, and it has to be explicitly rather than by luck. The tier
      // lease guards itself internally, so double-invoking this closure used
      // to be harmless on that half - but `bodies.release` decrements a
      // ref-count, and a second call would take the count past this holder's
      // own demand and close a body stream another live lease is using. A
      // `finally` backstop firing after an early release is exactly that
      // shape, and it is a pattern this codebase already guards against
      // elsewhere.
      let released = false;
      return () => {
        if (released) return;
        released = true;
        grant.lease.release();
        if (bodyDemanded) laneArm.bodies.release(artifactId, "superseded");
      };
    },

    detachTransport,

    dispose(): void {
      if (disposed) return;
      disposed = true;
      stopRefusalProbe?.();
      // Transport first, replica second - the closure's order. Nothing may be
      // decoded into a doc that is about to be destroyed, and while the guards
      // above would already refuse it, "already refused" is a weaker property
      // than "the socket was gone first".
      laneArm.detach("disposed");
      settleArtifactMembershipRead(false);
      unsubscribeLaneSupport?.();
      unsubscribeLaneSupport = null;
      unsubscribeCommandQueue();
      laneOutcomes.dispose();
      commandQueue.dispose();
      attemptedHostByCommandId.clear();
      unsentPoolCommands.clear();
      writeAdoptionBaselines.clear();
      adoptedBeforeSend.clear();
      adoptedAttempts.clear();
      issueOrder.clear();
      dependencyFailed.clear();
      attemptedAdoptedId = null;
      releaseSettledAdoptionProofs();
      accounting.settleCommandOverlayBytes(0);
      records.dispose();
      control.dispose();
      rooms.dispose();
      accounting.unregisterBooks();
    },

    isDisposed,

    materializedArtifactRoomIds: () => tier.materializedIds(),
  };
}
