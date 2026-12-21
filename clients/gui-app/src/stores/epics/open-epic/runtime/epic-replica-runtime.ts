import type { BodyOwnerCoverage } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { STATE_STREAM_VERSION_UNAVAILABLE } from "@traycer/protocol/host-transport/remote/stream-codec";
import type {
  ArtifactBodyCarryManifest,
  ArtifactPublishedSeqDemand,
  BodyCutCoverage,
  BodyOffered,
  ArtifactBodyTakeoverSeed,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { RuntimeWorkerCallRequest } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ConfirmedChatMutation } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
/**
 * The composition root: the object the 3,600-line closure was cut into.
 *
 * It holds the three planes, the adapter that feeds them, and the ORDER they
 * run in. That last part is the whole point. The closure's ordering invariants
 * were recorded in prose - "read the dirty state before clearing the queue",
 * "adopt the role before re-projecting so the dead sweep's gate is up", "clear
 * the queues before publishing the new role" - and every one of them is now a
 * sequence of method calls in a named function, where a reader can see what
 * happens between two steps.
 *
 * It is deliberately thin everywhere else. It does not project, decode, or
 * evict; it owns the pieces that do. Anything richer here would recreate the
 * closure with a different indentation.
 *
 * ## The batch window, and where it is deliberately absent
 *
 * A wire frame can move more than one plane - a root snapshot settles records
 * AND control AND, on a viewer downgrade, the doc plane - and the closure wrote
 * each of those as ONE `set`. Zustand notifies every subscriber on every write
 * and each notification re-runs the selector of every mounted consumer in the
 * epic, so collapsing a multi-plane frame back to one write is a behaviour
 * requirement, not tidiness. `routeEvent` and the two multi-plane commands
 * (`requestFreshSnapshot`, `discardUnsyncedEdits`) open that window.
 *
 * Everything else does NOT, and that is equally deliberate. A doc mutation, a
 * record ingest and an overlay stamp each cost exactly one store write today,
 * and wrapping them would collapse writes the closure spent separately -
 * changing how often subscribers are woken in the other direction. The rule is
 * to match the closure's write count, not to minimise it.
 */
import * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { RecordListRecencyPatch } from "@traycer/protocol/host/epic/record-list-revision";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type {
  AdapterDetachReason,
  CommandIdFactory,
  CommandQueue,
  CommandRecord,
  CommandResolution,
  ReplicaReplacementReason,
  ReplicaResetCause,
  ReplicaTransitionToken,
  RuntimeEnvironment,
  RuntimeTimer,
  SendOutcome,
} from "@traycer-clients/shared/replica-runtime";
import {
  commandOwesWork,
  createCommandQueue,
  createTransactionalProjectionSink,
} from "@traycer-clients/shared/replica-runtime";
import { jsonByteLength } from "@/stores/replica-memory/json-bytes";
import type { RetainedValueSize } from "@/stores/replica-memory/retained-value-size";
import type { HotDocBudgetSink } from "@/stores/replica-memory/hot-doc-budget";
import type { EpicRuntimeAccountingPort } from "./epic-runtime-accounting-port";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import type { EpicDocRecordArms } from "../projection-helpers";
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
import type {
  EarlyMetaEpic,
  SnapshotMetaEpic,
} from "@traycer/protocol/host/epic/snapshot-meta";
import type { RetryChatMigrationResponse } from "@traycer/protocol/host/epic/lane-unaries";
import type {
  EpicControlEvent,
  EpicOutboundRequest,
  EpicRuntimeEvent,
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
  createArtifactRoomTier,
  type ArtifactBodyReplaySource,
  type ArtifactRoomColdSettlement,
  type ArtifactRoomColdState,
} from "./artifact-room-tier";
import { createEpicRecordsReplica, LOCAL_ORIGIN } from "./epic-records-replica";
import { createEpicRoomsReplica } from "./epic-rooms-replica";
import { createEpicControlReplica } from "./epic-control-replica";
import {
  createLegacyEpicStreamAdapter,
  type EpicStreamClientFactory,
} from "./legacy-epic-stream-adapter";
import type {
  ArtifactStreamClientFactory,
  EpicStateStreamClientFactory,
  EpicStatusStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import {
  createEpicLaneArm,
  type EpicLaneArm,
  type EpicLaneProbeOutcome,
} from "./epic-lane-arm";
import {
  readEpicAdapterVerdict,
  type EpicAdapterArm,
  type EpicAdapterVerdict,
  type EpicMethodSupportReader,
} from "./epic-adapter-selection";
import { planEpicAdapterTransition } from "./epic-adapter-lifecycle";
import {
  carriedLaneAdmission,
  classifyEpicWriteCommandFailure,
  isLaneWriteIntent,
  laneWriteTarget,
  laneWriteTouches,
  setsSameLaneField,
  withConfirmed,
  UNCONFIRMED_WRITE_EXPIRY,
  EpicWriteCommandTransportUnavailableError,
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
  readonly streamClientFactory: EpicStreamClientFactory;
  /**
   * Where the planes publish. Supplied by the consumer because delivery is a
   * consumer concern - a zustand `setState` today, a `postMessage` once the
   * runtime is in a worker.
   */
  readonly delivery: EpicRuntimeDelivery;
  readonly onBodyCutCoverage?: (coverage: BodyCutCoverage) => void;
  readonly onBodyOffered?: (offered: BodyOffered) => void;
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
   * Whether the epic doc is still a chat record SOURCE - read live, because
   * it is settled by what this host negotiated for `epic.listChatRecords` and
   * that arrives on its own schedule. Supplied by the composition root: the negotiated-manifest
   * registry is ambient main-thread state and must not be reached from inside
   * `runtime/`. See `EpicDocRecordArms`.
   */
  readonly getDocArm: () => EpicDocRecordArms;
  /**
   * Invoked when the host closes the epic stream with an `UNAUTHORIZED` fatal
   * error. Production wires this to `AuthService.revalidateCurrentContext()`.
   * May be `null` in tests that do not exercise the auth-recovery path.
   */
  readonly onAuthError: (() => void) | null;
  readonly commandIdFactory: CommandIdFactory;
  readonly writeCommandSender: EpicWriteCommandSender;
  /**
   * Everything the lane arm needs, or `null` when this caller cannot serve
   * lanes at all.
   *
   * ONE field rather than three, and nullable rather than three nullable
   * members, because the three are only ever meaningful together: a support
   * reader with no stream clients cannot open anything, and stream clients with
   * no support reader could never be selected. `null` is a fact about the
   * CALLER - a consumer that never built the clients - and it pins the arm to
   * legacy without the support reader ever being consulted.
   */
  readonly laneSelection: EpicLaneSelectionSources | null;
}

/** What a lane-capable composition supplies. All of it, or none. */
export interface EpicLaneSelectionSources {
  /**
   * This connection's negotiated support for the three lane methods, read LIVE.
   *
   * Selection is per CONNECTION: a host that upgrades under an open tab
   * reconnects advertising the lanes, and the tab moves to them. See
   * `epic-adapter-selection.ts` for why `"unknown"` is not a selection.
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
  /**
   * The two unaries that complete the lane surface.
   *
   * Inside `laneSelection` rather than beside it, under this interface's own
   * rule: they are only ever meaningful together with the three stream
   * factories. Both are unreachable on the legacy arm - `epic.subscribe@1`
   * carries the workspace context as its `earlyMeta` frame and the retry as a
   * client frame - so a caller that has one has all five, and `null` remains
   * one fact about the caller.
   */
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
  /**
   * The live root `Y.Doc`. A getter: a replica replacement mints a new one, and
   * a captured reference would observe a destroyed doc.
   */
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
  /**
   * The root replica's whole state, encoded for transfer into another session.
   *
   * A PORT over what two call sites do today as `Y.encodeStateAsUpdate(handle.doc)`
   * against a doc they reach directly. Introduced while the replica is still
   * in-process - "seams before relocation" - so the flip changes this port's
   * IMPLEMENTATION and not one call site.
   *
   * Async from the start for the same reason. A `Uint8Array` return would have
   * to become a `Promise` at the flip, and that is the signature change that
   * would then ripple through both callers' lifecycles at the worst moment.
   * Paying it here makes the flip a one-file change.
   */
  encodeRootState(): Promise<Uint8Array>;
  /**
   * Apply another session's encoded root state into this one.
   *
   * `asLocalEdit` is not a convenience: the two merge sites differ, and the
   * difference is load-bearing. The provider's replacement merge applies with
   * `LOCAL_ORIGIN` so the union routes through the replacement's normal
   * local-update path and unacknowledged edits survive for recovery; the
   * registry's retention merge applies with no origin, because a retained
   * buffer is not re-sending anything. Collapsing them would either strand
   * edits or re-send a whole document.
   *
   * Answers whether the update LANDED. `false` means the caller must treat the
   * edits as still living only in the source - see the merge sites.
   */
  applyRootUpdate(update: Uint8Array, asLocalEdit: boolean): Promise<boolean>;
  /**
   * Bumped every time the root replica is REPLACED. The consumer compares it to
   * decide whether the doc/awareness handles it publishes are still current -
   * those are live objects, not projections, so they cannot cross a sink.
   */
  replicaGeneration(): number;
  artifactRecordMode(): ArtifactRecordMode | null;

  /** Attach the projector and open the stream. Called once, after the consumer is live. */
  start(): void;

  // ── Local writes ────────────────────────────────────────────────────────
  applyLocalUpdate(updateBytes: Uint8Array): void;
  sendAwareness(awarenessBytes: Uint8Array): void;
  discardUnsyncedEdits(): void;
  requestFreshSnapshot(): void;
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
  /** Withdraw the record list's authority for a new viewer. */
  markChatRecordListNotAuthoritative(): void;
  applyChatRecordDelta(delta: ChatRecordDelta): void;
  applyConfirmedChatMutation(mutation: ConfirmedChatMutation): void;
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
  renameArtifact(artifactId: string, nextTitle: string): boolean;
  deleteArtifact(artifactId: string): boolean;
  reparentArtifact(artifactId: string, newParentId: string | null): boolean;
  setEpicTitle(nextTitle: string): boolean;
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
  readArtifactTitle(artifactId: string): string | null;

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
  encodeArtifactBodyColdState(docKey: string): ArtifactRoomColdState | null;
  /**
   * The live body doc's bytes for a room that states NO identity.
   *
   * The `@1` arm's rooms are exactly that: its adapter sets `docGuid: null` by
   * design, so `encodeArtifactBodyColdState` refuses them - "bytes whose
   * document cannot be identified cannot be safely settled back" - and before
   * the relocation nothing needed them, because `getArtifactFragment` returned
   * the tier's live doc BY REFERENCE.
   *
   * After the relocation the main thread must build its own doc, so the bytes
   * have to cross. This is that read, and it claims nothing: no guid is
   * invented (`artifact-room-tier.ts:325` forbids it), and the caller marks
   * the result forward-only so it is never settled back.
   *
   * `null` when the room is not materialized - there is no live doc to encode.
   */
  encodeArtifactBodyForwardOnly(docKey: string): Uint8Array | null;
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
   * splicing two histories - see `ArtifactRoomColdSettlement`.
   */
  settleArtifactBodyColdState(
    docKey: string,
    update: Uint8Array,
    expectedDocGuid: string,
  ): ArtifactRoomColdSettlement;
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
  hasAttachmentBytes(hash: string): boolean;
  readAttachmentBytes(
    hash: string,
    signal: AbortSignal,
  ): Promise<Uint8Array | null>;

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

export function createEpicReplicaRuntime(
  options: EpicReplicaRuntimeOptions,
): EpicReplicaRuntime {
  const {
    epicId,
    environment,
    streamClientFactory,
    delivery,
    accounting,
    getCurrentUserId,
    getDocArm,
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
  let poolStatusAuthority: string | null = null;
  let poolRecordsAuthority: string | null = null;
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
  /**
   * Named apart from the accessor it backs, so a reader is never asking whether
   * the method shadows the binding inside its own body.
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
  /**
   * Last snapshot's wire bytes, not a live encode of the resident doc.
   * Honest while `@1` is the wire: the floor is measured-not-evicted, and
   * the snapshot is the figure we actually received.
   */
  let rootSettledBytes = 0;
  let rootSettleIdleTimer: RuntimeTimer | null = null;
  let rootSettleMaxTimer: RuntimeTimer | null = null;
  const cancelRootSettle = (): void => {
    rootSettleIdleTimer?.cancel();
    rootSettleMaxTimer?.cancel();
    rootSettleIdleTimer = null;
    rootSettleMaxTimer = null;
  };
  const settleRoot = (): void => {
    cancelRootSettle();
    if (disposed) return;
    rootSettledBytes = Y.encodeStateAsUpdate(records.doc).byteLength;
    accounting.settleRootBytes(rootSettledBytes);
  };
  const resetRootCharge = (): void => {
    cancelRootSettle();
    if (disposed) return;
    rootSettledBytes = 0;
    accounting.settleRootBytes(0);
  };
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
      clearLocalWritePathsAndCoverage: () => {
        // Rooms first, then the root: the root's publish recomputes divergence,
        // and it has to see rooms that are already clear.
        tier.clearAllPending("permission-loss");
        records.clearLocalWritePaths();
      },
      drainWritePathsAfterReconnect: () => drainWritePathsAfterReconnect(),
      emitRootAwareness: () => records.emitCurrentAwareness(),
    },
    onAuthError,
    isDisposed,
  });

  /**
   * One outbound request, routed to the arm that is actually installed.
   *
   * Only the two BODY kinds are rerouted, and they are addressed by the tier's
   * doc key - the artifact id on the lane arm (see `artifactBodyDocKey`) - so
   * choosing the destination is the whole translation.
   *
   * The remaining three keep going to the `@1` adapter, which is where they
   * belong and where they can still be sent from: `retry-migration` serves a
   * modal that is a `@1` concept, and the root doc is not a write path on the
   * lane arm at all - that arm's records are typed rows and its writes go
   * through the command queue. If a root frame were ever produced there it
   * would reach a detached adapter and be dropped rather than misrouted, which
   * is the safe direction but not a guarantee this function makes.
   *
   * Returns the OUTCOME rather than discarding it, because on the lane arm a
   * caller's `canSend*` predicate is no longer sufficient to know a frame went
   * out. Epic-level facts say the SESSION may write; a body lane refuses
   * independently of them - it has no adapter yet, or no `docGuid` because no
   * snapshot has seeded it - and only the outcome carries that.
   */
  function sendOutbound(request: EpicOutboundRequest): SendOutcome {
    if (taskFenced) return { kind: "dropped", reason: "no-transport" };
    if (installedArm !== "lanes" || laneArm === null) {
      return adapter.send(request);
    }
    switch (request.kind) {
      case "room-update":
        return laneArm.bodies.sendUpdate(
          request.artifactRoomId,
          request.update,
        );
      case "room-awareness":
        return laneArm.bodies.sendAwareness(
          request.artifactRoomId,
          request.frame,
        );
      case "root-update":
      case "root-awareness":
      case "retry-migration":
        return adapter.send(request);
    }
  }

  const tier = createArtifactRoomTier({
    environment,
    session: control.facts,
    // Body writes go out on the arm that is installed. On `@1` they ride the
    // one epic stream; on the lane arm each body has its own subscription and
    // its own `docGuid` write guard, so sending them down the legacy adapter
    // would post them to a socket that arm never opened.
    send: (request) => sendOutbound(request),
    // The GATED form: these fire on every keystroke-level room edit and every
    // inbound room frame, and the closure gated them for that reason.
    onDivergenceChanged: () => records.refreshDivergence(),
    onBodyCutCoverage: (coverage) => options.onBodyCutCoverage?.(coverage),
    onBodyOffered: (offered) => options.onBodyOffered?.(offered),
    onSentBatchRevoked: (artifactId) => {
      if (installedArm === "lanes")
        laneArm?.bodies.retireAfterPermissionLoss(artifactId);
    },
    isDisposed,
    budget: budgetSink,
  });

  const rooms = createEpicRoomsReplica({
    environment,
    retainBodySyncOnSeed: onPool,
    session: control.facts,
    tier,
    sink: roomsSink,
    publishDivergence: () => records.publishDivergence(),
    isDisposed,
    // Which artifacts a body-doc key covers, per arm.
    //
    // On the LANE arm the key IS the artifact - `artifact.subscribe` serves one
    // body per doc - so the fan-out is the identity. It must not fall through
    // to the mapping below: that arm's artifacts carry `artifactRoomId: null`
    // (the wire omits the field), so the filter would match nothing, and since
    // `deriveAvailability` fans out through here for EVERY key, an empty answer
    // would publish an empty availability map - every body reading as never
    // ready, on the arm that is meant to be indistinguishable from `@1`.
    //
    // Answering before the artifact appears in the slice is deliberate and is
    // the same retention `@1` gets: the value is published, and a consumer
    // looking up its own id finds it the moment that id exists.
    //
    // On the `@1` arm a room hosts MANY bodies, so the mapping is real. Read
    // off the records plane's PUBLISHED artifacts slice rather than the root
    // doc: it is the runtime's own projection, so this stays
    // worker-relocatable, and it is the value every consumer already agrees on.
    artifactIdsForRoom: (artifactBodyDocKeyValue) => {
      if (installedArm === "lanes") return [artifactBodyDocKeyValue];
      const artifacts = records.sink.read().artifacts;
      return artifacts.allIds.filter(
        (id) => artifacts.byId[id].artifactRoomId === artifactBodyDocKeyValue,
      );
    },
  });

  const records = createEpicRecordsReplica({
    epicId,
    onRootDocChanged: (updateBytes) => {
      if (disposed) return;
      accounting.chargeRootProvisional(updateBytes);
      // Each edit adds only its received update. A whole-doc encode is paid
      // after a quiet burst or at most once per two seconds under a continuous
      // stream, never on the edit's synchronous path. The maximum delay also
      // ensures provisional growth eventually wakes global byte eviction.
      rootSettleIdleTimer?.cancel();
      rootSettleIdleTimer = environment.scheduler.schedule(250, settleRoot);
      rootSettleMaxTimer ??= environment.scheduler.schedule(2_000, settleRoot);
    },
    onRootDocReplaced: resetRootCharge,
    onRetainedRowsChanged: (size) => {
      recordRowSize = size;
      settleReplicaData();
    },
    onRetainedOverlayChanged: (size) => {
      metadataOverlaySize = size;
      settleReplicaData();
    },
    // Published from HERE because the control slice is the runtime's; the
    // records replica owns the doc but its sink is typed to the records slice.
    onHeldAttachmentsChanged: (heldAttachmentHashes) => {
      options.delivery.publish({ heldAttachmentHashes });
    },
    environment,
    session: control.facts,
    sink: recordsSink,
    getCurrentUserId,
    getDocArm,
    send: (request) => {
      sendOutbound(request);
    },
    divergentRoomIds: () => tier.divergentRoomIds(),
    isDisposed,
    commandIdFactory,
    onCommandReconciled: (commandId, outcome, via) => {
      reconcileWriteCommand(commandId, outcome, via);
    },
  });

  const adapter = createLegacyEpicStreamAdapter({
    epicId,
    streamClientFactory,
    readSeedOffer: () => records.readSeedOffer(),
    isDisposed,
  });
  metadataOverlaySize = records.overlay.retainedSize();

  function applyControlEvent(event: EpicControlEvent): void {
    if (
      (event.kind === "permission-changed" && event.role === null) ||
      event.kind === "epic-deleted"
    )
      publishArtifactRecordMode(null);
    control.apply(event);
    if (
      installedArm === "lanes" &&
      (event.kind === "control-snapshot" ||
        event.kind === "permission-changed") &&
      control.facts.isWritableRole()
    ) {
      laneArm?.bodies.reopenAfterPermissionGrant();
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
      accept: () => !disposed && poolReplacementWriteEvidence === null,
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
        if (
          transportDetached ||
          taskFenced ||
          control.facts.transportStatus() !== "open" ||
          !control.facts.hasFreshRootSnapshotForOpenCycle() ||
          !canSendWithArtifactRecords()
        ) {
          throw new EpicWriteCommandTransportUnavailableError();
        }
        const hostId = writeCommandSender.currentHostId();
        if (hostId === null) {
          throw new EpicWriteCommandTransportUnavailableError();
        }
        const laneVerdict = laneSendVerdict(command);
        if (laneVerdict !== null) return laneVerdict;
        if (!prepareWriteSend(command)) return { kind: "abandoned" };
        attemptedHostByCommandId.set(command.commandId, hostId);
        unsentPoolCommands.delete(command.commandId);
        return deliverWriteCommand(command);
      },
    });

  function finishDeleteSend(
    command: CommandRecord<EpicWriteCommandIntent>,
    confirmed: boolean,
  ): void {
    if (
      command.intent.kind !== "delete-artifact" ||
      taskFenced ||
      transportDetached
    )
      return;
    records.overlay.finishDelete(command.commandId, confirmed);
  }

  const laneOutcomes = createLaneWriteOutcomes({
    environment,
    queue: commandQueue,
    scope: () =>
      currentArtifactRecordMode?.pair === "state2Index1"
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
      currentArtifactRecordMode?.pair === "state2Index1" &&
      currentArtifactRecordMode.authorityEpoch === authorityEpoch
    );
  }

  /**
   * A lane write's send guard, behind the records gate, which holds every
   * write while the task's records are not current. Once they are, a lane
   * write whose record mode is no longer the current one is refused: the task
   * now reads its records another way, as after a fall back to state 1, or
   * under another authority. What the evidence already received supersedes
   * settles instead of being sent, and a move whose destination path it
   * contradicts is abandoned. `null` sends it, and main checks it once more
   * as the request goes out.
   */
  function laneSendVerdict(
    command: CommandRecord<EpicWriteCommandIntent>,
  ): CommandResolution | null {
    const authorityEpoch = laneOutcomes.authorityOf(command);
    if (authorityEpoch === null) return null;
    if (!laneModeAdmits(authorityEpoch)) return { kind: "abandoned" };
    return laneOutcomes.beforeSend(command);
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
      const witness = intent.confirmedWitness;
      if (
        witness?.taskId === epicId &&
        witness.artifact.id === intent.artifactId
      ) {
        records.overlay.beginDelete(command.commandId, witness);
      }
    }
    laneOutcomes.sent(command);
    try {
      const result = await writeCommandSender.send(
        command.commandId,
        command.intent,
        command.attempts,
      );
      // Before the queue publishes the commit this returns.
      laneOutcomes.applied(command, result.lane);
      finishDeleteSend(command, result.deleted === true);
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
    const { commandId } = command;
    if (!adoptedBeforeSend.has(commandId) && attemptedAdoptedId !== commandId) {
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
      recordsAuthority: poolRecordsAuthority,
      revision: laneArm?.artifactRevision(intent.artifactId) ?? null,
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
          sent.recordsAuthority === poolRecordsAuthority &&
          sent.revision !== null &&
          laneArm?.artifactRevision(sent.intent.artifactId) === sent.revision,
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
   * confirmed on (`confirmed`), to each write of `later` of its field: to the
   * write's proof for a replacement, and to its judgement here for one
   * carried here, so they hold after the committed write leaves the queue.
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
      laneOutcomes.confirm(commandId, values);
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
      poolRecordsAuthority === null ||
      poolRecordsAuthority !== poolStatusAuthority
    ) {
      throw new EpicWriteCommandTransportUnavailableError();
    }
    const baseline = writeAdoptionBaselines.get(command.commandId);
    // A carried lane write's proof is its enqueue evidence, which main checks
    // against this session's own pins as each request goes out. The authority
    // it was bound to must still be the one status and records answer for.
    if (baseline?.kind === "lane") {
      return (
        laneOutcomes.authorityOf(command) === poolRecordsAuthority &&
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
            poolRecordsAuthority === laneAuthority &&
            poolStatusAuthority === laneAuthority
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
    measureRootBytes: () => rootSettledBytes,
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
   * A landed root snapshot, in the exact order the closure ran it.
   *
   * Two orderings here are load-bearing and neither is expressible as a
   * dependency between the planes:
   *
   *  1. The divergence is read INSIDE `ingestSnapshot`, before the unsynced
   *     queue is cleared, because it is the state the landing settles ON.
   *  2. The role is adopted BEFORE the re-projection, because the projection
   *     runs the overlay's dead sweep and that sweep's gate reads this cycle's
   *     snapshot freshness. Re-projecting first would judge every pending chain
   *     against a replica whose authority had not been declared yet.
   */
  function applyRootSnapshot(meta: SnapshotMetaEpic, update: Uint8Array): void {
    const divergence = records.ingestSnapshot(meta, update);
    cancelRootSettle();
    rootSettledBytes = update.byteLength;
    accounting.settleRootBytes(update.byteLength);
    control.adoptSnapshotRole(grantedRole(meta.permissionRole));
    records.publishSnapshotLanded(meta, divergence);
    // The mapping half of the availability fan-out. A `@1` room reports `ready`
    // independently of any snapshot, so a room frame can arrive BEFORE the
    // artifacts that live in it exist - the room-keyed value was retained and
    // becomes visible only now, when the artifacts naming that room appear.
    // Gated inside, so a snapshot that moved no artifact costs no publish.
    rooms.republishAvailability();
    control.noteSnapshotLanded(grantedRole(meta.permissionRole));
    if (!control.facts.isWritableRole()) {
      // Fail closed: a client whose role the snapshot revoked keeps no body
      // state at all. The divergence republish is unconditional
      // because the closure's write here was.
      rooms.dropAllOnViewerDowngrade();
      records.publishDivergence();
      return;
    }
    if (control.facts.transportStatus() === "open") {
      tier.flushAllPending();
      commandQueue.retryPending();
    }
  }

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
    records.flushPendingRootUpdates();
    tier.flushAllPending();
    if (canSendWithArtifactRecords()) commandQueue.retryPending();
    records.emitCurrentAwareness();
  }

  function hasCurrentArtifactRecords(): boolean {
    if (installedArm !== "lanes" || currentArtifactRecordMode !== null)
      return true;
    if (laneArm?.requiresMatchedArtifactMode() === true) return false;
    return !hasUsedState2Records || hasCurrentLegacyRecordsAfterDowngrade();
  }

  function hasCurrentLegacyRecordsAfterDowngrade(): boolean {
    return (
      hasUsedState2Records &&
      laneArm?.requiresMatchedArtifactMode() !== true &&
      legacyRecordsAuthority !== null &&
      legacyRecordsAuthority === poolStatusAuthority
    );
  }

  function canSendWithArtifactRecords(): boolean {
    return (
      hasCurrentArtifactRecords() &&
      ((!hasUsedState2Records &&
        laneArm?.requiresMatchedArtifactMode() !== true) ||
        control.facts.isWritableRole())
    );
  }

  function rereadPoolRecordsAfterResume(): void {
    // Replaying a cursor leaves the retained view in place until its deltas
    // land. A carried write needs a complete answer before the send gate.
    if (!onPool || !hasCarriedWritesToSend()) return;
    environment.scheduler.scheduleMicrotask(() => {
      if (
        !isDisposed() &&
        !taskFenced &&
        !transportDetached &&
        poolRecordsAuthority === null &&
        hasCarriedWritesToSend()
      )
        laneArm?.reopenRecordsTransport();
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
    if (next.pair === "state2Index1") hasUsedState2Records = true;
    noteTaskReady();
    // A synchronous control handler may run before the status and records
    // callbacks finish. Recheck this exact result at the drain.
    environment.scheduler.scheduleMicrotask(() => {
      if (currentArtifactRecordMode === next) drainWritePathsAfterReconnect();
    });
  }

  // ── Adapter selection ─────────────────────────────────────────────────────
  //
  // Which arm serves this connection, and what happens when that changes. The
  // DECISION is `epic-adapter-selection.ts`, the ORDERED STEPS are
  // `epic-adapter-lifecycle.ts`, and this is the only place that executes them -
  // so the mid-session upgrade every long-lived tab hits exactly once has one
  // implementation rather than one per caller.

  const laneArm: EpicLaneArm | null =
    laneSelection === null
      ? null
      : createEpicLaneArm({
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
                    if (frame.kind === "resumed")
                      rereadPoolRecordsAfterResume();
                  }),
                onResumed: (frame) => {
                  callbacks.onResumed(frame);
                  rereadPoolRecordsAfterResume();
                },
              },
              onPool
                ? () => (hasCarriedWritesToSend() ? null : resume())
                : resume,
              taskSelection,
            ),
          statusStreamClientFactory: (id, callbacks) =>
            laneSelection.statusStreamClientFactory(id, {
              ...callbacks,
              onSnapshot: (frame, durability) => {
                // A positive loss on the epoch-changing frame must reach the old view.
                const roleMayBeUnanswered =
                  "artifactPair" in frame && frame.artifactPair !== "none";
                permissionTransition =
                  (!roleMayBeUnanswered &&
                    grantedRole(frame.permissionRole) === null) ||
                  frame.deletion.state === "deleted";
                try {
                  delivery.batch(() => {
                    callbacks.onSnapshot(frame, durability);
                    poolStatusAuthority = frame.authorityEpoch;
                    noteTaskReady();
                    if (
                      (onPool && hasCarriedWritesToSend()) ||
                      hasCurrentLegacyRecordsAfterDowngrade()
                    )
                      drainWritePathsAfterReconnect();
                  });
                } finally {
                  permissionTransition = false;
                }
              },
              onTransition: (frame, durability) => {
                permissionTransition =
                  (frame.kind === "permissionChanged" &&
                    grantedRole(frame.permissionRole) === null) ||
                  frame.kind === "epicDeleted";
                try {
                  delivery.batch(() =>
                    callbacks.onTransition(frame, durability),
                  );
                } finally {
                  permissionTransition = false;
                }
              },
            }),
          getCurrentUserId,
          isDisposed: () => isDisposed() || taskFenced,
          onArtifactRecordMode: publishArtifactRecordMode,
          hasFreshStatusSnapshot: () =>
            control.facts.hasFreshRootSnapshotForOpenCycle(),
          taskSelectedState:
            laneSelection.taskSelectedState !== undefined
              ? {
                  hasReadGrant: () =>
                    control.facts.hasFreshRootSnapshotForOpenCycle() &&
                    control.facts.permissionRole() !== null,
                  servesIndex: () =>
                    laneSelection.support("epic.index.subscribe") ===
                    "supported",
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
          // The lane arm's half of what `applyRootSnapshot` does on `@1`: the
          // control half (adopting the role, which opens the write gate) rides
          // the status lane's own snapshot boundary, and this is the records
          // half. Split across the two lanes because the two facts arrive on
          // two subscriptions - which is exactly why neither could be left
          // implicit in a call the way `@1` leaves both.
          onStateLeadSnapshot: (authorityEpoch) => {
            if (taskFenced) return;
            delivery.batch(() => {
              records.publishLaneSnapshotLoaded();
              poolRecordsAuthority = authorityEpoch;
              if (
                hasUsedState2Records &&
                laneArm?.requiresMatchedArtifactMode() !== true
              )
                legacyRecordsAuthority = authorityEpoch;
              if (onPool && poolOpenStatus === "failed") {
                fenceTask("failed");
                return;
              }
              noteTaskReady();
              if (
                (onPool && hasCarriedWritesToSend()) ||
                hasCurrentLegacyRecordsAfterDowngrade()
              )
                drainWritePathsAfterReconnect();
            });
          },
          onControlEvent: (event) => {
            delivery.batch(() => {
              if (
                (onPool || hasUsedState2Records) &&
                event.kind === "transport-status"
              )
                invalidateRecordsAndStatusProof(event);
              applyControlEvent(event);
              if (
                event.kind !== "transport-status" ||
                event.status !== "closed"
              )
                return;
              const reason = event.reason;
              const fatal =
                reason?.kind === "fatalError" &&
                reason.details.retryable !== true
                  ? reason.details.code
                  : null;
              if (onPool) applyPoolLaneClose(event, fatal);
              else if (
                (event.ownsControlCycle || event.carriesRecords) &&
                (fatal === "FORBIDDEN" || fatal === "NOT_FOUND")
              )
                applyControlEvent({ kind: "permission-changed", role: null });
            });
          },
          getWorkspaceContext: () =>
            laneSelection.unaries.getWorkspaceContext(),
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
          artifactStreamClientFactory:
            laneSelection.artifactStreamClientFactory,
          // The tier IS the seed authority: a body it does not hold offers
          // nothing, so the host answers with a full seed rather than a delta
          // against state this client threw away.
          readDocSeed: (artifactId) => tier.readDocSeedOffer(artifactId),
          readBodyPosition: (artifactId, docGuid) => {
            const { accessLost, epicDeleted } = control.sink.read();
            if (
              disposed ||
              transportDetached ||
              accessLost ||
              epicDeleted !== null
            ) {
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
            return (
              artifactRooms.bodyPublishedSeqByArtifactId?.[artifactId] ?? null
            );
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
              (onPool || getCurrentUserId() !== null) &&
              tier.replacesHeldBody(event.artifactRoomId, event.docGuid)
            ) {
              fenceTask("replace");
              return;
            }
            delivery.batch(() => {
              rooms.apply(event);
            });
          },
          onProbeOutcome: (outcome) => {
            applyProbeOutcome(outcome);
          },
          onRequiredLaneUnsupported: (lane) => {
            applyRequiredLaneUnsupported(lane);
          },
        });

  let installedArm: EpicAdapterArm | null = null;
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
      poolRecordsAuthority !== null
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

  function invalidateRecordsAndStatusProof(
    event: Extract<EpicControlEvent, { kind: "transport-status" }>,
  ): void {
    if (
      event.carriesRecords &&
      ((event.status === "open" && event.continuity !== "continued") ||
        (hasUsedState2Records && event.continuity === null))
    ) {
      poolRecordsAuthority = null;
      legacyRecordsAuthority = null;
    }
    if (
      (!taskReady || hasUsedState2Records) &&
      event.ownsControlCycle &&
      event.continuity === null
    )
      poolStatusAuthority = null;
  }

  function applyPoolLaneClose(
    event: Extract<EpicControlEvent, { kind: "transport-status" }>,
    fatal: string | null,
  ): void {
    if (
      laneSelection?.taskSelectedState !== undefined &&
      fatal === STATE_STREAM_VERSION_UNAVAILABLE
    ) {
      // The status subscription still owns the task. A later offer can
      // carry its selected records line without replacing the replica.
      return;
    }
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

  function noteTaskReady(): void {
    if (
      taskFenced ||
      taskReady ||
      !hasCurrentArtifactRecords() ||
      !control.facts.isWritableRole() ||
      poolStatusAuthority === null ||
      poolStatusAuthority !== poolRecordsAuthority
    )
      return;
    taskReady = true;
    delivery.publish({ poolTaskStatus: "status-ready" });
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

  function attachArm(arm: EpicAdapterArm): void {
    if (arm === "legacy") {
      // Retire an outstanding capability probe first. On this path the probe
      // has just answered method-unsupported, so its status stream is a socket
      // held open for a question already settled; the arm's per-lane attach
      // state makes this a no-op when no probe ran.
      laneArm?.detach("superseded");
      // The doc head: the projector binds the root `Y.Doc` and the `@1` adapter
      // opens the one multiplexed socket.
      records.start();
      adapter.attach({
        environment,
        emit: routeEvent,
        // `@1` cannot report a resume outcome - see the adapter's module doc.
        reportResume: () => {},
        reportStatus: () => {},
        // Replacement on this line is client-initiated only: `@1` carries no
        // epoch, so there is no authority-side signal that could ask for one.
        requestReplacement: () => {},
      });
      return;
    }
    if (laneArm === null) return;
    records.attachLaneHead();
    laneArm.attach();
  }

  function detachArm(arm: EpicAdapterArm, reason: AdapterDetachReason): void {
    if (arm === "legacy") {
      adapter.detach(reason);
      return;
    }
    laneArm?.detach(reason);
  }

  /**
   * Close whatever this runtime has open, installed arm or not.
   *
   * The `installedArm === null` branch is the one worth naming: a connection
   * still being probed holds a status stream under NO arm, and a teardown that
   * only ever detached the installed arm would leave that socket open for the
   * lifetime of the client.
   */
  function detachWhateverIsOpen(reason: AdapterDetachReason): void {
    if (installedArm !== null) {
      detachArm(installedArm, reason);
      return;
    }
    laneArm?.detach(reason);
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
    records.overlay.invalidateDeleteAssociations();
    poolRecordsAuthority = null;
    legacyRecordsAuthority = null;
    poolStatusAuthority = null;
    if (taskReady) {
      taskReady = false;
      delivery.publish({ poolTaskStatus: null });
    }
    records.clearUnsyncedQueue();
    if (replacesTransportUnderReset(cause)) {
      control.beginFreshCycle();
    } else {
      control.beginAuthorityReplacementCycle();
    }
    records.replaceReplica();
    records.resetCoverage();
    laneArm?.reset(cause);
    if (
      installedArm === "lanes" &&
      cause.origin === "authority" &&
      cause.reason === "authority-epoch-changed"
    ) {
      // Stop the former attachments immediately. Keep their local bodies until
      // the replacement seeds can reconcile them.
      laneArm?.bodies.detachAll("superseded");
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
    laneArm?.rebuildBodiesAfterReset(cause);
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
   * No generation bump either, for the same reason. The generation asks every
   * consumer to rebuild, and a body that is still valid must not be.
   *
   * Defined as {@link resetAllPlanes} MINUS exactly two steps, and the two it
   * keeps that look droppable are the point:
   *
   *  - `laneArm?.reset(cause)` STAYS. It resets the arm's own state replica -
   *    the records plane's other half - so dropping it would leave the arm
   *    holding the old rows and watermark while the runtime's records plane is
   *    empty. Half a reseed is worse than none.
   *  - `control.beginAuthorityReplacementCycle()` and `rooms.reset(cause)`
   *    GO. They are the control snapshot and the bodies, and both are exactly
   *    what the state lane's contract says a `resumeTooOld` keeps.
   */
  function resetStateRecordsOnly(cause: ReplicaResetCause): void {
    poolRecordsAuthority = null;
    legacyRecordsAuthority = null;
    delivery.batch(() => {
      records.clearUnsyncedQueue();
      records.replaceReplica();
      records.resetCoverage();
      laneArm?.reset(cause);
      records.publishFreshCycle();
    });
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
    delivery.batch(() => {
      resetAllPlanes({ origin: "authority", reason });
      replicaGenerationCounter += 1;
    });
  }

  /**
   * The key the body tier holds one artifact's live doc under, per arm.
   *
   * `@1` addresses a body by the ROOM that hosts it - one room, many bodies -
   * and reads the mapping off the records plane. `artifact.subscribe` has no
   * rooms at all: it serves one body per doc, addressed by artifact id under an
   * authority epoch, so on that arm the artifact IS the key.
   *
   * Both arms answer `null` for a body this client cannot address yet, which is
   * what every caller already branches on.
   */
  function artifactBodyDocKey(artifactId: string): string | null {
    if (installedArm === "lanes") return artifactId;
    return records.readArtifactRoomId(artifactId);
  }

  function executeTransition(verdict: EpicAdapterVerdict): void {
    const transition = planEpicAdapterTransition(installedArm, verdict);
    if (transition.steps.length === 0) {
      installedArm = transition.installed;
      options.delivery.publish({ installedArm });
      return;
    }
    if (
      installedArm === "lanes" &&
      transition.installed === "legacy" &&
      holdsNamedComputerBody()
    ) {
      fenceTask("replace");
      return;
    }
    for (const step of transition.steps) {
      switch (step.kind) {
        case "detach":
          detachArm(step.arm, "superseded");
          break;
        case "reset":
          delivery.batch(() => {
            resetAllPlanes(step.cause);
          });
          break;
        case "bump-generation":
          replicaGenerationCounter += 1;
          break;
        case "attach":
          attachArm(step.arm);
          break;
      }
    }
    installedArm = transition.installed;
    options.delivery.publish({ installedArm });
  }

  /**
   * Re-read the manifest and move the arm if it says to.
   *
   * Idempotent and cheap: an unchanged verdict plans no steps, and an
   * `"undecided"` one holds whatever is installed - which is what makes this
   * safe to call from a support-change listener that also fires on every
   * reconnect's support reset.
   *
   * ## Undecided without the LANES installed is the PROBE case, not a hold
   *
   * The hold rule ("an undecided verdict never displaces an installed arm")
   * describes a reconnect, where support was wiped but an arm is already
   * serving. It is a rule about not TEARING DOWN a working arm, and the probe
   * respects it: probing leaves whatever is installed serving, and only a
   * probe that succeeds moves anything.
   *
   * With no arm installed there is nothing to hold and, worse, nothing that
   * would ever make the verdict decide: the client learns a method's support
   * from a subscribe completing, so a runtime that installs nothing while it
   * waits opens no subscribe, receives no answer, and stalls on that
   * connection permanently. So that case probes rather than waits - see
   * {@link EpicLaneArm.probe}.
   *
   * An installed LEGACY arm is the same stall one step later, and it is the
   * one a relay reaches every time. `RemoteStreamClient.getMethodSupport` is
   * `"unknown"` forever and its support subscription is a no-op, so on a
   * remote host the verdict is `"undecided"` for the life of the runtime: the
   * first probe fails against an old host, legacy installs, and the tab is
   * then pinned to `@1` no matter what the host becomes. Nothing short of
   * recreating the runtime moved it - not the reconnect, not the re-handshake
   * that a host upgraded in place performs, because neither produces a
   * manifest verdict on that transport. Re-probing on the same edge is what
   * makes "a host that upgrades under this tab moves onto the lanes" true on
   * the transport where the manifest cannot say so.
   *
   * The cost on a host that is genuinely legacy is one refused subscribe per
   * reconnect - the same one the first open already pays. A LOCAL legacy host
   * mostly avoids even that: its client learns `"unsupported"` from the failed
   * subscribe, so its verdict is `"legacy"` rather than `"undecided"` until a
   * reconnect wipes it.
   */
  function applySelection(): void {
    if (disposed || taskFenced || (onPool && transportDetached)) return;
    const verdict = (() => {
      if (laneSelection === null) return "legacy";
      if (laneSelection.taskSelectedState === undefined)
        return readEpicAdapterVerdict(laneSelection.support);
      switch (laneSelection.support("epic.status.subscribe")) {
        case "supported":
          return "lanes";
        case "unsupported":
          return "legacy";
        case "unknown":
          return "undecided";
      }
    })();
    if (onPool) {
      if (verdict === "legacy") {
        unservedCause = "lanes";
        fenceTask("failed");
      }
      if (verdict === "lanes") executeTransition(verdict);
      return;
    }
    if (installedArm !== "lanes" && verdict === "undecided") {
      // Idempotent: the arm opens one status stream however often this is
      // called, and every reconnect's support reset lands here again.
      //
      // RETURNS without transitioning, which for an installed legacy arm is
      // the same no-op `executeTransition("undecided")` would have run - it
      // plans no steps against a held arm - minus a re-publish of an
      // `installedArm` that did not move. The legacy adapter goes on serving
      // while the probe is outstanding; only a probe that SUCCEEDS displaces
      // it, through the ordinary transition.
      laneArm?.probe();
      return;
    }
    executeTransition(verdict);
  }

  /**
   * A lane the installed arm requires is not served. Fall back to legacy.
   *
   * The installed arm requires ALL its required lanes to be served. A host can serve `epic.status.subscribe` and
   * refuse `epic.state.subscribe` - a rolling upgrade, a lane behind a flag -
   * and on that host the probe succeeds, the arm installs, and the records
   * lane then dies with a typed refusal that no manifest will ever repeat. The
   * result is an epic that renders nothing, on the arm whose whole contract is
   * to be indistinguishable from `@1`.
   *
   * So this is a full replacement rather than a degraded mode: detach the lane
   * arm, reset the planes, open `@1`. Idempotent - the arm reports once, and
   * an arm already replaced is not replaced again.
   */
  function applyRequiredLaneUnsupported(lane: "status" | "other"): void {
    if (disposed || (!onPool && installedArm !== "lanes")) return;
    if (onPool) {
      // Every report here is an `INCOMPATIBLE` close: this connection cannot
      // serve a task lane to this app, which no Retry on it changes.
      unservedCause = "lanes";
      if (lane === "status" && !taskReady) {
        delivery.batch(() => endPoolOpenStatus("failed"));
      } else {
        fenceTask("failed");
      }
      return;
    }
    if (laneSelection?.taskSelectedState !== undefined && lane === "other")
      return;
    executeTransition("legacy");
  }

  /**
   * The probe answered. Install on THAT, without consulting the manifest.
   *
   * This is the half that makes the probe a probe rather than a hopeful open.
   * Reading support here would reintroduce the stall it exists to prevent: a
   * remote peer's `getMethodSupport` stays `"unknown"` forever, because the mux
   * resolves an incompatible method as a fatal on the subscribe attempt and
   * never as a queryable pre-check. The subscribe's own outcome is the only
   * evidence both transports produce, so it is the only thing that can decide.
   *
   * Ignored once the LANES are installed: a manifest that resolved first has
   * already settled this, and the probe's stream was adopted by that install.
   * The lane arm answers `"succeeded"` off any control frame, and an installed
   * lane arm produces those continuously, so this gate is also what keeps the
   * steady state from re-deciding itself on every status snapshot.
   *
   * An installed LEGACY arm is deliberately NOT ignored, and that is the half
   * that makes a re-probe mean anything. `"unsupported"` there is the answer
   * legacy is already the response to - `executeTransition` plans no steps and
   * nothing moves - while `"succeeded"` is a host that has been upgraded under
   * this tab, and taking it runs the same legacy-to-lanes transition the
   * manifest path runs. Reached only through `applySelection`'s re-probe, so
   * on any transport where the manifest CAN decide, it already has.
   */
  function applyProbeOutcome(outcome: EpicLaneProbeOutcome): void {
    if (disposed) return;
    if (onPool) {
      if (outcome === "unsupported") applyRequiredLaneUnsupported("status");
      return;
    }
    if (installedArm === "lanes") return;
    if (outcome === "succeeded") {
      executeTransition("lanes");
      return;
    }
    if (installedArm === "legacy") {
      // A REFUSED re-probe, and it has to retire its own stream. The
      // transition would plan no steps against an arm already legacy, so it
      // never reaches `attachArm` - which is the only other caller of this
      // `detach` and the reason the FIRST refusal cleans up after itself. Left
      // out, the probe's status stream stays open on a question already
      // answered and the arm's single answer stays spent, so the next
      // reconnect's `probe()` finds the lane attached, emits no subscribe, and
      // every re-probe after the first is silently inert.
      laneArm?.detach("superseded");
      return;
    }
    executeTransition("legacy");
  }

  function routeEvent(runtimeEvent: EpicRuntimeEvent): void {
    delivery.batch(() => {
      switch (runtimeEvent.plane) {
        case "root":
          if (runtimeEvent.event.kind === "root-snapshot") {
            applyRootSnapshot(
              runtimeEvent.event.meta,
              runtimeEvent.event.update,
            );
            return;
          }
          records.apply(runtimeEvent.event);
          // A later root update can create an artifact naming a room already
          // reported `ready`, which is the same "mapping arrived second" case
          // as the snapshot above.
          rooms.republishAvailability();
          return;
        case "rooms":
          rooms.apply(runtimeEvent.event);
          return;
        case "control":
          // The metadata-only frame settles a field on each of two planes:
          // `snapshotMeta` here, the displayed role there. One frame, two
          // decoded halves, one store write.
          if (runtimeEvent.event.kind === "early-meta") {
            records.applyEarlyMeta(runtimeEvent.event.meta);
          }
          applyControlEvent(runtimeEvent.event);
          return;
      }
    });
  }

  /**
   * Discard the replica and re-subscribe from scratch.
   *
   * The close/open split around the middle is deliberate: the re-subscribe
   * reads the seed offer, so the socket must be gone before coverage is
   * cleared and must not reopen until after - otherwise the host is handed an
   * offer naming state this client has just thrown away.
   */
  function requestFreshSnapshot(): void {
    if (disposed || taskFenced) return;
    delivery.batch(() => {
      records.clearUnsyncedQueue();
      control.beginFreshCycle();
      // Close BEFORE discarding and open AFTER: the re-subscribe reads the
      // resume offer (a `@1` seed offer, or the lane's applied cursor), and an
      // offer taken before the discard would name state this client has just
      // thrown away.
      if (installedArm === "lanes") {
        laneArm?.closeTransport();
      } else {
        adapter.closeTransport();
      }
      records.replaceReplica();
      laneArm?.reset({ origin: "client", intent: "fresh-snapshot-requested" });
      records.resetCoverage();
      // The rooms plane's reset, carrying its PROVENANCE: nothing is wrong
      // upstream, the client asked. Naming an authority reason here (
      // `"resume-too-old"` is the tempting one) would put a fabricated
      // authority-side event into logs, telemetry and the replay harness, where
      // nothing downstream could tell it from a real one.
      rooms.reset({ origin: "client", intent: "fresh-snapshot-requested" });
      records.publishFreshCycle();
      replicaGenerationCounter += 1;
    });
    if (installedArm === "lanes") {
      laneArm?.openTransport();
    } else {
      adapter.openTransport();
    }
  }

  function detachTransport(): void {
    if (disposed || transportDetached) return;
    transportDetached = true;
    tier.cancelCarryWaiters(undefined);
    rooms.cancelTakeoverSeedReads();
    // Fence incoming frames and end subscriptions while keeping the local
    // replica and its unsynced work available for the registry to retain.
    delivery.batch(() => {
      if (onPool && poolOpenRecordsDenied) endPoolOpenStatus("closed");
      records.detach();
      detachWhateverIsOpen("transport-only");
      control.noteTransportDetached();
    });
  }

  return {
    get doc() {
      return records.doc;
    },
    get awareness() {
      return records.awareness;
    },
    encodeRootState: () => Promise.resolve(Y.encodeStateAsUpdate(records.doc)),
    applyRootUpdate: (update, asLocalEdit) => {
      if (disposed) return Promise.resolve(false);
      // Reported, not thrown. A merge that cannot land is a fact the caller
      // must act on - it decides whether the source's edits have been
      // transferred - and a throw at this seam would reach a synchronous
      // lifecycle callback that has no way to answer it.
      try {
        if (asLocalEdit) Y.applyUpdate(records.doc, update, LOCAL_ORIGIN);
        else Y.applyUpdate(records.doc, update);
        return Promise.resolve(true);
      } catch {
        return Promise.resolve(false);
      }
    },
    replicaGeneration: () => replicaGenerationCounter,
    artifactRecordMode: () => currentArtifactRecordMode,

    start(): void {
      // Selection FIRST, then the listener. On a connection whose manifest has
      // not resolved this installs nothing at all - it does not open
      // `epic.subscribe@1` speculatively - and the status lane's own open is
      // the probe that settles it. The listener is what carries a host that
      // upgrades under this tab onto the lanes without a reopen.
      applySelection();
      unsubscribeLaneSupport =
        laneSelection?.subscribeSupport(() => {
          applySelection();
          laneArm?.syncTaskStateSelection();
        }) ?? null;
    },

    applyLocalUpdate: (updateBytes) => {
      records.applyLocalUpdate(updateBytes);
    },

    sendAwareness(awarenessBytes): void {
      records.sendAwareness(awarenessBytes);
    },

    discardUnsyncedEdits(): void {
      delivery.batch(() => {
        records.discardUnsyncedEdits(() => {
          const discardedSentRooms = tier.clearAllPending("discard");
          if (installedArm !== "lanes") return;
          for (const artifactId of discardedSentRooms) {
            laneArm?.bodies.restartAfterDiscard(artifactId);
          }
        });
        rooms.republishAvailability();
      });
    },

    requestFreshSnapshot,

    retryMigration(): void {
      if (disposed) return;
      // Nothing to retry until at least one migration has surfaced on this
      // session. Modal-only paths gate the button on `migration.status ===
      // "error"`, but this guard keeps the contract honest if a stray call
      // slips through.
      if (control.migrationStatus() !== "error") return;
      // If the underlying WS session is no longer open (e.g. the migration
      // error came from a fatal close transition rather than a
      // `migrationFailed` server frame), an in-stream `retryMigration` would be
      // sent to a dead session and silently dropped by `ws-stream-client` -
      // permanently trapping the user on the Prepare step with no recovery.
      // Fall back to a full session reopen instead; `requestFreshSnapshot`
      // resets migration to idle then opens a fresh client, and the host
      // re-runs migration if needed, emitting a fresh `migrationStarted` that
      // snaps the slice back to running. Re-apply the optimistic running flip
      // AFTER the reopen so the modal doesn't briefly flash to idle (which
      // would unmount it) before the host's first progress frame.
      const reopen = control.facts.transportStatus() !== "open";
      if (reopen) requestFreshSnapshot();
      const retryToken = control.markMigrationRetrying();
      if (reopen) return;
      // WHICH ARM, because the two speak different transports for this one
      // gesture and the legacy spelling is not merely suboptimal on the lane
      // arm - it is inert. `adapter` is the `@1` stream adapter, and on the
      // lane arm it is detached, so `send` answers `dropped` and the modal
      // sits in `retrying` until the whole session is reopened. The button
      // looked like it worked; nothing had been asked of the host.
      //
      // Deliberately still fire-and-forget from here. The unary's ANSWER is a
      // statement that the host accepted the retry, and progress arrives on the
      // status lane either way - so awaiting it would only let this method
      // decide something the control replica already owns.
      //
      // A REJECTION is the exception, and it is the one case the control
      // replica cannot own: a refused retry - an absent requester, a host that
      // declines, a bridge failure - produces no migration frame at all, so
      // nothing ever moves the slice off the optimistic `running` flip above.
      // The modal would sit on a running body with its Retry button gone, for
      // the rest of the session. The token makes the restore conditional, so a
      // rejection that arrives after the host has started reporting cannot
      // overwrite real progress with a fabricated error.
      if (installedArm === "lanes" && laneSelection !== null) {
        void laneSelection.unaries.retryMigration().catch(() => {
          control.markMigrationRetryRefused(retryToken);
          // The CAUSE is still swallowed here, and only the cause: it is
          // reported at the dispatcher, which holds it, and rethrowing from a
          // detached continuation would surface as an unhandled rejection with
          // no stack back to the gesture.
        });
        return;
      }
      // The `@1` arm answers synchronously, and its refusals are the same
      // class: a detached or reconnecting adapter answers `queued`/`dropped`,
      // and neither produces a migration frame either.
      const outcome = adapter.send({ kind: "retry-migration" });
      if (outcome.kind !== "sent")
        control.markMigrationRetryRefused(retryToken);
    },

    retryChatMigration(): void {
      if (disposed) return;
      // The chat migration rides `epic.status.subscribe@1.3`, which only the
      // lane arm subscribes to.
      if (installedArm !== "lanes" || laneSelection === null) return;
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
    applyConfirmedChatMutation: (mutation) => {
      records.applyConfirmedChatMutation(mutation);
    },
    applyChatRecordDelta: (delta) => {
      records.applyChatRecordDelta(delta);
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

    renameArtifact: (artifactId, nextTitle) =>
      records.renameArtifact(artifactId, nextTitle),
    deleteArtifact: (artifactId) => records.deleteArtifact(artifactId),
    reparentArtifact: (artifactId, newParentId) =>
      records.reparentArtifact(artifactId, newParentId),
    setEpicTitle: (nextTitle) => records.setEpicTitle(nextTitle),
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
    readArtifactTitle: (artifactId) => records.readArtifactTitle(artifactId),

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
      // The ROOM is still how the `@1` arm finds the bytes - a room id is a
      // legacy-arm-private fact now, and this is one of the two places it is
      // still read. The lane arm replaces this lookup rather than translating
      // it: `artifact.subscribe` serves a body addressed by artifact id.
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

    // On the `@1` arm the body doc is the artifact's ROOM. The lane arm keys the
    // tier by artifact id instead, because `artifact.subscribe` serves one body
    // per doc - that arm returns the artifact id here unchanged.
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
    encodeArtifactBodyForwardOnly: (docKey) => {
      // IDENTITY-ABSENT only, checked explicitly rather than inferred from a
      // cold refusal. `encodeColdState` refuses for two reasons, and only one
      // of them belongs here: a room that STATED an identity and merely has no
      // replica must answer not-held, because serving it forward-only would
      // retire its settle path without anything saying so.
      if (tier.statedDocGuid(docKey) !== null) return null;
      const entry = tier.peek(docKey);
      return entry === null ? null : Y.encodeStateAsUpdate(entry.doc);
    },
    settleArtifactBodyColdState: (docKey, update, expectedDocGuid) =>
      tier.settleColdState(docKey, update, expectedDocGuid),
    pauseArtifactBodySending: (paused) =>
      tier.pauseSending(paused ? (docKey) => rooms.isOnChain(docKey) : null),
    settleBodyCarryOwners: (input) => tier.settleCarryOwners(input),
    retryArtifactBody: (artifactId, refusal) => {
      if (installedArm === "lanes") laneArm?.bodies.retry(artifactId, refusal);
    },
    setArtifactPublishedSeqDemand: (artifactId, need) => {
      if (installedArm === "lanes") {
        laneArm?.bodies.setPublishedSeqDemand(artifactId, need);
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
          !root.writeCommands.some(commandOwesWork),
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
      // Demand on the BODY LANE, taken before the tier lease. On the lane arm
      // a body is not served until something asks for it - unlike `@1`, where
      // every room arrives whether or not a tile is open - so the lease is
      // also the subscribe. Idempotent, and a no-op on the legacy arm.
      const bodyDemanded = installedArm === "lanes" && laneArm !== null;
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

    hasAttachmentBytes: (hash) => records.hasAttachmentBytes(hash),
    readAttachmentBytes: (hash, signal) =>
      records.readAttachmentBytes(hash, signal),

    detachTransport,

    dispose(): void {
      if (disposed) return;
      disposed = true;
      // Transport first, replica second - the closure's order. Nothing may be
      // decoded into a doc that is about to be destroyed, and while the guards
      // above would already refuse it, "already refused" is a weaker property
      // than "the socket was gone first".
      detachWhateverIsOpen("disposed");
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
      cancelRootSettle();
    },

    isDisposed,

    materializedArtifactRoomIds: () => tier.materializedIds(),
  };
}
