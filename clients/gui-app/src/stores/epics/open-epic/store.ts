import {
  artifactDestinationLags,
  oldestArtifactCopy,
} from "@/stores/epics/artifact-index/artifact-page-cache";
import { taskArtifactModeUsesIndex } from "@/stores/epics/open-epic/artifact-record";
import type {
  EpicIndexReadRequest,
  EpicIndexReadResult,
} from "@traycer/protocol/host/epic/index-read";
import {
  createArtifactPageSession,
  type ArtifactPageAttachment,
  type ArtifactPageSession,
} from "@/stores/epics/artifact-index/artifact-page-session";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { checkedPlacing, type CheckedPlacing } from "./runtime/held-deletion";
import { statePlacing } from "./runtime/worker/own-body-edits";
import type {
  LaneReplySighting,
  WriteCommandOutcome,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { HELD_BODY_RESTORE_HOLD_MS } from "./held-body-restore-hold";
import { mintIngestFenceIdentity } from "./ingest-fence-identity";
import {
  NO_SESSION_RECORDS,
  askedDocuments,
  heldLast,
  heldSince,
  withoutNothing,
  type HeldEdits,
  outdatedRecords,
  readSessionRecords,
  SESSION_RECORDS_ASK_AGAIN_MS,
  SESSION_RECORDS_WAIT_MS,
  type SessionRecords,
} from "./runtime/session-records";
import {
  retireListedNewTaskBots,
  retireNewTaskBotsOf,
} from "@/lib/bots-in-tasks/new-task-bot";
import type { BodyOwnerCoverage } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  BodyCarryAttempt,
  completeSnapshot,
  type OwedBodyWork,
} from "./runtime/worker/owed-body-work";
import {
  SUPERSEDED_BODY_GRANT,
  type ChatRowIdentity,
  type ConfirmedChatMutation,
  type UnlistedChatRows,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { isWritablePermissionRole } from "@traycer-clients/shared/epic/permission-role";
import { captureReportIssueError } from "@/lib/report-issue-error-capture";
/**
 * The renderer's projection of the task runtime. The bridge publishes state
 * for Zustand subscribers and forwards writes. Authentication and React
 * remount tokens remain in the renderer.
 */
import type { EpicAdapterArm } from "./runtime/epic-adapter-selection";
import { markRenameInFlight } from "./rename-in-flight";
import {
  create,
  createStore,
  type StoreApi,
  type UseBoundStore,
} from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import type { RefusedChange } from "@traycer/protocol/host/epic/refused-changes";
import type {
  EpicArtifactSync,
  EpicConversionLoss,
} from "@traycer/protocol/host/epic/status-subscribe";
import type {
  CommentThreadWire,
  PermissionRole,
} from "@traycer/protocol/host/epic/unary-schemas";
import type {
  EpicCloudFreshness,
  EpicCloudSyncStatus,
  EpicDurabilityPauseReasonV15,
  EpicDurabilityStatusV15,
  EpicLocalProtection,
  EpicPromotionState,
} from "@traycer/protocol/host/epic/subscribe";
import type {
  ChatRecordHeadStamp,
  ChatRecordRemovalReasonV112,
  ChatRecordSummaryV116,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import {
  EMPTY_CHAT_RECORD_HEADS,
  chatRecordBatch,
  chatRecordKey,
  chatRecordWatermarkRank,
  dropChatRecordEntry,
} from "./chat-record-head";
import { EMPTY_CHAT_RECORD_STARTERS } from "./chat-record-starters";
import {
  applyChatRecordRefRemoval,
  applyChatRecordRefUpsert,
  chatRecordRefBatch,
  chatRecordRefsBesideList,
  chatRecordRefsForNewViewer,
  chatRecordRefsFromSnapshot,
  EMPTY_CHAT_RECORD_REFS,
  type ChatRecordRefRow,
  type ChatRecordRefs,
} from "./chat-record-refs";
import { EMPTY_CHAT_RECORD_INITIAL_PERMISSION_MODES } from "./chat-record-initial-permission-modes";
import type { PermissionMode } from "@traycer/protocol/persistence/epic/foundation";
import {
  EMPTY_EVICTED_CHAT_IDS,
  evictedChatIdsOfSnapshot,
  type ChatRecordEvictionRow,
  type ChatRecordEvictionWatermarks,
} from "./chat-record-evictions";
import { sessionKeyOf } from "@traycer-clients/shared/replica-runtime";
import { isChatVisibleToUser } from "./projection-helpers";
import type { OpenChatRows } from "@/providers/open-chat-rows-context";
import type { OpeningTakenBack } from "@/stores/chats/opening-taken-back";
import { createChatsAhead, type ChatsAheadSource } from "./chats-ahead";
import type { RecordListRecencyPatch } from "@traycer/protocol/host/epic/record-list-revision";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { EpicDeletedAttribution } from "@traycer-clients/shared/epic/epic-status";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type {
  AdoptedCommand,
  CommandRecord,
} from "@traycer-clients/shared/replica-runtime";
import { basePersistOptions, openEpicKey } from "@/lib/persist";
import { settingStorage } from "@/lib/persist/setting-storage";
import {
  hasUnprovenArtifactBody,
  type ArtifactsSlice,
  type ArtifactRoomsSlice,
  type ChatRetractions,
  type ChatsSlice,
  type RecordStandIns,
  type CommentThreadsSlice,
  type DeletedArtifactsSlice,
  type EpicArtifactRoomAvailability,
  type EpicHeader,
  type TreeSlice,
} from "./types";
import type {
  PendingChatCreation,
  PendingChatCreationCloudRow,
} from "./pending-chat-creations";
import type {
  BodyProgressDestination,
  BodyProgressHeldContext,
  BodyProgressResult,
} from "./artifact-body-convergence";
import type { HeldArtifactBody } from "./session-registry";
import { createBodyProgressDestination } from "./runtime/worker/body-progress-destination";
import {
  captureBodyProgress,
  selectCarrySources,
  type ProgressCapture,
} from "./runtime/worker/capture-body-progress";
import {
  notePositionRetiredSelfDeletions,
  positionProvesArchive,
  positionCoversAcknowledgement,
  proveAcknowledgedArchive,
  type AcknowledgedArchiveProof,
} from "./runtime/artifact-seed-coverage";
import { isUncoveredBodyCarry } from "./runtime/worker/body-carry-coverage";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  servesOnlyTheRoom,
  type DocumentStreamMinor,
} from "./runtime/judge-successor-body";
import { keepHeldSlice } from "./runtime/keep-held-values";
import { useAuthStore } from "@/stores/auth/auth-store";
import { hasDirectTaskTitleReservation } from "@/lib/registries/task-title-admission";
import { appLogger } from "@/lib/logger";
import { markTaskGate } from "@/lib/perf/open-timing";
import { createMainProjectionAccount } from "@/stores/replica-memory/main-projection-account";
// The read seam's own word for "this client has no body to give you", raised
// HERE because this is the layer that sees the grant say so. The edge back is
// type-only (`OpenEpicStoreHandle`), so there is no runtime cycle.
import { ArtifactBodyUnavailableError } from "@/lib/epic-replica-reads";
import {
  createArtifactBodyLeaseBridge,
  type ArtifactBodyRetention,
} from "./runtime/worker/artifact-body-lease-bridge";
import type { RuntimeTimer } from "@traycer-clients/shared/replica-runtime";
import { createRendererRuntimeEnvironment } from "./runtime/runtime-environment";
import {
  ARTIFACT_BODY_LEASE_POLICY,
  ROOM_JOINED_WRITE_LIMIT_BYTES,
  joinedWrite,
} from "./runtime/artifact-body-tier";
import { createHotBodyBudgetAdapter } from "./runtime/worker/hot-body-budget-adapter";
import { createMainThreadBodyDocStore } from "./runtime/worker/main-thread-body-docs";
import {
  assertOwedBodyCandidateCanInstall,
  findUndeclaredBodyContent,
  stageBodyObligation,
} from "./runtime/worker/stage-artifact-body-replay";
import {
  inspectBodyCarrySources,
  type BodyCarryInterval,
  type BodyCarryIntervals,
} from "./runtime/worker/body-carry-source-reader";
import {
  BodyCarryBatch,
  extendBodyCarryBatch,
  tryHeldDeletion,
  stageBodyCarries,
  type StagedBodyCarryBatch,
} from "./runtime/worker/stage-body-carries";
import { createDocumentArrivals } from "./runtime/document-arrivals";
import {
  createNamedBodyObligations,
  type AcknowledgedBodyCarry,
  type BodyDelivery,
  type GrantEndAnswer,
  type RestoredBodyEdits,
  type RestoredRendererEdit,
  type StagedBodySettlement,
} from "./runtime/worker/named-body-obligations";
import type { RuntimeProjectionHandlers } from "@traycer-clients/shared/replica-runtime/worker/runtime-projection-subscription";
import { BridgeDisposedError } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import {
  inertMutationResult,
  type ArtifactBodyTakeoverSeed,
  type ArtifactBodyReplaySource,
  type OwedSource,
  type AttachmentId,
  type BodyTarget,
  type CompletionId,
  type RuntimeWorkerCallRequest,
  type WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  AcknowledgedBodyCutReader,
  combineBodyCutCapturesWith,
  cutDocument,
  cutKnownSeq,
  type CapturedRendererBodyCut,
  type CapturedBodyCarryManifest,
  type RendererBodyBasis,
  type RendererBodyCutEvent,
  type RendererBodyCutRef,
} from "./runtime/worker/renderer-body-cut";
import type { EpicRuntimeBodyReturnTarget } from "./runtime/worker/spawn-epic-runtime-worker";
import { NO_TRANSFER } from "@traycer-clients/shared/replica-runtime/worker/transferable-bytes";
import type {
  ArtifactPublishedSeqDemand,
  EpicMutation,
  EpicMutationResult,
  RuntimeCommand,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { RuntimeWorkerPort } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import type { EpicRuntimeAccountingPort } from "./runtime/epic-runtime-accounting-port";

import {
  EMPTY_RECORDS_PROJECTION,
  EMPTY_ROOMS_PROJECTION,
  INITIAL_CONTROL_PROJECTION,
} from "./runtime/epic-runtime-projection";
import type {
  EpicMigrationSlice,
  EpicRuntimeProjection,
  SnapshotFetchError,
} from "./runtime/epic-runtime-projection";
import type { ChatMigrationSlice } from "./runtime/chat-migration-slice";
import {
  attemptDidNotRun,
  classifyEpicWriteCommandFailure,
  epicWriteCommandOwesWork,
  isLaneWriteIntent,
  isUnconfirmedWriteExpiry,
  REFUSED_RETRY_IN_DOUBT,
  writeMayHaveRun,
  type EpicWriteCommandIntent,
  type LaneWriteStanding,
} from "./runtime/epic-write-command";
import {
  epicSessionEndedWriteMessage,
  PoolReplacementAbandonedWriteError,
  type PoolReplacementReparentFailure,
} from "@/lib/local-epic-write-outcome";
import type {
  EpicWriteAdoptionCandidate,
  EpicWriteAdoptionRow,
} from "./runtime/epic-write-adoption-prefix";
import {
  liveKindsDiffer,
  PENDING_ARTIFACT_RECORD,
  projectedArtifactRecord,
  sameArtifactRecord,
  type ArtifactRecord,
  type ArtifactRecordPort,
} from "./artifact-record";
import {
  createLaneWriteOverlay,
  type ArtifactWriteReceiptIntent,
  type LaneWriteOverlay,
  type LaneWriteStart,
} from "./lane-write-overlay";
import {
  NO_INDEX_WRITES,
  type IndexWrites,
} from "@/stores/epics/artifact-index/index-write-overlay";
import { toastIndeterminateHostWrite } from "@/lib/owner-host-write-error-toast";
import {
  EMPTY_OCCUPIED_WRITE_FIELDS,
  writeFieldKeyForIntent,
  type OccupiedWriteFields,
} from "./write-field-key";

export type {
  EpicMigrationSlice,
  EpicMigrationStatus,
  SnapshotFetchError,
} from "./runtime/epic-runtime-projection";

/**
 * The relocated runtime, as this store reaches it.
 *
 * Narrow on purpose. `port` is `call` and nothing else - the spawner hands out
 * no `onEvent`, so a second projection reducer over one stream is unreachable
 * rather than merely discouraged - and `command` is the one way to push a
 * fire-and-forget member. Handing the store the bridge itself would put both
 * of those back within reach.
 */
export interface EpicRuntimeBinding {
  readonly port: RuntimeWorkerPort;
  /** One fire-and-forget command. See `RuntimeCommandMap`. */
  command(command: RuntimeCommand): void;
  /**
   * A local presence frame for one body, out to the arm.
   *
   * An EVENT, not a call, and deliberately not a `command`: presence is
   * per-keystroke and self-correcting, so it neither wants an answer nor
   * belongs in a vocabulary whose members are user gestures. See
   * `spawn-epic-runtime-worker`'s member of the same name.
   */
  awarenessOut(
    docKey: string,
    frame: Uint8Array,
    localClientId: number,
    docGuid: string | null,
  ): void;
  /** Tell the worker who is signed in. See the spawner's member. */
  currentUser(userId: string | null, viewerEpoch: number): void;
  /** Ends the transport while the replica lives on. */
  detach(): void;
  /** Ends the worker. */
  dispose(): void;
}

/** A body held behind this handle, as its writer's authority reads it. */
export interface HeldDisplayedWriter {
  readonly artifactId: string;
  readonly source: OpenEpicStoreHandle;
  /** See `HeldArtifactBody.sourceRecord`. */
  readonly sourceRecord: ArtifactRecord | null;
}

/** One mounted view of an artifact's body, and the kind it renders it as. */
interface ShownBodyView {
  readonly kind: string;
}

export interface OpenEpicStoreOptions {
  readonly epicId: string;
  /** Read synchronously when projecting a room frame for this displayed handle. */
  readonly isDisplayedMovePending?: (artifactId: string) => boolean;
  /** The displayed source held behind this active handle, if any. */
  readonly readHeldDisplayedWriters?: () => readonly HeldDisplayedWriter[];
  /**
   * Where this handle reads artifact records its server sends no rows for:
   * its index lane's row pins. See `artifactRecordOf`.
   */
  readonly artifactRecords?: ArtifactRecordPort;
  readonly readArtifactPage?: (
    request: EpicIndexReadRequest,
    signal: AbortSignal,
    current: () => boolean,
  ) => Promise<EpicIndexReadResult>;
  /**
   * The host this session is established against. Carried straight onto the
   * returned handle - see {@link OpenEpicStoreHandle.hostId}.
   */
  readonly hostId: string;
  /**
   * Collapse this session's own transport backoff and re-dial NOW, keeping
   * everything the session holds.
   *
   * A wake touches no state at all: the socket is already redialing on a
   * backoff, and this only stops it waiting. That is what makes it safe to put
   * behind a button a user presses while looking at content they do not want
   * to lose.
   *
   * Injected because the store owns no client. The session provider holds the
   * socket, so only it can name the connection this wakes - and it must be
   * THIS session's, never the app-wide one.
   */
  readonly onWakeTransport: () => void;
  /**
   * The spawned runtime. Constructed by the session provider, because the
   * worker needs the session's real stream client and this store never had one.
   */
  readonly runtime: EpicRuntimeBinding;
  /**
   * The process-backed books, built on MAIN by the same composition that
   * spawned the worker. The main-side body plane charges through this one;
   * the worker's runtime charges through it too, over the bridge.
   */
  readonly accounting: EpicRuntimeAccountingPort;
  /**
   * Identity to namespace persisted state under - the CANONICAL
   * `profile.userId`, never the email (two accounts can share an address).
   * When provided, the local `lastFocusedArtifactId` survives the same user
   * signing in again but stays isolated from any other user that signs into
   * this device - a different `userId` (or `null`) yields a disjoint persist
   * key, so prior focus state never leaks across signed-in identities.
   */
  readonly userId: string | null;
  /**
   * The minor this session's connection agrees on for a document stream, or
   * null while it has agreed on none. Read when asked: a host that restarts
   * on another build agrees again. Omitted by stores with no connection.
   */
  readonly readDocumentStreamMinor?: () => number | null;
  /** Production's host-pinned requester; omitted by stores that never write. */
  readonly commandRequester?: HostRequester<HostRpcRegistry> | null;
  // `streamClientFactory`, `laneSelection`, `onAuthError` and
  // `commandRequester` are gone: all four were inputs to a runtime this store
  // no longer constructs. The worker's composition root takes their
  // equivalents, and the session provider is what hands them over.
}

/**
 * Disk-persisted slice of per-Epic state. Only the focused-artifact /
 * focused-thread ids survive full app relaunch - Y.Doc contents, unsynced
 * edit queue, and connection state are rehydrated from the host snapshot
 * on next open. Projected slices (artifacts/chats/tree/messages) are
 * deliberately NOT persisted to avoid stale projection drift.
 */
interface PersistedSlice {
  readonly lastFocusedArtifactId: string | null;
  readonly lastFocusedThreadId: string | null;
}

/**
 * Raised at every waiter this session can no longer answer.
 *
 * A write command is answered by the AUTHORITY, over a transport this handle
 * owns. Both teardowns take that transport away for good - `dispose()` ends the
 * worker, and `detachTransport()` is one-way (`epic-replica-runtime.ts`'s
 * `transportDetached` is set and never cleared) - so a command still in flight
 * at that moment has no route to an answer for the rest of its life.
 *
 * Named rather than a bare `Error` because it is an ORDINARY outcome, not a
 * fault: a re-point mid-write is a supported gesture, and `enqueueAndWait`'s
 * callers already toast and consume a rejection. What they could not survive
 * was the promise never settling at all.
 */
export class EpicSessionEndedError extends Error {
  /** Which teardown ended it - for logs, never for control flow. */
  readonly reason: string;

  constructor(reason: string) {
    super(epicSessionEndedWriteMessage(reason));
    this.name = "EpicSessionEndedError";
    this.reason = reason;
  }
}

/**
 * An artifact-body lease that also says WHEN the body became readable.
 *
 * `release` is the same idempotent closure
 * {@link OpenEpicState.acquireArtifactBodyLease} returns. `resident` is the
 * part a synchronous caller has no use for: it settles once
 * `getArtifactFragment` will answer for this artifact, so a reader can take
 * the lease and then read, rather than reading in the same tick and calling a
 * body that has not been served yet "unavailable".
 */
export interface ArtifactBodyResidentLease {
  /**
   * A PROPERTY holding a closure, not a method: both callers hand this
   * reference on rather than calling it in place, and a method signature makes
   * that an unbound-method read.
   */
  readonly release: () => void;
  /**
   * Resolves when the body doc is RESIDENT.
   *
   * Rejects with `ArtifactBodyUnavailableError` in every case where no body is
   * coming: the `"unavailable"` grant, which owes nothing (no such artifact, or
   * a body this client cannot be served); a bridge disposed underneath the
   * acquire, mapped here so callers render "still loading" rather than a
   * transport's own words; the holder releasing before residency lands, which
   * drops the very demand the seed would have answered; and the session tearing
   * down, after which `bodyDocs.dropAll()` guarantees residency can never
   * arrive.
   *
   * An `"awaiting-seed"` grant is NOT one of those and does not reject: the
   * demand is held and it is the demand that makes the seed arrive.
   *
   * Every one of those settles the promise PUSHED - from `release()` or from
   * the session teardown - never by waiting for a store notification that, in
   * exactly these cases, is what has stopped coming.
   */
  readonly resident: Promise<void>;
}

/**
 * Per-Epic store shape. Mirrors the runtime's three plane projections field for
 * field, plus the live `Y` handles, the persisted focus ids, and the actions.
 *
 * Components subscribe to projected slices (`artifacts.byId[id]`, `tree.rootIds`,
 * etc.) - they should NOT read `doc` directly. The `getArtifactFragment(id)`
 * action is the single sanctioned escape hatch (Tiptap collaboration binding
 * needs the live `Y.XmlFragment` reference).
 */
/** How long a swap waits for the outgoing worker's pending chat creations. */
export const PENDING_CHAT_CREATIONS_READ_TIMEOUT_MS = 1_000;

/**
 * An outgoing session's pending chat creations, as its worker answered a read
 * that followed every command main had sent it.
 *
 * `creations` is opaque here: the successor's carry command narrows each one
 * in its own worker. `isCurrent` is false once main has sent the outgoing
 * session another chat-record input - a record, a removal, a creation begun or
 * cleared - since the read, because the answer does not reflect it. A swap
 * carries only a current read, so a removal that raced the read can never
 * put a removed chat back.
 */
export interface PendingChatCreationsRead {
  readonly creations: readonly unknown[];
  readonly isCurrent: () => boolean;
}

export interface OpenEpicState {
  readonly epicId: string;
  /**
   * React remount token for live-`Y` bindings, mapped from the runtime's
   * `bindingEpoch`. Bumped when the `Y.Doc` / `XmlFragment` / `Awareness`
   * identity behind an artifact body is replaced, so anything holding one by
   * reference re-reads it.
   */
  readonly bindingVersion: number;
  /**
   * Bumped whenever a body doc becomes resident on THIS thread, or stops being.
   *
   * The re-render signal for `getArtifactFragment` / `getArtifactBodyAwareness`,
   * which are synchronous reads of a set that fills in asynchronously. Distinct
   * from `bindingVersion` (a replica replacement) and from availability (the
   * host's view of the room): a room can be `ready` for some time before its
   * bytes have crossed and been installed here.
   */
  readonly bodyResidencyVersion: number;

  // ── Projected slices (owned by the runtime's records plane) ───────────
  readonly epic: EpicHeader;
  readonly artifacts: ArtifactsSlice;
  /**
   * Deleted-artifact tombstones (`epic.deletedArtifacts`). Lets the chat's
   * `artifact_operation` delete card resolve a removed artifact's kind/title/
   * last-status after its live `artifacts` entry is gone. Projected, not a
   * tree input.
   */
  readonly deletedArtifacts: DeletedArtifactsSlice;
  /**
   * The host's store-backed chat records (`epic.listChatRecords`), as last
   * served. Empty in doc-only mode: an older host that lacks the method, or
   * before the first response lands.
   */
  readonly chatRecords: ChatsSlice;
  /**
   * The cloud publication HEAD for each chat this session has heard about,
   * keyed by `chatRecordKey(ownerUserId, originHostId, chatId)` (see `./chat-record-head`).
   * Chats with no publication - and every row from a host that predates
   * `epic.listChatRecords@1.2` / `host.chatRecords.subscribe@1.3` - are
   * absent.
   *
   * ## Its own plane, beside the record table rather than inside it
   *
   * MAIN-THREAD state, and the one record-shaped key that is NOT part of the
   * worker's projection. The record table's ordering fact is `revision`, and
   * its guard accepts or rejects a whole row on a strictly-exceeds test; a
   * head advances on its own server-monotonic `publishedAt` and routinely
   * moves at an UNCHANGED revision (a turn published, nothing renamed), which
   * that guard correctly drops. Rather than teach the shared record table a
   * second ordering fact for a field only heads have, the head is folded in here, at the two seams where both
   * of its inputs already arrive on this thread: the `epic.listChatRecords`
   * answer and the `host.chatRecords.subscribe` delta.
   *
   * Held BESIDE {@link OpenEpicState.chatRecords} rather than on
   * `ChatProjection` for a second reason: the projection is keyed on `chatId`
   * alone and filtered to the signed-in owner, while the head is read for a
   * collaborator's chat too (the published-copy tile keys its cloud read on
   * it). Read through `useEpicChatRecordHead`.
   */
  readonly chatRecordHeads: Readonly<Record<string, ChatRecordHeadStamp>>;
  /** Main-thread, like {@link OpenEpicState.chatRecordHeads}. */
  readonly chatRecordStarters: Readonly<Record<string, string>>;
  /**
   * Every chat row the record list serves, one per owner and chat, with its
   * public id: what an agent reference matches and collides with. Main-thread,
   * like {@link OpenEpicState.chatRecordHeads}; see `./chat-record-refs`.
   */
  readonly chatRecordRefs: ChatRecordRefs;
  /**
   * The permission mode a settings-less chat's composer seeds from, by record
   * key. Main-thread, like {@link OpenEpicState.chatRecordStarters}.
   */
  readonly chatRecordInitialPermissionModes: Readonly<
    Record<string, PermissionMode>
  >;
  /**
   * The chats whose records the serving host has dropped (cold eviction), by
   * `chatId`, as its last `epic.listChatRecords@1.4` snapshot listed them.
   * Main-thread and list-only, like {@link OpenEpicState.chatRecordHeads}:
   * see `./chat-record-evictions`. Nothing is drawn from it; it decides only
   * which peer serves the chat's tile.
   */
  readonly evictedChatIds: ReadonlySet<string>;
  /**
   * Whether `epic.listChatRecords` has produced an authoritative list this
   * session. Missing rows count as deletion evidence only after a successful
   * list. Transient failures and unsupported methods confer no authority.
   */
  readonly chatRecordListAuthoritative: boolean;
  /**
   * The {@link OpenEpicState.statusCycle} the last applied list answer was
   * asked under. `null` before the first, and after one the table held a row
   * back from. The list is whole now only while the two are equal.
   */
  readonly chatRecordListCycle: number | null;
  /** Tabs reading this session's list, including answers awaiting projection. */
  readonly chatRecordListReaders: number;
  /** The chat list exhausted its retries; cleared by its next settled answer. */
  readonly chatRecordListFailed: boolean;
  /** The pool's full list for this viewer, including the chats absent from the editable projection. */
  readonly poolChatList: {
    readonly viewerUserId: string;
    readonly chats: readonly CloudChatSummaryV14[];
  } | null;
  /**
   * The task's chats as the streams of its drawn chats brought them ahead of
   * that list, in the order they came. The first is drawn (`useChatsAhead`);
   * whatever acts on a chat reads {@link chats}, which lacks them. `null` once
   * the list has settled, their computer has taken any of them back, or the
   * task or its viewer has gone: this session then takes none any more.
   */
  readonly chatsAhead: ReadonlyArray<OpenChatRows> | null;
  /**
   * How what was shown of the task ahead of its answer has been taken back, by
   * its computer or because the task or its viewer has gone. Until the task's
   * list is in nothing of the task is drawn then (`showsTask`), whichever of
   * its parts hears of it first. `refused` and `deleted` say what became of it:
   * its tabs close.
   */
  readonly aheadTakenBack: OpeningTakenBack | null;
  /**
   * Whether the computer says, with chats it brought that way, that nobody else
   * and no other computer has a part in the task. It holds beyond the task's
   * list, for as long as one of their streams still says so.
   */
  readonly aloneInTask: boolean;
  /** Opaque revision observed on this session host's latest record-list answer. */
  readonly chatPublicationRedirectRevision: string | null;
  /** Null only before this viewer's first terminal record-list result. */
  readonly chatPublicationRedirectRevisionSupported: boolean | null;
  /** Snapshot coverage includes rows whose worker projection is still in flight. */
  readonly chatPublicationTargetCoverage: readonly string[];
  /** Only publication recovery needs a wake for a successful read with no row changes. */
  readonly chatRecordListAnswerSequence: Pick<
    StoreApi<number>,
    "getState" | "subscribe"
  >;
  /** Projected adapter arm - see `EpicControlProjection`. */
  readonly installedArm: EpicAdapterArm | null;
  readonly poolTaskStatus: EpicRuntimeProjection["poolTaskStatus"];
  readonly artifactRecordMode: EpicRuntimeProjection["artifactRecordMode"];
  readonly artifactMembershipNeedsSnapshot: boolean;
  /** The last selected record source for drawing during a lane hold. */
  readonly artifactRecordDisplayMode: EpicRuntimeProjection["artifactRecordMode"];
  readonly poolTaskUnserved: EpicRuntimeProjection["poolTaskUnserved"];
  readonly poolReplacementWriteEvidence: EpicRuntimeProjection["poolReplacementWriteEvidence"];
  readonly poolReplacementReparentFailures: readonly PoolReplacementReparentFailure[];
  /**
   * Projected incomplete-apply counters - see `EpicRecordsProjection`.
   *
   * Read at DISPATCH by the revision-gated record polls, alongside the ingest
   * fence, and compared at the next dispatch: a stamp captured before one of
   * these moved describes an answer this store did not take whole, so the poll
   * declines it and asks for a snapshot instead.
   */
  readonly chatSnapshotIncompleteSeq: number;
  readonly chatDeltaIncompleteSeq: number;
  /**
   * Chats the record plane RETRACTED while this session was open, and why.
   *
   * The only signal that distinguishes the two honest end states an OPEN tab
   * can show - "this chat was deleted" versus "this chat is no longer shared
   * with you". The record table alone cannot: a row that left for either
   * reason is simply a row that is gone.
   *
   * ABSORBING for the life of the session at and below the removal's
   * watermark: a chat in here is filtered out of every later record answer,
   * poll included, unless a later copy of it comes back (a chat moved away and
   * back), which also takes it out of here. So an in-flight
   * `epic.listChatRecords` that was issued before the retraction cannot
   * resurrect the row seconds after the tab announced it was gone.
   *
   * `revoked` alone can end, because access can come back: a list answer
   * issued AFTER the removal that still carries the chat takes it out of here,
   * and the open tab shows the chat again. An upsert never does that by itself
   * ("removal is terminal and absorbing; no later upsert resurrects the row on
   * this client"); it asks for that list read. `deleted` never ends that
   * way.
   */
  readonly chatRetractions: ChatRetractions;
  /** Projected - see `EpicRecordsProjection.holdsPendingChatCreations`. */
  readonly holdsPendingChatCreations: boolean;
  /** Projected - see `EpicRecordsProjection.recordStandIns`. */
  readonly recordStandIns: RecordStandIns;
  readonly chats: ChatsSlice;
  /**
   * Comment threads the RECORDS LANE has served, grouped by artifact. Empty on
   * every legacy connection - that arm's wire carries no comment records - so
   * `epic.listCommentThreads` remains the source there and the cold-read path
   * on both. A MISSING artifact key means nothing has been said about that
   * artifact, which is not the same as "no threads"; see `CommentThreadsSlice`.
   */
  readonly commentThreads: CommentThreadsSlice;
  readonly acknowledgeCommentThreadDeletion: (
    artifactId: string,
    threadId: string,
    bindingVersion: number,
  ) => void;
  readonly filterAcknowledgedCommentThreads: (
    artifactId: string,
    threads: CommentThreadWire[],
  ) => CommentThreadWire[];
  readonly tree: TreeSlice;
  /**
   * Per-artifact-room availability mirrored from `epic.subscribe@1.0` `artifactRoomState`
   * frames. The body of an artifact is renderable only when the artifactRoom
   * referenced by `artifacts.byId[id].artifactRoomId` reports `ready`. ArtifactRooms
   * absent from this slice are implicitly `unavailable`.
   */
  readonly artifactRooms: ArtifactRoomsSlice;
  /** Established authority of the displayed editor, including an active move. */
  readonly displayedWriterByArtifactId: Readonly<
    Partial<Record<string, "writable" | "lost">>
  >;
  /** Documents whose held edits are waiting for a computer to read its records. */
  readonly heldForRecordsByArtifactId: Readonly<Partial<Record<string, true>>>;
  /**
   * Per-artifact-room HOST-side sync state, mirrored from the current
   * `epic.subscribe@1.1` `dirtySnapshot` and later `artifactRoomDirty`
   * deltas: `true` means the host holds work for that room its cloud
   * connection has not acknowledged.
   *
   * Deliberately separate from `artifactRooms` (availability) - artifact rooms
   * are local-first, so a room stays `ready` and editable across a cloud drop
   * while accumulating unsynced bodies. Once `hasDirtySnapshotForOpenCycle`
   * is true, a room absent from this record is clean; before that snapshot,
   * the entire record is unknown rather than implicitly clean.
   *
   * Also distinct from the `dirtyWatermark*` fields below, which track the
   * RENDERER's local replica against the host. This is the leg further down
   * the chain - host against cloud - and it is the one that was missing when
   * the sync pill claimed "All changes synced" over bodies that existed
   * nowhere but the host's SQLite.
   */
  readonly artifactRoomDirtyByArtifactRoomId: Readonly<Record<string, boolean>>;
  /**
   * Host-side root-doc cloud-durability state from @1.1. `null` means this
   * open cycle has not received an atomic dirty snapshot (including a
   * negotiated @1.0 session that cannot provide one).
   */
  readonly rootDirty: boolean | null;
  /**
   * `true` only after the atomic @1.1 `dirtySnapshot` for this exact open
   * cycle. This is the authority boundary between unknown and clean: deltas
   * never establish it because their ordering cannot prove completeness.
   */
  readonly hasDirtySnapshotForOpenCycle: boolean;

  // ── Connection / permissions / dirty-tracking ────────────────────────
  readonly snapshotMeta: SnapshotMetaEpic | null;
  readonly permissionRole: PermissionRole | null;
  /** See `EpicControlProjection.confirmedPermissionRole`. */
  readonly confirmedPermissionRole: PermissionRole | null;
  /** See `EpicControlProjection.permissionRevision`. */
  readonly permissionRevision: number;
  /** See `EpicControlProjection.statusAuthorityEpoch`. */
  readonly statusAuthorityEpoch: string | null;
  /**
   * VISIBLE connection status: `deriveConnectionStatus(hostTransportStatus,
   * cloudSyncStatus, hasConnectedOnce)`. Write-gating and "can this surface
   * act right now" checks read this.
   *
   * It is a lossy blend by design - "host unreachable" and "host reachable,
   * cloud link down" both collapse to `reconnecting`. Anything that needs to
   * know WHERE unsynced work is sitting must read the three raw fields below
   * instead; see `@/lib/epic-sync-pill-state`.
   */
  readonly connectionStatus: StreamConnectionStatus;
  /**
   * Raw renderer↔host stream status, unblended. `open` means the host is
   * reachable and local edits are reaching a process that persists them
   * durably; anything else means unsent edits are held only in this window's
   * memory.
   */
  readonly hostTransportStatus: StreamConnectionStatus;
  /** The records lane's own status. See the projection's field of this name. */
  readonly recordsTransportStatus: StreamConnectionStatus;
  readonly controlTransportStatus: StreamConnectionStatus;
  /**
   * Host-observed state of the host↔cloud link for this Epic, mirrored from
   * `epic.subscribe@1.0` `cloudSyncStatus` frames. It remains optimistically
   * `connected` for compatibility with functional connection gates; the
   * separate freshness bit prevents that display default from becoming sync
   * proof.
   */
  readonly cloudSyncStatus: EpicCloudSyncStatus;
  /**
   * Where the epic is durable, at `@1.6` width.
   *
   * `null` here means the host said NOTHING, and at `@1.6` that reads as
   * unknown - never as synced. It is not a licence for the calm rendering;
   * see `deriveEpicDurabilityView`, which requires a POSITIVE statement
   * before it will resolve a missing durability claim as fine.
   */
  readonly durabilityStatus: EpicDurabilityStatusV15 | null;
  /** Present for a recognised paused reason, at `@1.6` width. */
  readonly durabilityPauseReason: EpicDurabilityPauseReasonV15 | null;
  /** Optional @1.5 distinction behind a durable promotion reservation. */
  readonly durabilityPromotionState: EpicPromotionState | null;
  /**
   * Whether this session has local (WAL) protection - `@1.6`.
   *
   * `null` means the host did not say, which is `unknown`: an unarmed session
   * used to be indistinguishable from an armed one, so the ONLY reading that
   * closes that hole is that silence is not protection.
   */
  readonly localProtection: EpicLocalProtection | null;
  /**
   * How the served document stands relative to the cloud - `@1.6`,
   * `s5-mirror-first-serving`. `null` means the host did not say: silence is
   * UNKNOWN, and unknown is not `current`.
   */
  readonly cloudFreshness: EpicCloudFreshness | null;
  /**
   * Whether this task's artifacts are reaching the cloud
   * (`epic.status.subscribe@1.2`). `null` means the host did not say.
   */
  readonly artifactSync: EpicArtifactSync | null;
  /** Whether live invalidations for this task are delayed (`epic.status.subscribe@1.3`). */
  readonly liveUpdatesDelayed: boolean;
  /** Whether outbound sync is blocked by a refusal (`epic.status.subscribe@1.3`). */
  readonly outboundSyncBlocked: boolean;
  /**
   * The reader's own changes that were refused after they had been accepted,
   * as the host last listed them (`epic.status.subscribe@1.3`). Empty when
   * there are none, and when the host does not report them.
   */
  readonly refusedChanges: readonly RefusedChange[];
  /** Items affected when this task was converted (`epic.status.subscribe@1.5`), or `null`. */
  readonly conversionLoss: EpicConversionLoss | null;
  /**
   * The host's last word on the migration lesson (`epic.status.subscribe@1.6`),
   * or `null` for none. A surface reads it through `useMigrationLesson`.
   */
  readonly lesson: EpicMigrationLesson | null;
  /**
   * Whether the status held here is the host's word now: said on this
   * connection, under the epoch of its status snapshot, and after the last
   * change of access. An earlier one is kept but does not count. A connection
   * that is held and resumed is still the same one.
   */
  readonly hasCurrentStatusSnapshot: boolean;
  /**
   * Goes up with each new connection after the first, as the task begins to
   * load again, and with each new state of it the host names on an open one.
   */
  readonly statusCycle: number;
  /**
   * Whether the peer serving this stream negotiated the `@1.6` minor that
   * carries the three legs above - `s5-status-truthfulness`. Every one of
   * those legs is optional on the wire, so `null` alone cannot say WHICH
   * silence it is; this bit is what separates a pre-`@1.6` peer from a
   * `@1.6` peer that stated UNKNOWN.
   */
  readonly durabilityLegsNegotiated: boolean;
  /** Whether this connection can report `epic.subscribe@1.4` durability. */
  readonly durabilityStatusNegotiated: boolean;
  /**
   * The last durability the host actually STATED, kept across subscription
   * cycles - unlike {@link durabilityStatus}, which a reconnect clears. See
   * the projection's field of this name for the full rule.
   */
  readonly retainedDurabilityStatus: EpicDurabilityStatusV15 | null;
  /** The pause reason observed beside {@link retainedDurabilityStatus}. */
  readonly retainedDurabilityPauseReason: EpicDurabilityPauseReasonV15 | null;
  /** `true` only after a cloud-status frame for this exact open cycle. */
  readonly hasFreshCloudSyncStatus: boolean;
  /**
   * Latched by the first genuine cloud `connected` frame on this subscription
   * (never by the optimistic default), and cleared on re-subscribe. Separates a
   * first-time bootstrap from a real reconnect for display purposes only.
   */
  readonly hasConnectedOnce: boolean;
  readonly accessLost: boolean;
  /**
   * Set once when the host emits `epicDeleted` - a remote delete observed
   * while this session was open - carrying the deletion attribution for the
   * close toast. Terminal: the app-level access coordinator force-closes the
   * tab in response, so it is never cleared within a session's lifetime.
   */
  readonly epicDeleted: EpicDeletedAttribution | null;
  readonly snapshotLoaded: boolean;
  /** See `EpicRecordsProjection.reloading`; what is drawn asks `showsTask`. */
  readonly reloading: boolean;
  /**
   * Live major-migration state for this epic, mirrored from `epic.subscribe@1.0`
   * `migrationStarted` and `migrationProgress` frames. `idle` is the default
   * and the value snapshot frames return to on success. `running` drives the
   * migration-progress modal; `error` drives the same modal's failure state.
   */
  readonly migration: EpicMigrationSlice;
  /** The chat migration on the status lane's host - see `EpicControlProjection`. */
  readonly chatMigration: ChatMigrationSlice;
  /** Exact team host proved by this live renderer binding, for the task census. */
  readonly ordinaryTeamCensusHostId: string | null;
  readonly chatMigrationRetryPending: boolean;
  // UNAUTHORIZED stays on `onAuthError` so the sign-out cascade owns it; only
  // non-UNAUTHORIZED fatal closes (e.g. INCOMPATIBLE) land here.
  readonly snapshotFetchError: SnapshotFetchError | null;
  /** Uncovered edits in this window, including detached predecessors. */
  readonly isDirty: boolean;
  /** Present while the registry holds a detached handle with uncovered edits. */
  readonly retainedUnsyncedEdits: { readonly liveIsDirty: boolean } | null;
  readonly localRootEditRevision: number;
  readonly localBodyEditRevision: number;
  readonly locallyDivergentRoomIds: readonly string[] | null;
  readonly dirtyWatermarkStateVectorBase64: string | null;
  readonly latestHostStateVectorBase64: string | null;
  readonly unsyncedQueueSize: number;
  readonly writeCommands: readonly CommandRecord<EpicWriteCommandIntent>[];
  /**
   * This device's renames, status changes and moves on a task whose artifact
   * rows come from the index lane, for the tree and the pinned readers to
   * draw. Display only. `NO_INDEX_WRITES` while there are none.
   */
  readonly indexWrites: IndexWrites;
  /** The worker's retained fields plus this renderer's admission reservations. */
  readonly occupiedWriteFields: OccupiedWriteFields;
  readonly writeSessionEnded: boolean;
  /** Per-mutation lifecycle for comments sent by this handle's renderer. */
  readonly poolCommentWrites: ReadonlySet<symbol>;
  beginPoolCommentWrite: () => (() => void) | null;

  // ── Persisted UI focus ───────────────────────────────────────────────
  readonly lastFocusedArtifactId: string | null;
  readonly lastFocusedThreadId: string | null;

  // ── Actions: focus + connection lifecycle ────────────────────────────
  setLastFocusedArtifactId: (artifactId: string | null) => void;
  setLastFocusedThreadId: (threadId: string | null) => void;
  /**
   * Discards the renderer's local dirty signal and any offline-buffered
   * bytes. Used by quit-and-discard flows where the session is about to
   * be torn down anyway.
   */
  discardUnsyncedEdits: () => void;
  /**
   * Rebinds the live stream so the next host snapshot replaces the local
   * Y.Doc replica without dropping the owning registry/session entry.
   */
  requestFreshSnapshot: () => void;
  refreshArtifactMembership: () => Promise<boolean>;
  /**
   * Stops this session's transport waiting out its backoff and re-dials now.
   *
   * Keeps everything: no snapshot is dropped, no replica replaced, no queue
   * cleared. The socket was already going to redial - this only declines to
   * wait for it - so there is nothing to refuse over and no dirty-session
   * gate.
   */
  wakeTransport: () => void;
  /**
   * Sends a `retryMigration` client frame so the host re-runs an
   * interrupted major migration without dropping the `epic.subscribe`
   * session. The store immediately moves migration state from `error` back
   * to `running` so the modal shows progress for the retry attempt.
   * No-op when no migration has been observed on this session.
   */
  retryMigration: () => void;
  /**
   * The chat migration's Try again: asks the status lane's host to run it
   * again. `chatMigrationRetryPending` holds until the host answers.
   */
  retryChatMigration: () => void;
  enqueueWriteCommand: (
    intent: EpicWriteCommandIntent,
  ) => Promise<string | null>;
  submitWriteCommand: (
    intent: EpicWriteCommandIntent,
  ) => "busy" | Promise<string | null>;
  retainWriteCommandSend: (
    commandId: string,
    send: Promise<WriteCommandOutcome>,
  ) => void;
  /**
   * Whether a write may go out as things stand now. Main asks before it makes
   * the request, and again wherever the request still waits to leave.
   * `fieldValues` is every value a lane write's field may show with no peer's
   * edit, as its request says, `null` where that is not known.
   */
  laneWriteStanding: (
    commandId: string,
    intent: EpicWriteCommandIntent,
    fieldValues: readonly (string | number | null)[] | null,
  ) => LaneWriteStanding;
  /**
   * The transport took an attempt of a write to send it, so from now on it may
   * run: for a lane write, tells the write queue so.
   */
  laneWriteHandedOff: (
    commandId: string,
    attempt: number,
    intent: EpicWriteCommandIntent,
  ) => void;
  /**
   * What an attempt of a write that ended in `cause` fails as, and whether it
   * may have run: for a lane write, whether any attempt of it may have. Such a
   * lane write is never ended as unsent (`REFUSED_RETRY_IN_DOUBT`).
   */
  writeCommandFailure: (
    commandId: string,
    intent: EpicWriteCommandIntent,
    cause: unknown,
  ) => WriteCommandOutcome;
  /**
   * The host applied an attempt the transport took: main's sighting
   * of a lane write's artifact for its reply to carry, `null` for any other.
   */
  laneWriteApplied: (
    commandId: string,
    attempt: number,
  ) => LaneReplySighting | null;
  /** Admits a durable artifact write receipt into the matching cloud page scope. */
  noteArtifactWriteReceipt: (
    commandId: string,
    intent: ArtifactWriteReceiptIntent,
    authorityEpoch: string | null,
    committedSeq: number | undefined,
  ) => void;
  writeCommandSend: (commandId: string) => Promise<WriteCommandOutcome> | null;
  waitForWriteCommand: (
    commandId: string,
  ) => Promise<CommandRecord<EpicWriteCommandIntent>>;
  preparePoolReplacementWrites: (
    prefix: readonly EpicWriteAdoptionCandidate[],
    ownsSuccessor: () => boolean,
  ) => PoolReplacementWriteSettlements;
  pendingPoolReplacementAdoptions: () => readonly Readonly<PendingPoolReplacementAdoption>[];
  /** Follows outcomes claimed at the winning pool replacement. */
  followReplacementWrites: (
    settlements: PoolReplacementWriteSettlements,
  ) => void;
  retryWriteCommand: (commandId: string) => void;
  discardWriteCommand: (commandId: string) => void;
  /**
   * Publishes the host's `epic.listChatRecords` answer into the record table.
   *
   * Idempotent and change-gated: an answer that says the same thing as the last
   * one writes nothing, so the poll behind it costs no renders while an epic is
   * quiet.
   *
   * MERGED against what the push has already delivered, not clear-and-replace:
   * a served row is revision-guarded like an `upsert` delta (an answer issued
   * before a push carries an OLDER version of the row, and overwriting with it
   * would regress a version the client has already shown - and hand the
   * optimistic overlay's dead sweep a stale value it reads as terminal
   * supersession, killing a healthy pending chain), and a row the answer omits
   * is retracted only if it was already held when the answer was ISSUED.
   * `issuedAtSeq` is where {@link OpenEpicState.peekChatIngestSeq} stood when
   * the request was dispatched - the caller captures it immediately before the
   * RPC and hands it back with the answer. `null` (no session to read at
   * dispatch) falls back to the previous answer's watermark, which holds an
   * omitted row for one extra pass instead.
   *
   * Never called in doc-only mode - an older host answers `E_HOST_UNSUPPORTED`
   * and the caller simply does not call this, leaving the record slice empty and
   * `chats` identical to the doc projection.
   */
  applyChatRecords: (
    records: readonly CompatibleChatRecordSummary[],
    issuedAtSeq: number | null,
  ) => void;
  /**
   * Publishes the `unchanged` arm of an `epic.listChatRecords@1.3` answer: the
   * rows this client holds are still current, and these are the recency facts
   * a QUIET write moved since the client's `touchRevision`.
   *
   * Applied under the same strictly-exceeds rule a full row is applied under,
   * so a replayed or reordered patch is dropped rather than merged. A patch for
   * a row this session does not hold is dropped too - there is nothing to carry
   * the recency on, and the next snapshot brings the row itself.
   *
   * NOT a rows answer with an empty list: this one omits every row and
   * retracts none, which is why it has its own seam. See
   * {@link OpenEpicState.applyChatRecords} for the omission rule it does not
   * take part in.
   */
  applyChatRecordTouches: (patches: readonly RecordListRecencyPatch[]) => void;
  /**
   * Restates {@link OpenEpicState.evictedChatIds} from the rows of an
   * `epic.listChatRecords` SNAPSHOT. Never called for the `unchanged` arm,
   * which carries no rows and so keeps the set as it stands.
   */
  applyChatRecordEvictions: (rows: readonly ChatRecordEvictionRow[]) => void;
  /**
   * Restates {@link OpenEpicState.chatRecordRefs} from the rows of an
   * `epic.listChatRecords` SNAPSHOT, merged against the request's dispatch
   * sequence: a row a stream delta wrote after dispatch stays even when the
   * snapshot omits it, and a chat removed after dispatch stays removed even
   * when the snapshot lists it. Never called for the `unchanged` arm, which
   * keeps them as they stand.
   */
  applyChatRecordRefs: (
    rows: readonly ChatRecordRefRow[],
    issuedAtSeq: number | null,
    publicIdStated: boolean,
    /** The viewer the list was asked for: a snapshot for anyone but the signed-in viewer is dropped. */
    askedForViewer: string,
  ) => void;
  /**
   * The chat-record ingest counter as it stands now - the value a list
   * request captures at dispatch and passes back to
   * {@link OpenEpicState.applyChatRecords} as `issuedAtSeq`. Monotonic, per
   * session; every accepted row write advances it.
   */
  peekChatIngestSeq: () => number;
  /** Adds to {@link OpenEpicState.chatsAhead} until `source` ends them. */
  showChatsAhead: (ahead: OpenChatRows, source: ChatsAheadSource) => void;
  /** Marks the record list authoritative after success or unsupported. */
  markChatRecordListAuthoritative: () => void;
  /** Sent after an answer's rows, so it is read back once they are applied. */
  noteChatRecordListCycle: (statusCycle: number) => void;
  setChatRecordListFailed: (failed: boolean) => void;
  recordChatPublicationRedirectRevision: (
    revision: string | null,
    supported: boolean | null,
    answerSequence: number,
    snapshotChatIds: readonly string[] | null,
  ) => void;
  /**
   * Publish changed metadata and coverage before dispatching the rows to
   * the worker, then reconcile evictions and references against the latest
   * state. A worker projection can arrive synchronously during dispatch.
   */
  applyChatRecordSnapshot: (snapshot: ChatRecordSnapshotWrite) => void;
  /**
   * Applies `host.chatRecords.subscribe` deltas, in order and as one change -
   * the push half of the same record table
   * {@link OpenEpicState.applyChatRecords} fills from the poll.
   *
   * Push is the trigger and the poll is the backup, so both write the same
   * slice and neither owns it: a host without the stream loses latency and
   * nothing else, and a delta lost to a disconnect is repaired by the next
   * 20s list read.
   *
   * `upsert` is REVISION-GUARDED: `revision` is per-chat monotonic and the only
   * ordering fact on the ROW, so a delta whose revision does not strictly
   * exceed the one already held is dropped. The row's `head` is ordered
   * separately and lands regardless - see
   * {@link OpenEpicState.chatRecordHeads}. That is what makes replayed, reordered and
   * duplicated frames harmless without any merge logic. `remove` carries no
   * revision and needs none - it applies unconditionally and idempotently, and
   * is remembered in {@link OpenEpicState.chatRetractions}.
   *
   * Callers must route by `delta.epicId` before calling: the subscription is
   * host-scoped and covers every open epic, and this store is one of them.
   */
  applyChatRecordDeltas: (deltas: readonly ChatRecordDelta[]) => void;
  /**
   * Folds `host.chatRecords.subscribe` chat deltas into
   * {@link OpenEpicState.chatRecordRefs}, beside
   * {@link OpenEpicState.applyChatRecordDeltas}. Ordered by the stream, not by
   * revision: an upsert restates its own row, its public id stated when the
   * frame's minor carries the key, and a removal drops every owner's row
   * under the chat id. `answeredForViewer` is the user the stream instance
   * that answered was built for; a frame from an unknown viewer (`null`) or
   * any but the signed-in one changes nothing.
   */
  applyChatRecordRefDeltas: (
    deltas: readonly ChatRecordDelta[],
    answeredForViewer: string | null,
  ) => void;
  /**
   * Whether the session takes no copy of `row` from a read by id: this person
   * deleted it, the stream removed it at or above its watermark, a copy above
   * its watermark came before, or it states no watermark.
   */
  refusesChatRow: (row: ChatRecordSummaryV116) => boolean;
  /**
   * Takes chat rows a read by id brought, and drops the `ended` rows, which
   * the task's list does not hold: that is no word on whether their chats still
   * exist, and nothing stored changes. Neither says anything of any other chat.
   * A public id the server could not state (`null`) is taken as not stated.
   */
  applyChatRowsReadById: (
    rows: readonly ChatRecordSummaryV116[],
    ended: readonly ChatRowIdentity[],
  ) => void;
  /** Reconcile an acknowledged mutation without manufacturing a host-stream event. */
  applyConfirmedChatMutation: (mutation: ConfirmedChatMutation) => void;
  /**
   * Which STORE GENERATION the ingest counter above belongs to. The
   * counters are per-store and restart at zero when an epic session is
   * rebuilt after eviction, while the TanStack cache outlives the store - and
   * a fence from another generation is numerically meaningless here, since
   * replayed as-is its (typically larger) value lets the omission pass retract
   * rows the old counter never covered.
   *
   * So the record hooks put THIS VALUE IN THEIR CACHE KEY
   * (`use-epic-chat-records.ts`). A cached
   * answer therefore belongs to exactly one session: a rebuilt store is a
   * different cache entry, its first read is a real request, and no fence can
   * cross a generation in the first place. That also makes renderer parking
   * honest - a park releases the session, and the show that
   * follows re-reads instead of replaying the pre-park answer.
   *
   * The hooks used to carry this alongside the fence and compare the two at
   * apply. That check is gone: with the generation in the key it could not
   * fire, and a guard that cannot fire is not a second mechanism, only a claim
   * a later reader would trust. Module-monotonic; never reused across
   * generations.
   */
  ingestFenceIdentity: number;
  /**
   * Rebuilds the record slices for the CURRENTLY signed-in user from the raw
   * rows this session has retained, since they are built for one owner at
   * ingest.
   *
   * Internal, and driven by exactly one caller: the auth subscription, on a
   * user switch. The slice is keyed on the record id alone and so can only
   * ever represent one owner's rows, which means a user switch has to REBUILD
   * it - re-projecting alone would keep serving the previous identity's
   * selection. Retained rows make that lossless.
   */
  republishChatRecordsForCurrentUser: () => void;
  /**
   * Retains a chat this client has had a host create, so it renders from the
   * moment the create is answered instead of when its record completes the
   * round trip - see `./pending-chat-creations`.
   *
   * Idempotent per `(ownerUserId, chatId)`. Refused for a chat this session has
   * already seen retracted (removal is absorbing, and a creation cannot argue
   * with it), and refused while no user is signed in (a stand-in that cannot say
   * whose it is could be retired by a stranger's same-id row, or shown to
   * whoever signs in next). Every creation surface gets this for free: the shared
   * `epic.createChat` mutation hooks call it, so the registration cannot drift
   * from the request the way a per-surface copy would.
   */
  beginPendingChatCreation: (pending: PendingChatCreation) => void;
  /**
   * Retains the creations a session this one replaced in place was still
   * holding, with their original owner and `createdAt`, under the same gates
   * as {@link OpenEpicState.beginPendingChatCreation}.
   */
  carryPendingChatCreations: (creations: readonly unknown[]) => void;
  /**
   * Shows the chat rows a session this one replaced in place was showing, each
   * until this session hears of that chat, so the agents list is never empty
   * across the swap - see `runtime/provisional-record-rows.ts`. Real rows and
   * pending creations win over them. A later carry replaces the earlier one,
   * and none is taken once this session's own list has answered.
   * `standIns` is the replaced session's own, so its pending creations are not
   * carried this way and its provisional rows keep their source host.
   */
  carryProvisionalRecords: (
    chats: ChatsSlice,
    standIns: RecordStandIns,
  ) => void;
  /**
   * The creations this session's worker holds open, read so a swap can carry
   * them - see {@link PendingChatCreationsRead}. `null` when the worker is gone
   * or does not answer within {@link PENDING_CHAT_CREATIONS_READ_TIMEOUT_MS}:
   * the swap then carries nothing.
   */
  readPendingChatCreations: () => Promise<PendingChatCreationsRead | null>;
  /**
   * Drops a retained creation because it will never produce a record - the
   * create call failed.
   *
   * Keyed by `chatId` ALONE, unlike the retention itself, because the failing
   * caller knows the id it sent and not the profile that was signed in when the
   * retention happened. Deliberate rather than sloppy: this map holds only
   * creations THIS session initiated, so an id names at most one of them, while
   * narrowing to the currently signed-in user would strand a ghost row for a
   * chat that does not exist whenever the account moves between a request and
   * its refusal. It is NOT a claim that `chatId` is unique - it is not, and
   * every path that reconciles against a RECORD keys on the owner too.
   *
   * NOT the success path - a creation that lands is expired by its own record
   * arriving, through whichever of the poll or the delta stream gets there
   * first, so the row never blinks out between the two.
   */
  clearPendingChatCreation: (chatId: string) => void;
  /**
   * Retires a retained creation whose chat a published cloud row now serves,
   * matched on `(chatId, ownerHostId)` - see
   * `ChatRecordTable.expirePendingCreationForCloudRow`. A no-op when nothing
   * this session created matches.
   */
  expirePendingChatCreationForCloudRow: (
    row: PendingChatCreationCloudRow,
  ) => void;
  /** Forcibly closes the underlying stream session. Idempotent. */
  dispose: () => void;
  /**
   * Closes the transport but KEEPS the Y.Doc, its replica and the unsynced
   * queue alive and readable. Idempotent.
   *
   * The partial teardown a retained-dirty buffer needs (F10): after a host
   * re-point the previous handle still holds unsynced edits the user has not
   * been offered a decision about, so it cannot be disposed - but it must not
   * keep dialing either. `EpicStreamClient` subscribes through the shared
   * `WsStreamClient`, whose dial reports feed the selection authority's
   * `ingestDial`; a retained handle reconnect-looping against a host the
   * window has left would report dials from it, into the very evidence stream
   * host-death detection reads. Its staleness guard does not filter them - it
   * drops on `incarnationId` mismatch, and a retained handle is the same
   * renderer incarnation. It would also reintroduce an idle-publish floor
   * driven by write activity on a machine the user is no longer on.
   *
   * The store's projected state (`isDirty`, `unsyncedQueueSize`) deliberately
   * freezes at its retention-time values: the detached handle takes no further
   * input, so the frozen reading IS the honest one, and it is what the
   * unsynced-edits projection reports. `discardUnsyncedEdits` still works -
   * it operates on local state only - which is what lets the user act on a
   * retained buffer.
   */
  detachTransport: () => void;

  // ── Optimistic metadata overlay (Phase 1.1) ──────────────────────────
  // Each `begin*` stamps a client request id, patches the published
  // projection, and returns that id; the caller fires the RPC and reports
  // its outcome through `retirePendingMutation` - "landed" on ack, "failed"
  // on terminal failure - riding the mutation PROMISE, never a per-call
  // `onSettled` (TanStack drops those on unmount and on consecutive
  // `mutate()` calls). `null` means nothing was stamped (refused, or the
  // value already matches).
  //
  // These cover EVERY plane, which the doc write above does not: a
  // registry-backed chat has no doc entry, so
  // `renameArtifact` no-ops for it and has done since chats moved off YJS.
  /** Optimistic rename for an artifact or chat. */
  beginRenameMutation: (
    nodeId: string,
    nextTitle: string,
  ) => Promise<string | null>;
  /** Optimistic epic-header title change. */
  beginEpicTitleMutation: (nextTitle: string) => Promise<string | null>;
  /** Optimistic reparent, validated against the projected tree. */
  beginReparentMutation: (
    nodeId: string,
    newParentId: string | null,
  ) => Promise<string | null>;
  /**
   * Report a mutation's RPC outcome. `"failed"` (terminal failure only - a
   * retryable transport error must stay pending or the row flaps) drops the
   * patch, revealing whatever the host actually has. `"landed"` marks the
   * entry acked: it keeps patching the display until the authoritative row
   * catches up - the ack proves the host holds this value, so dropping it at
   * ack time would snap the row back to a stale slice - and is swept from the
   * map by the first full projection that sees the row caught up or
   * overwritten.
   */
  retirePendingMutation: (
    requestId: string,
    outcome: "landed" | "failed",
  ) => Promise<boolean>;
  /**
   * Whether `requestId` is the LAST-STAMPED rename for its node - the guard
   * the persisted canvas-tab snapshot writes on. RPC settles are not
   * ordered: with two renames in flight, the older one's success arm can
   * run after the newer one's, and writing its captured title into the
   * snapshot would preserve the superseded value across cold renders.
   *
   * Deliberately answered from a stamp TOMBSTONE rather than the live
   * chain: a successful rename's own echo can reach the store before its
   * RPC settles, and the dead sweep then removes the chain as an off-anchor
   * move - a chain-membership answer would refuse the only persisted-tab
   * write of a rename that SUCCEEDED. The tombstone survives the sweep, so
   * the only acks it refuses are ones a newer stamp genuinely superseded.
   */
  isLatestRenameStamp: (nodeId: string, requestId: string) => Promise<boolean>;
  // ── Actions: live-Y escape hatches ───────────────────────────────────
  /**
   * Returns the live `Y.XmlFragment` backing an artifact's body. The
   * fragment is the doc-owned reference Tiptap's
   * `@tiptap/extension-collaboration` binds to - handing back a snapshot
   * copy would defeat the live sync.
   *
   * Artifact-room-routed: resolves the artifact's `artifactRoomId` from root metadata,
   * then returns `artifact-body:{artifactId}` from the matching artifact-room doc.
   * Returns `null` when the artifact does not exist, has no `artifactRoomId`
   * yet, or its artifactRoom is not currently `ready`. Editors must call
   * {@link getArtifactBodyAvailability} to differentiate
   * "still loading" from "no body".
   */
  getArtifactFragment: (artifactId: string) => Y.XmlFragment | null;
  /**
   * Returns the artifact-room-scoped Awareness instance hosting `artifactId`'s body
   * presence channel, or `null` when the artifactRoom is not currently `ready`.
   *
   * CollaborationCaret bindings on artifact-room-doc fragments must consume this
   * instance - feeding the root Epic awareness into a artifact-room-doc-bound
   * editor would mis-route per-artifact-room presence frames through the root
   * channel and lose the per-artifact-room caret/cursor topology.
   */
  getArtifactBodyAwareness: (artifactId: string) => Awareness | null;
  /**
   * Reports the availability of the artifact-room hosting `artifactId`'s body.
   * Returns `unavailable` when the artifact has no `artifactRoomId` yet or
   * when the artifactRoom is not tracked. Editors render an unavailable/retrying
   * placeholder for any value other than `ready` - and bind a live
   * fragment only when this returns `ready`.
   */
  getArtifactBodyAvailability: (
    artifactId: string,
  ) => EpicArtifactRoomAvailability;
  /**
   * The key the artifact-body tier holds this artifact's live doc under, for the
   * one consumer that re-takes a lease when that doc's identity changes. The
   * `@1` arm answers with the artifact's room; the lane arm answers with the
   * artifact id, because `artifact.subscribe` has no rooms. See the runtime.
   */
  getArtifactBodyDocKey: (artifactId: string) => string | null;
  isArtifactBodyReconnecting: (artifactId: string) => boolean;
  retryArtifactBody: (artifactId: string) => void;
  /**
   * Materialize the artifact-room backing `artifactId`'s body and hold it
   * materialized until the returned release is called.
   *
   * Rooms the host opens are cached as encoded update bytes, not as live
   * `Y.Doc`s - a Yjs doc keeps one `Item` struct per edit forever, so a room
   * an agent has rewritten many times is orders of magnitude larger
   * materialized than encoded. {@link getArtifactFragment} therefore returns
   * `null` for a room with no lease: every caller that needs a live fragment
   * (editors, export) must take one first.
   *
   * Release is idempotent, and safe to call after the store is disposed. The
   * room is not demoted immediately on the last release - it lingers so tile
   * remounts do not pay to re-materialize - and never while local edits are
   * still unacknowledged by the host.
   */
  acquireArtifactBodyLease: (artifactId: string) => () => void;
  /**
   * {@link acquireArtifactBodyLease} for a caller that can WAIT for the body,
   * rather than one that must return a cleanup synchronously.
   *
   * The lease above is deliberately sync-in / async-underneath, because its
   * caller is a `useLayoutEffect`. A holder that reads the fragment right
   * after taking it therefore reads it before any grant has landed, and
   * `getArtifactFragment` answers `null` for a doc that is not resident yet -
   * which on the lane arm's ordinary cold open is the NORMAL outcome, not a
   * failure: the grant resolves `"awaiting-seed"` with no bytes and the
   * install arrives later through `retryAwaitingBodies`.
   *
   * A SECOND member rather than a `ready` field on the one above, because the
   * sync caller's signature is the reason that one exists at all.
   */
  acquireResidentArtifactBodyLease: (
    artifactId: string,
    /**
     * What the LAST release does with the body. `"linger"` for anything a
     * human may return to; `"immediate"` for a transient programmatic hold
     * whose caller knows it will not - see `ArtifactBodyRetention`.
     */
    retention: ArtifactBodyRetention,
  ) => ArtifactBodyResidentLease;
  /** Snapshot-read the title for optimistic-rename rollback. */
  readArtifactTitle: (artifactId: string) => string | null;
}

/**
 * The longest a replacement session holds back its carried writes, once
 * prepared, for its own pins to answer for the lane writes among them.
 */
const CARRIED_PROOF_WAIT_MS = 30_000;

/** A record hold or subscription on a handle with no index lane: nothing to end. */
const NO_RECORD_HOLD = (): void => undefined;

interface PendingPoolReplacementAdoption {
  readonly command: AdoptedCommand<EpicWriteCommandIntent>;
  readonly fieldKey: string | null;
  activationPosted: boolean;
}

export type PoolReplacementWriteSettlements = ReadonlyMap<
  string,
  Promise<CommandRecord<EpicWriteCommandIntent>>
>;

export interface OpenEpicBodyCarryScope {
  readonly artifactId?: string;
  readonly exclude?: ReadonlySet<string>;
  readonly cuts?: readonly RendererBodyCutRef[];
  readonly heldPrefix?: true;
  readonly acknowledged?: readonly AcknowledgedBodyCarry[];
}

export interface OpenEpicBodyCarryPin {
  readonly binding: WriteBinding;
  /** The displayed attachment whose current cuts may extend this prefix. */
  readonly heldAttachment?: BodyTarget["attachment"] | undefined;
  readonly manifest: Promise<CapturedBodyCarryManifest>;
  readonly settleOwners?: (coverage: BodyOwnerCoverage) => void;
  readonly isBindingCurrent: () => boolean;
  readonly isCurrent: () => boolean;
}

export interface BodyEditorBinding {
  readonly doc: Y.Doc;
  readonly fragment: Y.XmlFragment;
  readonly awareness: Awareness;
}

export interface PreparedBodyEditorInstall {
  install(): void;
  fallback(error: unknown): void;
  dispose(): void;
}

type PrepareBodyEditorInstall = (
  binding: BodyEditorBinding,
) => PreparedBodyEditorInstall | null;

export interface BodyEditorHandoff {
  drain(): boolean;
  /** An input method composition is open in the editor. */
  composing(): boolean;
  onInputSettled(listener: () => void): () => void;
  ownsBinding(binding: BodyEditorBinding): boolean;
  prepareInstall: PrepareBodyEditorInstall;
}

const mountedBodyEditors = new Set<{
  readonly epicId: string;
  readonly userId: string | null;
  readonly artifactId: string;
  readonly editor: BodyEditorHandoff;
}>();
const mountedBodyEditorObservers = new Set<
  (epic: string, user: string | null, artifact: string) => void
>();

interface HeldBodyCarryAdoption {
  readonly ownsCut: () => boolean;
  readonly adopt: (
    publish: () => void,
    accept: (() => boolean) | undefined,
  ) => boolean;
  readonly source: OpenEpicStoreHandle;
  /** The held body's `sourceRecord`: see `HeldArtifactBody`. */
  readonly sourceRecord: ArtifactRecord | null;
  readonly prefixCuts: readonly RendererBodyCutRef[];
  readonly priorCuts: readonly RendererBodyCutRef[];
  readonly armInput: (
    editors: readonly BodyEditorHandoff[],
  ) => (blocked: boolean) => void;
  readonly signal: AbortSignal;
}

type HeldBodyCarryCommit = RuntimeWorkerCallRequest<"body/accept-carry"> &
  Readonly<{ admission: "commit" }>;

type StagedBodyCarries = StagedBodyCarryBatch<OpenEpicBodyCarryPlacement> & {
  readonly attempt?: BodyCarryAttempt;
  readonly checked?: CheckedPlacing;
  readonly candidate?: Y.Doc;
  /** The kept staging that placed every carry here, which a drain extends. */
  readonly staging?: HeldCarryStaging;
};

/** A held carry staged on a candidate kept from one capture to the next. */
interface HeldCarryStaging {
  readonly resident: Y.Doc;
  readonly records: SessionRecords;
  readonly authority: Y.Snapshot | null;
  readonly binding: WriteBinding;
  readonly docGuid: string;
  readonly candidate: Y.Doc;
  readonly attempt: BodyCarryAttempt;
  readonly batch: BodyCarryBatch<OpenEpicBodyCarryPlacement>;
  carries: readonly OpenEpicBodyCarryPlacement[];
}

/** The carries `next` would stage first are the ones already staged. */
function extendsCarries(
  staged: readonly OpenEpicBodyCarryPlacement[],
  next: readonly OpenEpicBodyCarryPlacement[],
): boolean {
  return (
    next.length >= staged.length &&
    staged.every((carry, index) => {
      const other = next[index];
      return (
        other.source === carry.source &&
        other.work === carry.work &&
        other.sourceBinding === carry.sourceBinding &&
        other.authored === carry.authored &&
        other.isCurrent === undefined &&
        carry.isCurrent === undefined
      );
    })
  );
}

/** One pause of a session's chain batches. Several can be in force. */
export interface BodySendingPause {
  /**
   * True once no batch can start: `readBodyDelivery` then states every batch
   * that did. False when this pause ended first or the session cannot pause.
   */
  readonly settled: Promise<boolean>;
  /** Ends this pause. The last one to end sends what is queued. */
  readonly resume: () => void;
}

interface PlacementSettlement {
  readonly settlement: BodyProgressResult | Promise<BodyProgressResult>;
}

type HeldCarryAttempt =
  | BodyProgressResult
  | {
      readonly kind: "accepted";
      readonly settlement: Promise<BodyProgressResult> | null;
    };

/**
 * The first content this app version cannot read in any of `updates`, or
 * null. Each update is read on its own, as the replay reads each one.
 */
function undeclaredBodyContentIn(
  artifactId: string,
  updates: Iterable<Uint8Array | null>,
): string | null {
  for (const update of updates) {
    const content =
      update === null ? null : findUndeclaredBodyContent(artifactId, update);
    if (content !== null) return content;
  }
  return null;
}

function replaySourceUpdates(source: ArtifactBodyReplaySource): Uint8Array[] {
  return [source.baseUpdate, source.localUpdate];
}

/** A worker refusal to end a named grant. `not-held` means nothing is left. */
function grantEndRefusal(
  reason: "not-held" | "newer-generation" | "pinned" | null,
): GrantEndAnswer {
  if (reason === "not-held") return "ended";
  return reason === "pinned" ? "pinned" : "refused";
}

interface ManagedHeldBodyCarry {
  readonly stage: (
    resident: Y.Doc,
    keepCandidate: boolean,
  ) => StagedBodyCarries | null;
  /** Whether the destination keeps this candidate for its next capture. */
  readonly keeps: (candidate: Y.Doc) => boolean;
  /**
   * `staged` with these held cuts placed after it on the same candidate, or
   * null when any of them cannot be placed there.
   */
  readonly extend: (
    tail: readonly RendererBodyCutRef[],
    staged: StagedBodyCarries,
  ) => StagedBodyCarries | null;
  readonly commit: (
    request: HeldBodyCarryCommit,
    staged: StagedBodyCarries,
  ) => Promise<BodyProgressResult>;
}

export interface OpenEpicBodyCarryPlacement {
  readonly sourceBinding?: string;
  readonly work: OwedBodyWork;
  readonly artifactId: string;
  /** The session the edits were typed in. */
  readonly origin?: object;
  readonly source: ArtifactBodyReplaySource;
  readonly rendererCuts?: readonly RendererBodyCutRef[];
  readonly authored?: RendererBodyCutRef | undefined;
  readonly acknowledged?: { readonly origin: object; readonly cutId: string };
  readonly isCurrent?: () => boolean;
  readonly covered: () => void;
}

type ResolveBodyWork = (
  artifactId: string,
  sources: readonly OwedSource[],
  target: BodyTarget,
  binding: WriteBinding,
) => OwedBodyWork | null;

/**
 * Notes on the device that the body's kept edits are about to be placed in
 * `docGuid`, for no longer than `waitMs`. Null when there is nothing to wait
 * for.
 */
type NotePlacing = (
  artifactId: string,
  docGuid: string,
  waitMs: number,
) => Promise<void> | null;

/** Edits kept by an earlier run, restored into a document's binding. */
export interface HeldBodyRestore extends RestoredBodyEdits {
  /**
   * Runs `arrived` once the document comes and is accepted for install. Null
   * when it is shown or on its way to that: it is not what is missing.
   */
  readonly waitForDocument: (arrived: () => void) => (() => void) | null;
}

export interface OpenEpicStoreHandle {
  readonly epicId: string;
  readonly artifactPages?: ArtifactPageSession;
  readonly userId: string | null;
  /**
   * The host this session was established against - fixed for the handle's
   * whole life. A host change is clone-not-migrate (this file's AGENTS.md):
   * the provider tears the session down and acquires a new handle, it never
   * repoints this one, so nothing here needs to observe it changing.
   *
   * Read by the registry's cap-eviction guard (`epicIsBusy`) to tell whether
   * the activity plane's union - built by ONE serving host - can speak for
   * THIS session at all.
   */
  readonly hostId: string;
  /**
   * What the spawner reduces this session's projection stream into.
   *
   * Handed OUT rather than taken in, because the store is what knows the
   * slice's shape - and the spawner owns the one watermark, so a second
   * reducer over the same stream is unreachable. The provider wires these into
   * the spawn; nothing else may.
   */
  readonly projection: RuntimeProjectionHandlers<
    Partial<EpicRuntimeProjection>
  >;
  /**
   * The body plane's return leg, handed OUT for the same reason `projection`
   * is: the store owns the live docs, and the worker that feeds them is
   * spawned before this store exists. The provider wires these into the spawn;
   * nothing else may.
   */
  readonly body: EpicRuntimeBodyReturnTarget;
  readonly bindOwedBodyWork?: (resolve: ResolveBodyWork) => void;
  readonly bindPlacingNotes?: (note: NotePlacing) => void;
  readonly getBodyWriteBinding?: () => WriteBinding;
  readonly observeBodyCuts?: (
    observer: (event: RendererBodyCutEvent) => void,
  ) => () => void;
  readonly hasUnattributedWork?: () => boolean;
  /**
   * True when the live renderer holds memory-only body edits with no worker
   * replica or held-body journal cut (dropped/pending non-named body updates
   * or uncaptured named-body renderer work) that a relaunch would destroy.
   */
  readonly hasUnsyncableBodyWork?: () => boolean;
  readonly readOwedBodyCuts?: (
    artifactId: string | undefined,
  ) => readonly RendererBodyCutRef[];
  /**
   * No document body is materialized until `restored` settles, so the first
   * install of each body already holds the edits restored before it.
   */
  readonly holdBodyInstallsUntil?: (restored: Promise<void>) => void;
  readonly onHeldBodyReopen?: (reopen: (artifactId: string) => void) => void;
  /**
   * Owes edits kept on the device by an earlier run of the app, as unsent
   * renderer edits of this binding, and keeps the body read-only until an
   * install places them or `placed` settles false. A document that is not shown
   * yet waits no longer than `limitMs` for the answer about them.
   */
  readonly restoreHeldBodyEdits?: (
    artifactId: string,
    edits: readonly RestoredRendererEdit[],
    limitMs: number,
  ) => HeldBodyRestore;
  /**
   * Goes on asking which of `edits` arrived after their body was opened without
   * the answer, while the person types in it. True once they can be restored
   * into it at once, and false when it was not the answer that was missing.
   * A session that has not asked about them yet asks once the body is shown.
   */
  readonly readLateBodyRecords?: (
    artifactId: string,
    edits: readonly RestoredRendererEdit[],
    session: "asked" | "not-asked",
  ) => Promise<boolean>;
  /** If this document is composing, run the install at its next input pause. */
  readonly waitForBodyInput?: (
    artifactId: string,
    idle: () => void,
  ) => (() => void) | null;
  // eslint-disable-next-line max-params -- Revalidation uses the exact captured refs without recapturing bytes.
  readonly readRendererBodyTail?: (
    artifactId: string,
    binding: WriteBinding,
    target: BodyTarget,
    prefixCuts: readonly RendererBodyCutRef[],
    priorCuts: readonly RendererBodyCutRef[],
  ) => readonly RendererBodyCutRef[] | null;
  readonly captureBodyCut?: (
    cut: RendererBodyCutRef,
  ) => CapturedRendererBodyCut | null;
  readonly hasAcknowledgedBodyCarry?: () => boolean;
  readonly readAcknowledgedBodyCarry?: (
    artifactId: string,
  ) => readonly AcknowledgedBodyCarry[];
  readonly readAcknowledgedCarryRevision?: (artifactId: string) => number;
  readonly bodyProgressDestination?: (
    artifactId: string,
    held: BodyProgressHeldContext,
  ) => BodyProgressDestination<
    RendererBodyCutRef,
    BodyTarget,
    OpenEpicStoreHandle
  > | null;
  readonly getBodyTarget?: (docKey: string) => BodyTarget | null;
  readonly getDisplayedBodyTarget?: (docKey: string) => BodyTarget | null;
  /**
   * The minor this session's server serves the document at: the one its
   * current seed came on, or before a seed the one its connection agrees on.
   */
  readonly documentStreamMinor?: (artifactId: string) => DocumentStreamMinor;
  readonly setArtifactPublishedSeqDemand?: (
    artifactId: string,
    need: ArtifactPublishedSeqDemand | null,
  ) => void;
  /**
   * The documents known to be on the revision chain, by what this session's
   * server stated or by what an earlier session handed on.
   */
  readonly bodiesOnChain?: () => ReadonlySet<string>;
  /** Takes over what an earlier session of this task knew to be on the chain. */
  readonly inheritBodiesOnChain?: (artifactIds: ReadonlySet<string>) => void;
  readonly registerBodyWriter?: (
    artifactId: string,
    setSuspended: (suspended: boolean) => void,
  ) => () => void;
  readonly registerBodyEditorInstall?: (
    artifactId: string,
    editor: BodyEditorHandoff,
  ) => () => void;
  readonly readBodyEditorHandoffs?: (
    artifactId: string,
  ) => readonly BodyEditorHandoff[];
  /** A tile shows the artifact's body, rendered as `kind`, until the stop. */
  readonly observeMountedBody?: (
    artifactId: string,
    kind: string,
  ) => () => void;
  readonly mountedBodyIds?: () => readonly string[];
  /** Told when a document opens or closes: `mountedBodyIds` has changed. */
  readonly onMountedBodiesChanged?: (listener: () => void) => () => void;
  /** Re-evaluate an established display when a pending move ends. */
  readonly refreshDisplayedWriterAuthority?: () => void;
  /**
   * Where this handle reads artifact records through its index lane, what its
   * body of the artifact is. In order of evidence: the live record its writer
   * was granted on; else the kind a tile shows the body as; else the pin's
   * answer. `null` where the handle reads its projection. A body held from
   * this handle carries it.
   */
  readonly confirmedArtifactRecord?: (
    artifactId: string,
  ) => ArtifactRecord | null;
  /**
   * The record of `artifactId` from this handle's index lane, for a check that
   * must not read the projection's silence as absence. `null` for a session
   * that does not read through the lane. Otherwise the row pin's answer,
   * `pending` while the lane is undecided, chosen but not open, or not
   * answered yet, whether or not the worker has installed its arm yet. A
   * `deleted` or `unknown` answer
   * reads `pending` unless it arrived under the index confirmation that holds
   * now.
   */
  readonly pinnedArtifactRecordIn: (
    state: OpenEpicState,
    artifactId: string,
  ) => ArtifactRecord | null;
  /**
   * Keeps the artifact's row pin answered on this handle's index lane, moved
   * to the next index session whenever it changes, until the release. Pins
   * nothing while the handle does not read through the lane.
   */
  readonly holdArtifactRecord: (artifactId: string) => () => void;
  /**
   * Asks the lane once to answer the artifact's pin again when a negative
   * answer reads `pending` in {@link pinnedArtifactRecordIn} only because it
   * arrived under no confirmation holding now, and the index is confirmed
   * now. Nothing otherwise.
   */
  readonly refreshArtifactRecord: (artifactId: string) => void;
  /**
   * Calls `listener` whenever the lane's answers or its decision may change
   * {@link pinnedArtifactRecordIn}; the arm it reads is the store's.
   */
  readonly subscribeArtifactRecords: (listener: () => void) => () => void;
  /** Apply genuine active-handle access loss to this held display. */
  readonly setExternalDisplayedWriterLoss?: (
    artifactId: string,
    lost: boolean,
  ) => void;
  /**
   * Stops new batches of every document that this session has seen on the
   * revision chain. Answers and other people's updates still come in, and
   * typing is queued as it is while a server cannot be reached. A document in
   * its room goes on sending.
   */
  readonly pauseBodySending?: () => BodySendingPause;
  readonly retainMountedBody?: (
    artifactId: string,
  ) => { readonly target: BodyTarget; readonly release: () => void } | null;
  /** Whether the body this window shows for the artifact owes work. */
  readonly mountedBodyOwesWork?: (artifactId: string) => boolean;
  /** Whether that body owes work the host has not acknowledged. */
  readonly mountedBodyOwesUnacknowledgedWork?: (artifactId: string) => boolean;
  /**
   * Where this window's edits of one document stand with this session's
   * server. See {@link BodyDelivery}.
   */
  readonly readBodyDelivery?: (artifactId: string) => BodyDelivery;
  /** Every document with an unanswered edit, its editor open or closed. */
  readonly undeliveredBodyIds?: () => readonly string[];
  /** Called when an answer of the two reads above can have changed. */
  readonly observeBodyDelivery?: (listener: () => void) => () => void;
  readonly hasPendingBodyApplication?: () => boolean;
  readonly pinBodyCarry?: (
    signal: AbortSignal,
    scope: OpenEpicBodyCarryScope | undefined,
  ) => OpenEpicBodyCarryPin;
  readonly store: UseBoundStore<StoreApi<OpenEpicState>>;
  readonly dispose: () => void;
  /**
   * Closes the transport, keeps the doc and its unsynced queue. See
   * {@link OpenEpicState.detachTransport} - a retained-dirty buffer must stop
   * dialing a host the window has left without losing the edits it holds.
   */
  readonly detachTransport: () => void;
  readonly requestFreshSnapshot: () => void;
  /** See {@link OpenEpicState.wakeTransport}. */
  readonly wakeTransport: () => void;
  /**
   * True when this renderer has a loaded, locally clean snapshot and can
   * still reach the host. Cloud acknowledgement is intentionally not part of
   * this eviction/readiness predicate; it is a stricter concern owned by the
   * sync pill's fresh cloud and host-dirty gates.
   */
  isClean: () => boolean;
  /**
   * Ids of the artifact rooms currently materialized as live `Y.Doc`s.
   *
   * A test seam, and a necessary one: whether a room is hot or cold is the
   * entire point of the cold cache, but it is deliberately invisible through
   * the normal read path - `getArtifactFragment` materializes on demand, so
   * reading a fragment to check is the one thing that destroys the property
   * being checked.
   */
  hotArtifactRoomIdsForTests: () => ReadonlyArray<string>;
}

/**
 * A published slice, as far as this layer checks.
 *
 * A predicate rather than an assertion, and a CHEAP one on purpose: the
 * contract says this "may legitimately be a cheap envelope check rather than a
 * full validator" because both ends ship in one bundle graph. What it must do
 * is distinguish a slice from a FOREIGN payload - a frame from a stale chunk,
 * or something that is not a publication at all - which is what a non-null
 * object check answers. Re-validating every key would be a second copy of the
 * projection's shape, and that copy is what rots.
 */
export function isProjectionPatch(
  value: unknown,
): value is Partial<EpicRuntimeProjection> {
  return typeof value === "object" && value !== null;
}

/** Remove viewer-bound external facts until a new account-scoped store opens. */
function withoutExternalFacts(chats: ChatsSlice): ChatsSlice {
  let changed = false;
  const byId = { ...chats.byId };
  for (const id of chats.allIds) {
    const chat = chats.byId[id];
    if (chat.external === undefined || chat.external === null) continue;
    byId[id] = { ...chat, external: undefined };
    changed = true;
  }
  return changed ? { ...chats, byId } : chats;
}

/**
 * The title the projection currently shows for a node on any of the three
 * record planes, `null` when none holds it. Read by the rename-in-flight
 * release to tell a rolled-back overlay from one still displayed.
 */
function projectedNodeTitle(
  state: OpenEpicState,
  nodeId: string,
): string | null {
  if (Object.hasOwn(state.artifacts.byId, nodeId)) {
    return state.artifacts.byId[nodeId].title;
  }
  if (Object.hasOwn(state.chats.byId, nodeId)) {
    return state.chats.byId[nodeId].title;
  }
  return null;
}

/** One `epic.listChatRecords` SNAPSHOT answer, as the store applies it. */
export interface ChatRecordSnapshotWrite {
  readonly revision: string | null;
  readonly supported: boolean | null;
  readonly answerSequence: number;
  readonly rows: readonly (CompatibleChatRecordSummary &
    ChatRecordEvictionRow &
    ChatRecordRefRow)[];
  readonly issuedAtSeq: number | null;
  readonly refsIssuedAtSeq: number | null;
  readonly publicIdStated: boolean;
  readonly askedForViewer: string;
  /** Rows held now that the answer leaves out and that stay. */
  readonly kept: readonly ChatRowIdentity[];
  /** Rows the list did not hold before this answer either, and that go. */
  readonly ended: readonly ChatRowIdentity[];
}

function publicationCoverage(
  current: OpenEpicState,
  snapshotChatIds: readonly string[],
): readonly string[] {
  const held = current.chatPublicationTargetCoverage;
  const provisional = current.recordStandIns.provisionalChatSourceHosts;
  if (
    snapshotChatIds.length === held.length &&
    current.chats.allIds.length === held.length &&
    Object.keys(provisional).length === 0 &&
    snapshotChatIds.every(
      (id, index) => id === held[index] && id === current.chats.allIds[index],
    )
  )
    return held;
  const ids = new Set<string>();
  for (const id of current.chats.allIds) {
    if (!Object.hasOwn(provisional, id)) ids.add(id);
  }
  for (const id of snapshotChatIds) ids.add(id);
  if (ids.size !== held.length) return [...ids];
  let index = 0;
  for (const id of ids) {
    if (held[index] !== id) return [...ids];
    index += 1;
  }
  return held;
}

function publicationRedirectPatch(
  current: OpenEpicState,
  answer: {
    readonly revision: string | null;
    readonly supported: boolean | null;
  },
  snapshotChatIds: readonly string[] | null,
): Partial<OpenEpicState> {
  const { revision, supported } = answer;
  const coverage =
    snapshotChatIds === null
      ? current.chatPublicationTargetCoverage
      : publicationCoverage(current, snapshotChatIds);
  return {
    ...(current.chatPublicationRedirectRevision === revision
      ? {}
      : { chatPublicationRedirectRevision: revision }),
    ...(current.chatPublicationRedirectRevisionSupported === supported
      ? {}
      : { chatPublicationRedirectRevisionSupported: supported }),
    ...(coverage === current.chatPublicationTargetCoverage
      ? {}
      : { chatPublicationTargetCoverage: coverage }),
  };
}

function chatRecordEvictionsPatch(
  current: OpenEpicState,
  rows: readonly ChatRecordEvictionRow[],
  watermarks: ChatRecordEvictionWatermarks,
  admission: "standalone" | "already-admitted",
): Partial<OpenEpicState> {
  const next = evictedChatIdsOfSnapshot(
    current.evictedChatIds,
    rows,
    watermarks,
    admission,
  );
  return next === current.evictedChatIds ? {} : { evictedChatIds: next };
}

function chatRecordRefsPatch(
  current: OpenEpicState,
  rows: readonly ChatRecordRefRow[],
  stated: {
    readonly issuedAtSeq: number | null;
    readonly publicIdStated: boolean;
    readonly askedForViewer: string;
  },
  prepared: {
    readonly held: ChatRecordRefs;
    readonly result: () => ChatRecordRefs;
  } | null,
): Partial<OpenEpicState> {
  const { issuedAtSeq, publicIdStated, askedForViewer } = stated;
  // The same spelling of the viewer the list request is keyed by.
  const viewer = useAuthStore.getState().contextMetadata?.userId ?? "";
  if (askedForViewer !== viewer) return {};
  // A synchronous subscriber can deliver a delta during publication.
  const next =
    prepared?.held === current.chatRecordRefs
      ? prepared.result()
      : chatRecordRefsFromSnapshot(
          current.chatRecordRefs,
          rows,
          issuedAtSeq,
          publicIdStated,
        );
  return next === current.chatRecordRefs ? {} : { chatRecordRefs: next };
}

/**
 * Constructs a fresh per-Epic session.
 *
 * Responsibilities, all of them adapter-shaped:
 *   - Apply the supplied runtime's projection patches to this store
 *   - Map the runtime's `bindingEpoch` onto the React remount token
 *   - Feed the runtime the signed-in identity, and rebuild the owner-selected
 *     record slices when it changes
 *   - Persist only `lastFocusedArtifactId` + `lastFocusedThreadId` to
 *     localStorage under a key scoped to `epicId`
 */
export function createOpenEpicStore(
  options: OpenEpicStoreOptions,
): OpenEpicStoreHandle {
  const { epicId, userId, hostId, readArtifactPage } = options;
  const artifactPages =
    readArtifactPage === undefined
      ? undefined
      : createArtifactPageSession(epicId, undefined);
  let pageAttachment: {
    readonly mode: NonNullable<EpicRuntimeProjection["artifactRecordMode"]>;
    readonly handle: ArtifactPageAttachment;
    held: boolean;
  } | null = null;
  let lastExternalViewer = useAuthStore.getState().profile?.userId ?? null;
  let externalViewerEpoch = 1;
  let externalFactsTrusted = false;
  /**
   * Renames stamped on the overlay whose outcome has not been applied, by
   * request id. Each holds the `rename-in-flight.ts` mark for its node until
   * the retire below releases it.
   */
  const renamesInFlight = new Map<
    string,
    {
      readonly nodeId: string;
      readonly title: string;
      readonly release: () => void;
    }
  >();
  const mintedIngestFenceIdentity = mintIngestFenceIdentity();

  let storeApi: StoreApi<OpenEpicState> | null = null;
  const externalWriterLoss = new Map<string, "writable" | "lost" | undefined>();

  /**
   * An artifact's record, the one place that knows where this handle holds
   * it. On the lanes arm, a handle whose server sends no artifact rows
   * (state@2) reads its index lane's row pin, `pending` until that answers.
   * Every other handle reads the projection, whose server sends the rows
   * (state@1). The projection branch goes once every server serves the index
   * lane.
   */
  function artifactRecordOf(
    state: OpenEpicState,
    artifactId: string,
  ): ArtifactRecord {
    return (
      pinnedArtifactRecordOf(state, artifactId) ??
      projectedArtifactRecord(state, artifactId)
    );
  }

  /** The record from the lane's row pin; `null` where the projection holds it. */
  function pinnedArtifactRecordOf(
    state: OpenEpicState,
    artifactId: string,
  ): ArtifactRecord | null {
    return state.installedArm === "lanes"
      ? (options.artifactRecords?.read(artifactId) ?? null)
      : null;
  }

  /**
   * The record each displayed writer was granted on, set only when a writer
   * is established, so never `pending` and never `deleted`. A writer is
   * judged against it: a record live of another kind revokes it, across any
   * gap with no answer, and the only way back from `lost` is a current live
   * answer of the granted kind.
   */
  const grantedRecords = new Map<string, ArtifactRecord>();

  /**
   * Whether a refused held body may be asked for again: not once its record
   * is deleted, and not while the record has not answered.
   */
  function mayRetryHeldBody(record: ArtifactRecord): boolean {
    return record.state !== "deleted" && record.state !== "pending";
  }

  /**
   * The record a held body's source holds for the artifact: the one it had
   * confirmed from its index lane when the body was held, whose kind is the
   * body's, or, for a source that reads its projection, the projection now.
   */
  function heldSourceRecordOf(held: HeldDisplayedWriter): ArtifactRecord {
    return (
      held.sourceRecord ??
      projectedArtifactRecord(held.source.store.getState(), held.artifactId)
    );
  }

  /**
   * Whether `record` is of the kind the held bytes are. A source read
   * through the index lane always says which kind that is, and only a live
   * record of it matches. A projection source is read as it is now, and one
   * holding no row matches any kind, as before.
   */
  function heldKindMatches(
    held: HeldDisplayedWriter,
    record: ArtifactRecord,
  ): boolean {
    if (held.sourceRecord === null)
      return !liveKindsDiffer(heldSourceRecordOf(held), record);
    return (
      held.sourceRecord.state === "live" &&
      record.state === "live" &&
      held.sourceRecord.kind === record.kind
    );
  }

  /**
   * Row pins kept answered while this handle reads artifact records through
   * its index lane, on the lanes arm: one for each artifact whose body is
   * viewed here or waits to be placed here. Released off that arm.
   */
  const wantedRecordHolds = new Map<string, number>();
  const recordHoldReleases = new Map<string, () => void>();

  function syncRecordHolds(): void {
    const port = options.artifactRecords;
    const onLanes = !disposed && storeApi?.getState().installedArm === "lanes";
    for (const [artifactId, release] of [...recordHoldReleases]) {
      if (onLanes && wantedRecordHolds.has(artifactId)) continue;
      recordHoldReleases.delete(artifactId);
      release();
    }
    if (port === undefined || !onLanes) return;
    for (const artifactId of wantedRecordHolds.keys()) {
      if (!recordHoldReleases.has(artifactId))
        recordHoldReleases.set(artifactId, port.hold(artifactId));
    }
  }

  function holdArtifactRecord(artifactId: string): () => void {
    wantedRecordHolds.set(
      artifactId,
      (wantedRecordHolds.get(artifactId) ?? 0) + 1,
    );
    syncRecordHolds();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (wantedRecordHolds.get(artifactId) ?? 1) - 1;
      if (count > 0) wantedRecordHolds.set(artifactId, count);
      else wantedRecordHolds.delete(artifactId);
      syncRecordHolds();
    };
  }
  const acknowledgedCommentDeletions = new Map<string, Map<string, boolean>>();
  const mainProjectionAccount = createMainProjectionAccount();
  /**
   * The worker's own dirty verdict, before main-only body refusals are folded
   * into it.
   *
   * A rejected/dropped `body/update` for the still-resident lineage leaves the
   * live main-thread doc as the only proven holder of that edit. The worker
   * cannot publish dirtiness for bytes it never accepted, so main latches the
   * doc key below and ORs that fact into every later projection until the doc
   * is retired after a full demote/replacement. Keeping the worker verdict
   * separately is what lets that retirement restore the honest projected
   * value instead of guessing that the rest of the replica is clean.
   */
  let workerReplicaIsDirty = false;
  let bodyWorkerLost = false;
  const refusedBodyUpdateDocKeys = new Set<string>();
  /**
   * Current main-doc lineage per key. Replacement and retirement reuse the
   * docKey, so an async refusal must prove it still belongs to the resident
   * lineage before it can latch that key dirty. Retirement deletes the token:
   * this bounds the map to live lineages and guarantees a same-key replacement
   * mints an identity no predecessor callback can match.
   */
  const bodyDocGenerationByDocKey = new Map<string, symbol>();

  function projectDirtyState(
    state: OpenEpicState,
  ): Pick<OpenEpicState, "isDirty" | "retainedUnsyncedEdits"> {
    const liveIsDirty =
      workerReplicaIsDirty ||
      namedBodies.hasOwedWork() ||
      refusedBodyUpdateDocKeys.size > 0 ||
      pendingBodyUpdateCallCountByGeneration.size > 0;
    const retained = state.retainedUnsyncedEdits;
    return {
      isDirty: liveIsDirty || retained !== null,
      retainedUnsyncedEdits:
        retained !== null && retained.liveIsDirty !== liveIsDirty
          ? { liveIsDirty }
          : retained,
    };
  }

  function publishDirtyState(): void {
    storeApi?.setState(projectDirtyState);
  }

  function bodyDocGenerationForDispatch(docKey: string): symbol {
    const currentGeneration = bodyDocGenerationByDocKey.get(docKey);
    if (currentGeneration !== undefined) return currentGeneration;
    const nextGeneration = Symbol();
    bodyDocGenerationByDocKey.set(docKey, nextGeneration);
    return nextGeneration;
  }

  function markBodyUpdateRefused(
    docKey: string,
    dispatchedGeneration: symbol,
  ): void {
    if (bodyDocGenerationByDocKey.get(docKey) !== dispatchedGeneration) return;
    if (refusedBodyUpdateDocKeys.has(docKey)) return;
    refusedBodyUpdateDocKeys.add(docKey);
    publishDirtyState();
  }

  /**
   * Count of `body/update` calls posted but not yet settled, per DISPATCH
   * GENERATION (`bodyDocGenerationForDispatch`'s own token) rather than per
   * `docKey` string.
   *
   * This is the window `refusedBodyUpdateDocKeys` does not cover: that set
   * starts only once the ANSWER is known (`dropped`, or a rejection), but the
   * edit is already live in main's doc - and the worker has not yet had a
   * chance to prove otherwise - from the instant the call is POSTED. A
   * synchronous cap-eviction check racing the round trip must see this window
   * too, or it reads a session mid-edit as `isDirty: false` and disposes it,
   * discarding an edit that was never durably held anywhere else (the
   * previous `isClean()` transport clause covered this by accident, by
   * refusing to evict ANY session with a non-`open` transport; the data-loss
   * gate that replaced it does not, so this has to cover it directly).
   *
   * Keyed by the GENERATION, not the `docKey` string, because a `docKey` is
   * reused across a replacement: a string-keyed count would let a stale
   * settle from a RETIRED lineage's call decrement - or, worse, silently
   * delete - a bucket that by then belongs to a fresh dispatch under the same
   * key. A generation token is unique for the lineage's whole life and never
   * reused, so a stale settle can only ever touch its OWN bucket, and needs no
   * generation check of its own to stay correct. `retireBodyDoc` deletes the
   * retired generation's bucket outright - not merely lets it drain to zero -
   * so an in-flight call for a lineage that no longer exists stops counting
   * toward "something is pending" the moment it stops being true, rather than
   * forcing the REPLACEMENT body's next clean projection to read dirty.
   */
  const pendingBodyUpdateCallCountByGeneration = new Map<symbol, number>();

  function notePendingBodyUpdate(generation: symbol): void {
    pendingBodyUpdateCallCountByGeneration.set(
      generation,
      (pendingBodyUpdateCallCountByGeneration.get(generation) ?? 0) + 1,
    );
  }

  function clearPendingBodyUpdate(generation: symbol): void {
    const count = pendingBodyUpdateCallCountByGeneration.get(generation);
    if (count === undefined) return;
    if (count > 1) {
      // Another call for this SAME generation is still outstanding - the
      // latch stays forced, and there is nothing new to publish.
      pendingBodyUpdateCallCountByGeneration.set(generation, count - 1);
      return;
    }
    pendingBodyUpdateCallCountByGeneration.delete(generation);
    // The write `notePendingBodyUpdate`'s caller made is the only thing that
    // forced `isDirty` true for this reason, and nothing else re-asserts it
    // once the last count clears - unlike `retireBodyDoc`, this settle is the
    // ORDINARY case (a success, not a lineage ending), so it has to publish
    // the recomputed verdict itself rather than leaving the store holding
    // whatever the LAST write happened to be.
    if (
      refusedBodyUpdateDocKeys.size > 0 ||
      pendingBodyUpdateCallCountByGeneration.size > 0
    ) {
      return;
    }
    publishDirtyState();
  }

  function retireBodyDoc(docKey: string): void {
    const retiredGeneration = bodyDocGenerationByDocKey.get(docKey);
    bodyDocGenerationByDocKey.delete(docKey);
    const hadRefusal = refusedBodyUpdateDocKeys.delete(docKey);
    // Deletes the bucket outright, not a decrement - see the field's own doc
    // on why a stale settle must find nothing left to touch.
    const hadPending =
      retiredGeneration !== undefined &&
      pendingBodyUpdateCallCountByGeneration.delete(retiredGeneration);
    if (!hadRefusal && !hadPending) return;
    if (
      refusedBodyUpdateDocKeys.size > 0 ||
      pendingBodyUpdateCallCountByGeneration.size > 0
    ) {
      return;
    }
    publishDirtyState();
  }
  /**
   * Chat-record inputs sent to this session's worker - see
   * {@link PendingChatCreationsRead.isCurrent}.
   */
  let chatCreationInputSeq = 0;
  // A doc row can advance the omission fence without changing any displayed
  // fact. Only dispatch reads this counter, so it need not wake subscribers.
  const { chatIngestSeq: initialIngestSeq, ...initialRecords } =
    EMPTY_RECORDS_PROJECTION;
  let chatIngestSeq = initialIngestSeq;

  /**
   * One bridge call, answering `null` when the session has been torn down.
   *
   * Every member below had a falsy no-op answer before the relocation - a
   * refusal, empty bytes, `false` - because an operation against a torn-down
   * replica has always been a no-op rather than an error. Across the bridge
   * that same teardown arrives as a REJECTION, so each caller maps it back to
   * the answer its own contract already promised.
   *
   * Narrowed on the error TYPE, never a blanket catch: a decode failure or a
   * worker that threw is a real fault, and swallowing it as "the session
   * closed" would turn a bug into a silent no-op.
   */
  const callOrNullOnTeardown = async <T>(
    call: () => Promise<T>,
  ): Promise<T | null> => {
    try {
      return await call();
    } catch (cause: unknown) {
      if (cause instanceof BridgeDisposedError) return null;
      throw cause;
    }
  };
  /**
   * The last binding epoch main acted on, so an advance is detectable.
   *
   * Separate from the store's `bindingVersion` (which is the same number, for
   * React remounts) because this fires BEFORE `setState` and must not depend
   * on the store existing yet.
   */

  /**
   * Disposal is a MAIN-side fact now.
   *
   * `isDisposed()` used to ask the runtime. Asking a worker whether it is
   * disposed is asking a thread that may not be there to answer, and the
   * question is really about this session's own lifetime - which this side
   * owns.
   */
  let disposed = false;
  let unsubscribeAuthUserId: (() => void) | null = null;
  let unsubscribeArtifactRecords: (() => void) | null = null;
  let unsubscribeArtifactPages: (() => void) | undefined;
  /** This handle's lane writes, on its record port; `null` without one. */
  let laneWrites: LaneWriteOverlay | null = null;
  let unsubscribeInstalledArm: (() => void) | null = null;

  /**
   * Waiters this session promised to settle and can no longer answer.
   *
   * Both teardowns end the route to an authority permanently, so anything still
   * waiting on one has to be told rather than left pending. Kept MAIN-side for
   * the same reason `disposed` is: the thread that owned the queue may already
   * be gone, and asking it to publish a final word is asking a thread that is
   * not there.
   */
  const sessionEndedSettlers = new Set<(reason: string) => void>();
  /**
   * Latched, so a waiter created AFTER the teardown rejects immediately instead
   * of registering into a set nothing will drain again.
   */
  let sessionEndedReason: string | null = null;
  const commandWaiters = new Map<
    string,
    {
      send?: Promise<WriteCommandOutcome>;
      replacement?: Promise<CommandRecord<EpicWriteCommandIntent>>;
    }
  >();

  let projectedWriteFields = EMPTY_OCCUPIED_WRITE_FIELDS;
  const writeReservations = new Map<
    string,
    { commandId: string | null; readonly observedCommandIds: Set<string> }
  >();

  const pendingReplacementAdoptions = new Map<
    string,
    PendingPoolReplacementAdoption
  >();

  function occupiedWriteFields(): OccupiedWriteFields {
    if (writeReservations.size === 0 && pendingReplacementAdoptions.size === 0)
      return projectedWriteFields;
    const occupied = { ...projectedWriteFields };
    for (const key of writeReservations.keys()) occupied[key] = true;
    for (const { fieldKey } of pendingReplacementAdoptions.values()) {
      if (fieldKey !== null) occupied[fieldKey] = true;
    }
    return occupied;
  }

  function acknowledgeProjectedCommands(
    commands: readonly CommandRecord<EpicWriteCommandIntent>[],
  ): void {
    if (
      !commandWaiters.size &&
      !writeReservations.size &&
      !pendingReplacementAdoptions.size
    )
      return;
    for (const command of commands) {
      if (command.state !== "pending") {
        commandWaiters.delete(command.commandId);
        pendingReplacementAdoptions.delete(command.commandId);
      }
      const key = writeFieldKeyForIntent(command.intent);
      if (key === null) continue;
      const reservation = writeReservations.get(key);
      if (reservation === undefined) continue;
      // A command can be stamped and swept before its bridge answer arrives.
      // Insertion publishes its command only after publishing the stamp.
      reservation.observedCommandIds.add(command.commandId);
      if (reservation.commandId === command.commandId)
        writeReservations.delete(key);
    }
  }

  let listFailedWhileQuestioned = false;
  const chatsAhead = createChatsAhead(
    () =>
      storeApi?.getState() ?? {
        chatsAhead: null,
        aheadTakenBack: null,
        aloneInTask: false,
      },
    (next) => storeApi?.setState(next),
    () => {
      if (!listFailedWhileQuestioned) return;
      listFailedWhileQuestioned = false;
      storeApi?.getState().setChatRecordListFailed(true);
    },
  );

  function endSession(reason: string): void {
    if (sessionEndedReason !== null) return;
    sessionEndedReason = reason;
    releasePagedWrites();
    chatsAhead.close();
    heldBodyCarryAttempts.clear();
    writeReservations.clear();
    pendingReplacementAdoptions.clear();
    if (disposed) projectedWriteFields = EMPTY_OCCUPIED_WRITE_FIELDS;
    // Copied before draining: each settler removes itself from the live set.
    const settlers = [...sessionEndedSettlers];
    sessionEndedSettlers.clear();
    for (const settle of settlers) settle(reason);
    if (storeApi !== null) {
      const current = storeApi.getState();
      storeApi.setState({
        poolCommentWrites:
          current.poolCommentWrites.size > 0
            ? new Set()
            : current.poolCommentWrites,
        occupiedWriteFields: projectedWriteFields,
        writeSessionEnded: true,
      });
    }
  }

  /**
   * Publishes that arrived before the store existed.
   *
   * Unreachable today - the runtime projects nothing until `start()`, which
   * runs last - but HELD rather than dropped, because dropping one would
   * desynchronise the sinks from the store silently: a sink's own `read()`
   * would carry a value no subscriber ever saw, and every later change gate
   * would compare against it.
   */

  /**
   * Doc keys the projection currently calls `ready`, each with the ready
   * artifacts filed under it.
   *
   * ONE reader of the availability map for both body-plane reconcilers, so
   * "which rooms are ready" cannot be answered two ways in the same frame.
   * The artifact lists are for the retry: on `@1` a doc key is a ROOM hosting
   * several artifacts, and re-materializing it has to go through one that
   * still names it (see `retryAwaitingBodies`). On the lane arm each list is
   * the one artifact the key already is.
   */
  function readyBodyArtifactsByDocKey(): ReadonlyMap<
    string,
    readonly string[]
  > {
    const state = storeApi?.getState();
    const ready = new Map<string, string[]>();
    if (state === undefined) return ready;
    for (const [artifactId, availability] of Object.entries(
      state.artifactRooms.stateByArtifactId,
    )) {
      if (availability !== "ready") continue;
      const docKey = state.getArtifactBodyDocKey(artifactId);
      if (docKey === null) continue;
      const naming = ready.get(docKey);
      if (naming === undefined) {
        ready.set(docKey, [artifactId]);
      } else {
        naming.push(artifactId);
      }
    }
    return ready;
  }

  /**
   * Release main's copy of any body whose room is no longer `ready`
   * and rebind a resident lane body when its document GUID changes.
   *
   * Main holds the live docs; the worker holds the replicas they are copies
   * of. When the worker destroys a replica - a reset after a fresh root
   * snapshot, a room leaving `ready`, a viewer downgrade discarding unsent
   * edits - main's copy becomes a document nothing will ever settle, and a
   * re-acquire REVIVES it rather than materializing the new replica. That is
   * how a discarded offline edit came back after a reconnect.
   *
   * Keyed on AVAILABILITY rather than on `bindingEpoch`, which was the obvious
   * signal and the wrong one: the epoch advances on every room SEED
   * (`epic-bodies-replica.ts:281`), so acting on it dropped every live body
   * each time any room was seeded. A ready room's own GUID identifies a
   * replacement without disturbing the siblings that still match.
   *
   * Entries are forgotten WITHOUT a demote: there is nothing on the far side to
   * settle into, and a demote would sit pending on a `not-held`. What `forget`
   * does with the worker's demand is its own business - a still-held body goes
   * back to awaiting, so the sibling below re-materializes it into the mounted
   * editor when its room is ready again.
   */
  function reconcileResidentBodies(): void {
    const resident = bodyDocs.residentDocKeys();
    if (resident.length === 0) return;
    const ready = readyBodyArtifactsByDocKey();
    for (const docKey of resident) {
      if (ready.has(docKey)) continue;
      bodyLeases.forget(docKey);
      bodyDocs.drop(docKey);
    }
  }

  /**
   * The completion half of an `"awaiting-seed"` grant.
   *
   * Sibling of {@link reconcileResidentBodies}, at the same site and off the
   * same slice: that one retires a resident body whose room stopped being
   * ready, this one materializes an awaiting body whose room STARTED being
   * ready. Together they are the body plane reconciled against the projection,
   * which is the only signal main has and the only one it needs - a body lane's
   * `doc` frame is what turns its availability `ready`, so "ready" and "the
   * bytes exist now" are the same event seen from the two sides.
   */
  function retryBodiesWhoseRoomBecameReady(): void {
    const ready = readyBodyArtifactsByDocKey();
    bodyLeases.retryAwaitingBodies((docKey, preferredArtifactId) => {
      const naming = ready.get(docKey);
      if (naming === undefined || naming.length === 0) return null;
      // The body's own artifact while it still names this room, so the retry
      // asks exactly what it asked before; otherwise any artifact that does.
      return naming.includes(preferredArtifactId)
        ? preferredArtifactId
        : naming[0];
    });
  }

  /**
   * Settles once `getArtifactFragment` will answer for this artifact.
   *
   * The predicate is the FRAGMENT rather than `bodyResidencyVersion`, because
   * the fragment is what the caller is about to read: a residency bump for
   * some other doc is not this artifact's answer, and a body whose doc key
   * only resolves once the projection carries its room (`@1`) becomes
   * readable on a projection change rather than on a residency one. Any store
   * notification re-checks it, so both arrivals are covered by one
   * subscription.
   *
   * A terminal answer ends this read. The caller still owns its lease and
   * can keep demand alive for a later reattach.
   */
  function waitForBodyResidency(
    artifactId: string,
    onAbandonReady: (abandon: () => void) => void,
  ): Promise<void> {
    const api = storeApi;
    if (api === null) {
      return Promise.reject(new ArtifactBodyUnavailableError(artifactId));
    }
    const hasBody = (state: OpenEpicState) =>
      state.getArtifactFragment(artifactId) !== null &&
      (state.installedArm !== "lanes" ||
        namedBodies.hasUsableDisplay(artifactId));
    const unavailable = (state: OpenEpicState) =>
      servesRetiredRoom(artifactId) ||
      state.artifactRooms.terminalRefusalByArtifactId?.[artifactId] === true;
    if (hasBody(api.getState())) {
      return Promise.resolve();
    }
    if (unavailable(api.getState())) {
      return Promise.reject(new ArtifactBodyUnavailableError(artifactId));
    }
    return new Promise<void>((resolve, reject) => {
      let unsubscribe: (() => void) | null = null;
      /**
       * The two ways this wait ends without a body, both PUSHED rather than
       * noticed: the holder let go, or the session tore down.
       *
       * This used to be an `isReleased()` test inside the subscription below,
       * which could only fire if some later store notification happened to
       * arrive - and releasing drops the demand, which is exactly when no seed,
       * and therefore no notification, ever comes. The doc on
       * `ArtifactBodyResidentLease.resident` promised this rejection and it
       * could not happen.
       */
      const abandon = (): void => {
        unsubscribe?.();
        sessionEndedSettlers.delete(abandon);
        reject(new ArtifactBodyUnavailableError(artifactId));
      };
      onAbandonReady(abandon);
      // Teardown owes an answer here for the same reason it owes one to a
      // write-command waiter: `dispose()` drops every body doc, so residency
      // can never arrive afterwards.
      sessionEndedSettlers.add(abandon);
      unsubscribe = api.subscribe((state) => {
        if (unavailable(state)) {
          abandon();
          return;
        }
        if (!hasBody(state)) return;
        unsubscribe?.();
        sessionEndedSettlers.delete(abandon);
        resolve();
      });
    });
  }

  /**
   * The one implementation behind both body-lease members: the sync-in one
   * the layout effect needs, and the awaitable one a reader needs. Two
   * acquires would be two demands on the same room, and the second would
   * outlive the first's release.
   */
  function acquireResidentBodyLease(
    artifactId: string,
    retention: ArtifactBodyRetention,
  ): ArtifactBodyResidentLease {
    let released = false;
    let grantedRelease: (() => void) | null = null;
    let abandonResidency: (() => void) | null = null;
    const grant =
      storeApi?.getState().installedArm === "lanes"
        ? namedBodies.acquire(artifactId, retention, (release) => {
            grantedRelease = release;
          })
        : bodyLeases.acquire(artifactId, retention);
    const resident = grant
      .catch((cause: unknown) => {
        // A bridge that went away underneath the call is THIS ARTIFACT'S BODY
        // being unavailable, said in the only vocabulary the callers have copy
        // for. Unconverted, it reached the export toast verbatim and a user
        // closing an Epic mid-export read "The runtime worker bridge was
        // disposed with calls in flight."
        if (cause instanceof BridgeDisposedError) {
          throw new ArtifactBodyUnavailableError(artifactId);
        }
        throw cause;
      })
      .then((grant) => {
        // Discriminated on the ONE outcome that owes nothing. `"awaiting-seed"`
        // is a grant a holder must release exactly like a granted one - the
        // retained worker-side demand is the body lane's subscription - so a
        // `!== "granted"` test here would drop the release for every cold open
        // on the lane arm and leave the tab subscribed for the session.
        if (grant.kind === "unavailable") {
          throw new ArtifactBodyUnavailableError(artifactId);
        }
        if (released || sessionEndedReason !== null) {
          grant.release();
          throw new ArtifactBodyUnavailableError(artifactId);
        }
        // Wrapped, not referenced: `grant.release` is a method, and handing the
        // bare reference on loses its receiver.
        grantedRelease = () => {
          grant.release();
        };
        // A `"granted"` grant arrived WITH bytes, so the doc is installed by
        // the time this resolves. Only the awaiting arm has anything left to
        // wait for, and what completes it is `retryAwaitingBodies` above.
        if (grant.kind === "granted") return undefined;
        return waitForBodyResidency(artifactId, (abandon) => {
          abandonResidency = abandon;
        });
      });
    return {
      release: () => {
        if (released) return;
        released = true;
        grantedRelease?.();
        // SETTLED here, not noticed later. Releasing drops the demand, so the
        // seed that would have woken the residency wait is exactly what is no
        // longer coming - which made the documented "rejects when the holder
        // releases before residency lands" unreachable for the one ordering it
        // was written for: release AFTER an `awaiting-seed` grant. (Release
        // BEFORE the grant resolves was already handled above.)
        abandonResidency?.();
      },
      resident,
    };
  }

  const isDisposed = (): boolean => disposed;

  type StoreProjection = Omit<
    EpicRuntimeProjection,
    | "bindingEpoch"
    | "externalFactsEpoch"
    | "snapshotAppliedAt"
    | "artifactIndexNotice"
    | "chatIngestSeq"
  >;

  function applyAcknowledgedCommentDeletions(
    patch: Partial<StoreProjection>,
    bindingChanged: boolean,
  ): Partial<StoreProjection> {
    if (bindingChanged) acknowledgedCommentDeletions.clear();
    if (acknowledgedCommentDeletions.size === 0) return patch;
    const byArtifactId =
      patch.commentThreads === undefined
        ? null
        : { ...patch.commentThreads.byArtifactId };
    const deletedArtifacts = patch.deletedArtifacts?.byId;
    for (const [artifactId, deletedIds] of acknowledgedCommentDeletions) {
      if (
        deletedArtifacts !== undefined &&
        Object.hasOwn(deletedArtifacts, artifactId)
      ) {
        acknowledgedCommentDeletions.delete(artifactId);
        continue;
      }
      if (byArtifactId === null || !Object.hasOwn(byArtifactId, artifactId))
        continue;
      // Absence can retire an acknowledgement once this room served that ID.
      const retained = new Map<string, boolean>();
      for (const [threadId, seenInRecords] of deletedIds) {
        if (!seenInRecords) retained.set(threadId, false);
      }
      byArtifactId[artifactId] = byArtifactId[artifactId].filter((thread) => {
        if (!deletedIds.has(thread.threadId)) return true;
        retained.set(thread.threadId, true);
        return false;
      });
      if (retained.size === 0) acknowledgedCommentDeletions.delete(artifactId);
      else acknowledgedCommentDeletions.set(artifactId, retained);
    }
    return byArtifactId === null
      ? patch
      : { ...patch, commentThreads: { byArtifactId } };
  }

  /**
   * The one write into zustand, and now the PROJECTION HANDLER's apply.
   *
   * `bindingEpoch` is translated here rather than published under its final
   * name, because the translation IS the seam: the runtime reports that a live
   * binding was invalidated, and only this side knows the consequence is a
   * React remount.
   *
   * No batching here, and deliberately: the WORKER batches, publishing one
   * coalesced slice per commit. Re-batching here would be a second window over
   * an already-windowed stream.
   */
  function reconcileBodyAuthority(
    patch: Partial<EpicRuntimeProjection>,
    current: OpenEpicState,
  ): void {
    if (patch.accessLost !== true || current.accessLost) return;
    heldBodyCarryAttempts.clear();
    namedBodies.discard("revoke", sendBodyBindingFence);
  }

  function reconcileProjectedBodyRooms(
    projected: Partial<EpicRuntimeProjection>,
    previousAccessLost: boolean,
  ): void {
    if (previousAccessLost && projected.accessLost === false)
      namedBodies.regrant();
    if (storeApi?.getState().installedArm === "lanes") {
      if (
        projected.artifactRooms !== undefined ||
        projected.installedArm !== undefined
      ) {
        namedBodies.updateProofs();
      }
    } else {
      reconcileResidentBodies();
      retryBodiesWhoseRoomBecameReady();
    }
  }

  // On lanes a missing lead suspends task actions. Revocation is
  // explicit (accessLost), so pending must not retire a displayed writer.
  function lostDisplayedRole(
    current: OpenEpicState,
    next: OpenEpicState,
  ): boolean {
    if (next.permissionRole !== null)
      return !isWritablePermissionRole(next.permissionRole);
    return current.installedArm !== "lanes" && current.permissionRole !== null;
  }

  /** Project the displayed editor's authority with the room frame itself. */
  // eslint-disable-next-line complexity -- Each authority loss overrides the move grant.
  function displayedWriterProjection(
    current: OpenEpicState,
    patch: Partial<EpicRuntimeProjection>,
    ids: Iterable<string>,
  ): Readonly<Partial<Record<string, "writable" | "lost">>> {
    const next = { ...current, ...patch };
    const previous = current.displayedWriterByArtifactId;
    let result: Partial<Record<string, "writable" | "lost">> | null = null;
    for (const id of ids) {
      const before = previous[id];
      // A record not answered yet revokes nothing and grants nothing.
      const record = artifactRecordOf(next, id);
      const granted = grantedRecords.get(id) ?? artifactRecordOf(current, id);
      const revoked =
        externalWriterLoss.has(id) ||
        next.accessLost ||
        next.epicDeleted !== null ||
        lostDisplayedRole(current, next) ||
        record.state === "deleted" ||
        liveKindsDiffer(granted, record);
      const room = next.artifactRooms;
      let value = before;
      if (revoked) value = "lost";
      else if (room.readOnlyByArtifactId?.[id] === true) {
        if (!(
          before === "writable" && options.isDisplayedMovePending?.(id) === true
        ))
          value = "lost";
      } else if (
        next.permissionRole !== null &&
        room.stateByArtifactId[id] === "ready" &&
        // Only a current live answer the grant allows leaves `lost`. A record
        // not answered yet keeps the writer as it was, and one with no row
        // establishes a writer only where there was none.
        (record.state === "live" ||
          (record.state === "unknown" && before !== "lost"))
      ) {
        value = "writable";
        // A live grant is never replaced; one taken before the record held a
        // row gives way to the first live answer.
        const grant = grantedRecords.get(id);
        if (
          grant === undefined ||
          (grant.state !== "live" && record.state === "live")
        )
          grantedRecords.set(id, record);
      }
      if (value !== undefined && value !== before) {
        result ??= { ...previous };
        result[id] = value;
      }
    }
    return result ?? previous;
  }

  /** Publish an active session's genuine revocation to the one held editor. */
  // eslint-disable-next-line complexity -- Each authority fact independently fences the held display.
  function propagateHeldWriterAuthority(
    current: OpenEpicState,
    patch: Partial<EpicRuntimeProjection>,
  ): void {
    if (
      patch.accessLost === undefined &&
      patch.epicDeleted === undefined &&
      patch.permissionRole === undefined &&
      patch.artifacts === undefined &&
      patch.deletedArtifacts === undefined
    )
      return;
    const next = { ...current, ...patch };
    for (const held of options.readHeldDisplayedWriters?.() ?? []) {
      const { artifactId, source } = held;
      if (source.store.getState === storeApi?.getState) continue;
      // A record not answered yet neither revokes nor restores.
      const record = artifactRecordOf(next, artifactId);
      const removed = record.state === "deleted";
      const differentKind = liveKindsDiffer(heldSourceRecordOf(held), record);
      const roleLost = lostDisplayedRole(current, next);
      if (
        next.accessLost ||
        next.epicDeleted !== null ||
        removed ||
        differentKind ||
        roleLost
      ) {
        source.setExternalDisplayedWriterLoss?.(artifactId, true);
      } else if (next.permissionRole !== null && record.state === "live") {
        source.setExternalDisplayedWriterLoss?.(artifactId, false);
      }
    }
  }

  /** Judges the held and displayed writers again against the state now. */
  function refreshWriterAuthority(): void {
    const state = storeApi?.getState();
    if (state === undefined) return;
    propagateHeldWriterAuthority(state, {
      accessLost: state.accessLost,
      permissionRole: state.permissionRole,
      epicDeleted: state.epicDeleted,
      artifacts: state.artifacts,
      deletedArtifacts: state.deletedArtifacts,
    });
    const displayedWriterByArtifactId = projectMountedWriters(state, {});
    if (displayedWriterByArtifactId !== state.displayedWriterByArtifactId)
      storeApi?.setState({ displayedWriterByArtifactId });
  }

  function projectMountedWriters(
    current: OpenEpicState,
    projected: Partial<EpicRuntimeProjection>,
  ): OpenEpicState["displayedWriterByArtifactId"] {
    const retainedWriterIds = Object.keys(current.displayedWriterByArtifactId);
    if (viewedBodies.size === 0 && retainedWriterIds.length === 0)
      return current.displayedWriterByArtifactId;
    return displayedWriterProjection(
      current,
      projected,
      new Set([...viewedBodies.keys(), ...retainedWriterIds]),
    );
  }

  // Writer authority and pending body leases can change between worker
  // projections even when the only incoming field is the chat ingest fence.
  function reconcileBodiesOnIngest(api: StoreApi<OpenEpicState>): void {
    const current = api.getState();
    const displayedWriterByArtifactId = projectMountedWriters(current, {});
    if (displayedWriterByArtifactId !== current.displayedWriterByArtifactId)
      api.setState({ displayedWriterByArtifactId });
    if (!isDisposed()) reconcileProjectedBodyRooms({}, current.accessLost);
  }

  function maskUntrustedExternalFacts(
    projection: Omit<Partial<EpicRuntimeProjection>, "externalFactsEpoch">,
    epoch: number | null | undefined,
  ): Omit<Partial<EpicRuntimeProjection>, "externalFactsEpoch"> {
    if (lastExternalViewer !== null && epoch === externalViewerEpoch)
      externalFactsTrusted = true;
    if (externalFactsTrusted) return projection;
    return {
      ...projection,
      ...(projection.chats === undefined
        ? {}
        : { chats: withoutExternalFacts(projection.chats) }),
      ...(projection.chatRecords === undefined
        ? {}
        : { chatRecords: withoutExternalFacts(projection.chatRecords) }),
    };
  }

  /**
   * A new task's first chat this window made stops standing in for its row
   * the moment the row arrives, whether or not anything reads it.
   */
  function retireNewTaskBotsListedIn(
    projected: Partial<Pick<OpenEpicState, "chats">>,
  ): void {
    if (projected.chats !== undefined) {
      retireListedNewTaskBots(epicId, projected.chats.byId);
    }
  }

  function reconcileProjectedWrites(
    acknowledged: Partial<StoreProjection>,
  ): Partial<StoreProjection> {
    if (acknowledged.occupiedWriteFields !== undefined) {
      projectedWriteFields = acknowledged.occupiedWriteFields;
    }
    if (acknowledged.writeCommands !== undefined) {
      acknowledgeProjectedCommands(acknowledged.writeCommands);
    }
    return acknowledged.occupiedWriteFields !== undefined ||
      acknowledged.writeCommands !== undefined
      ? { ...acknowledged, occupiedWriteFields: occupiedWriteFields() }
      : acknowledged;
  }

  function artifactDisplayModeAfter(
    current: OpenEpicState,
    patch: Partial<StoreProjection>,
  ): OpenEpicState["artifactRecordDisplayMode"] {
    if (patch.accessLost ?? current.accessLost) return null;
    const deleted =
      patch.epicDeleted === undefined ? current.epicDeleted : patch.epicDeleted;
    return deleted === null
      ? (patch.artifactRecordMode ?? current.artifactRecordDisplayMode)
      : null;
  }

  function closeArtifactPages(): void {
    const previous = pageAttachment;
    pageAttachment = null;
    previous?.handle.close();
  }

  function holdDisplayedArtifactPages(state: OpenEpicState): boolean {
    const shown = state.artifactRecordDisplayMode;
    const attachment = pageAttachment;
    if (
      attachment === null ||
      shown?.pair !== "state2Read1" ||
      shown.authorityEpoch !== attachment.mode.authorityEpoch ||
      shown.replicaGeneration !== attachment.mode.replicaGeneration
    )
      return false;
    attachment.held = true;
    attachment.handle.hold();
    return true;
  }

  function releasePagedWrites(): void {
    laneWrites?.usePagedAuthority(null);
    closeArtifactPages();
  }

  function adoptPagedWriteAuthority(authorityEpoch: string): void {
    if (hostId === POOL_HOST_ID) laneWrites?.usePagedAuthority(authorityEpoch);
  }

  function followArtifactPages(
    state: OpenEpicState,
    notice: EpicRuntimeProjection["artifactIndexNotice"],
  ): void {
    if (
      artifactPages === undefined ||
      readArtifactPage === undefined ||
      sessionEndedReason !== null
    )
      return;
    const mode = state.artifactRecordMode;
    if (state.accessLost || state.epicDeleted !== null) {
      releasePagedWrites();
      return;
    }
    if (mode?.pair !== "state2Read1") {
      if (mode !== null || !holdDisplayedArtifactPages(state))
        releasePagedWrites();
      return;
    }
    if (pageAttachment?.mode !== mode || pageAttachment.held) {
      closeArtifactPages();
      adoptPagedWriteAuthority(mode.authorityEpoch);
      const current = () => {
        const standing = storeApi?.getState();
        return (
          standing?.artifactRecordMode === mode &&
          !standing.accessLost &&
          standing.epicDeleted === null &&
          !isDisposed() &&
          sessionEndedReason === null
        );
      };
      pageAttachment = {
        mode,
        held: false,
        handle: artifactPages.attach({
          hostId,
          authorityEpoch: mode.authorityEpoch,
          current,
          read: (request, signal) => readArtifactPage(request, signal, current),
        }),
      };
    }
    if (notice?.cycle === mode.cycle)
      pageAttachment.handle.notice(notice.frame);
  }

  function applyProjection(
    patch: Partial<Omit<EpicRuntimeProjection, "snapshotAppliedAt">>,
    revision: number,
  ): void {
    const api = storeApi;
    if (api === null) {
      // UNREACHABLE, and thrown rather than assumed away.
      //
      // This had been a BUFFER, which was correct under the old topology: the
      // runtime was constructed inside this store, so its construction-time
      // publishes really could land before `create()` had assigned `storeApi`.
      // After the relocation there is no such caller. `applyProjection` has
      // exactly two: this file's own projection handler, which the CALLER
      // wires only after `createOpenEpicStore` returns, and nothing else -
      // and `storeApi` is assigned inside the zustand initializer, which
      // `create()` runs synchronously long before that return.
      //
      // A buffer for a window with no writer is worse than nothing: it reads
      // as evidence the state occurs, and its contents would sit in a drawer
      // nobody flushes. If a future wiring re-creates a pre-attach caller,
      // this fails AT that call site rather than silently swallowing the
      // first projection of the session.
      throw new Error(
        "[open-epic] projection applied before the store attached",
      );
    }
    const { externalFactsEpoch, artifactIndexNotice, ...projectionPatch } =
      patch;
    const safePatch = maskUntrustedExternalFacts(
      projectionPatch,
      externalFactsEpoch,
    );
    if (Object.keys(safePatch).length === 0) {
      followArtifactPages(api.getState(), artifactIndexNotice);
      return;
    }
    const {
      bindingEpoch,
      chatIngestSeq: ingestSeq,
      ...workerProjected
    } = safePatch;
    if (ingestSeq !== undefined) {
      chatIngestSeq = ingestSeq;
      if (
        bindingEpoch === undefined &&
        Object.keys(workerProjected).length === 0
      ) {
        reconcileBodiesOnIngest(api);
        return;
      }
    }
    const current = api.getState();
    propagateHeldWriterAuthority(current, patch);
    reconcileBodyAuthority(patch, current);
    const acknowledged = applyAcknowledgedCommentDeletions(
      workerProjected,
      bindingEpoch !== undefined && bindingEpoch !== current.bindingVersion,
    );
    const projected = reconcileProjectedWrites(acknowledged);
    if (projected.isDirty !== undefined) {
      workerReplicaIsDirty = projected.isDirty;
      namedBodies.noteDirtyRevision(revision, projected.isDirty);
    }
    // ── Re-stabilise nested identity, at the grain the projector owns it ──
    //
    // The worker's projector re-allocates ONLY what changed - a rename mints a
    // fresh slot and every sibling keeps its reference - and selectors skip
    // work on exactly that discipline. `structuredClone` erases it one level
    // below the wire's key-grain diff: a slice whose reference moved arrives
    // with EVERY nested slot re-minted, changed or not. `keepHeldSlice`
    // restores it: a deep-equal subtree
    // keeps the object already in state, a changed one stays fresh - so
    // `===` again means "unchanged", clone or no clone.
    //
    // Per delivered key only - the wire diff already omits keys whose
    // reference never moved, so this walks what actually crossed.
    // Read BEFORE the per-key pass, because that pass is what destroys them.
    const aliasGroups = aliasGroupsOf(projected);
    for (const key of Object.keys(projected) as ReadonlyArray<
      keyof typeof projected
    >) {
      stabilizeProjectionKey(current, projected, key);
    }
    restoreAliasGroups(projected, aliasGroups);
    const displayedWriterByArtifactId = projectMountedWriters(
      current,
      projected,
    );
    retireNewTaskBotsListedIn(projected);
    // Store subscribers run synchronously inside setState. Exclude their work.
    if (projected.snapshotLoaded)
      markTaskGate(epicId, store, "snapshotLoadedMs", performance.now());
    api.setState({
      ...projected,
      artifactRecordDisplayMode: artifactDisplayModeAfter(current, projected),
      displayedWriterByArtifactId,
      ...(projected.isDirty === undefined ? {} : projectDirtyState(current)),
      ...(bindingEpoch === undefined ? {} : { bindingVersion: bindingEpoch }),
    });
    // The outcome belongs to this projection even if a subscriber disposed
    // the handle while it was being published.
    if (projected.writeCommands !== undefined) {
      const previouslyExpired = new Set(
        current.writeCommands
          .filter((command) => isUnconfirmedWriteExpiry(command.resolution))
          .map((command) => command.commandId),
      );
      if (
        projected.writeCommands.some(
          (command) =>
            isUnconfirmedWriteExpiry(command.resolution) &&
            !previouslyExpired.has(command.commandId),
        )
      ) {
        toastIndeterminateHostWrite();
      }
    }
    // Zustand notifies synchronously and a subscriber may dispose this store
    // before setState returns. Its port has then released every holder.
    if (isDisposed()) return;
    followArtifactPages(api.getState(), artifactIndexNotice);
    const projectionSize = mainProjectionAccount.recordPatch(projected);
    if (projectionSize !== null) {
      options.accounting.settleMainProjectionBytes(
        projectionSize.rawBytes,
        projectionSize.estimatedHeapBytes,
      );
    }
    reconcileProjectedBodyRooms(projected, current.accessLost);
    followLaneWrites(projected);
  }

  /** Brings this device's lane writes up to a projection that has landed. */
  function followLaneWrites(projected: Partial<StoreProjection>): void {
    if (laneWrites === null) return;
    if (projected.writeCommands !== undefined) {
      laneWrites.followCommands(projected.writeCommands);
    }
    if (projected.artifactRecordMode !== undefined) {
      laneWrites.recordModeChanged();
    }
  }

  /**
   * The authority a lane write carried here from a replaced pool session is
   * bound to: the one this session's records mode and index lane both answer
   * for now. `null` where they agree on none, which abandons such a write.
   */
  function carriedLaneAuthority(): string | null {
    const mode = storeApi?.getState().artifactRecordMode ?? null;
    return laneWrites !== null &&
      taskArtifactModeUsesIndex(mode) &&
      options.artifactRecords?.authorityEpoch() === mode.authorityEpoch
      ? mode.authorityEpoch
      : null;
  }

  /**
   * Waits, once and for at most {@link CARRIED_PROOF_WAIT_MS}, until this
   * session's pins have answered for every carried lane write in `commandIds`,
   * proving or refuting its evidence, then calls `done` with the ones proven
   * then. The worker abandons the rest as it activates, with what depends on
   * them, and the writes that do not depend on them go on. The wait ends
   * early, still calling `done` once, when this session stops owning the
   * writes, is replaced, loses access or the task is deleted. No wait for a
   * prefix with no carried lane write.
   */
  function awaitCarriedProof(
    commandIds: readonly string[],
    ownsSuccessor: () => boolean,
    done: (proven: readonly string[]) => void,
  ): void {
    if (commandIds.length === 0) {
      done([]);
      return;
    }
    let finished = false;
    const stops: (() => void)[] = [];
    const timer = bodyScheduler.schedule(CARRIED_PROOF_WAIT_MS, settle);
    function settle(): void {
      if (finished) return;
      finished = true;
      timer.cancel();
      for (const stop of stops.splice(0)) stop();
      const proofs = laneWrites?.carriedProofs() ?? null;
      done(commandIds.filter((id) => proofs?.get(id) === "proven"));
    }
    /** Whether the pins have proven or refuted each write. */
    function answered(): boolean {
      const proofs = laneWrites?.carriedProofs() ?? null;
      return commandIds.every((id) => proofs?.get(id) !== "pending");
    }
    function check(): void {
      const state = storeApi?.getState();
      if (
        disposed ||
        state === undefined ||
        !ownsSuccessor() ||
        state.poolTaskStatus === "replace" ||
        state.accessLost ||
        state.epicDeleted !== null ||
        answered()
      ) {
        settle();
      }
    }
    const stopStore = storeApi?.subscribe(check);
    if (stopStore !== undefined) stops.push(stopStore);
    const stopRecords = options.artifactRecords?.subscribe(check);
    if (stopRecords !== undefined) stops.push(stopRecords);
    check();
  }

  /**
   * A rename, status change or move made while the task's artifact rows come
   * from the index lane, on the authority its pins answer for: its intent
   * carries that record mode, the baseline it was made on and a move's
   * destination path, and the lane overlay holds its pins from now.
   * `"refused"` where the overlay refuses it. `null` for any other write,
   * which the queue stamps on the projection.
   */
  function beginLaneWrite(intent: EpicWriteCommandIntent):
    | {
        readonly intent: EpicWriteCommandIntent;
        readonly start: LaneWriteStart;
      }
    | "refused"
    | null {
    const mode = storeApi?.getState().artifactRecordMode ?? null;
    if (
      laneWrites === null ||
      !taskArtifactModeUsesIndex(mode) ||
      !isLaneWriteIntent(intent) ||
      options.artifactRecords?.authorityEpoch() !== mode.authorityEpoch
    ) {
      return null;
    }
    const start = laneWrites.begin(intent);
    if (start === null) return "refused";
    return {
      start,
      intent: {
        ...intent,
        lane: {
          pair: mode.pair,
          authorityEpoch: mode.authorityEpoch,
          baseline: start.baseline,
          identity: start.identity,
          destinationChain: start.destinationChain,
        },
      },
    };
  }

  /**
   * One key of the incoming patch, reconciled against what the store holds.
   *
   * A single-key generic rather than an inline loop body because TypeScript
   * cannot correlate `projected[key]` reads and writes across a union of
   * keys; pinning `K` makes the read, the reconcile and the write agree.
   * `undefined` never means "publish undefined" here - projection fields use
   * `null` per the repo's no-optionals rule - so it only ever means the key
   * was absent and there is nothing to stabilise.
   */
  function stabilizeProjectionKey<K extends keyof StoreProjection>(
    current: OpenEpicState,
    projected: Partial<StoreProjection>,
    key: K,
  ): void {
    const incoming = projected[key];
    if (incoming === undefined) return;
    projected[key] = keepHeldSlice(current[key], incoming);
  }

  /**
   * Keys of one patch whose incoming values are the SAME OBJECT, grouped.
   *
   * Reconcile each key independently, then restore shared object references
   * from the incoming projection.
   */
  function aliasGroupsOf(patch: object): readonly (readonly string[])[] {
    const byValue = new Map<object, string[]>();
    for (const key of Object.keys(patch)) {
      const value: unknown = Reflect.get(patch, key);
      if (value === null || typeof value !== "object") continue;
      const held = byValue.get(value);
      if (held === undefined) byValue.set(value, [key]);
      else held.push(key);
    }
    return [...byValue.values()].filter((keys) => keys.length > 1);
  }

  /**
   * Put every group back on one reference.
   *
   * The first member's stabilised value is the representative, and WHICH member
   * wins does not matter: the group's members were `===` on the way in, so
   * every stabilised result is deep-equal to every other. What matters is that
   * they end `===` again.
   *
   * `Reflect` rather than indexed access because the keys are dynamic and the
   * members of a group have different declared types even though their runtime
   * values are one object - the same reason `deliverInto` reaches for it.
   */
  function restoreAliasGroups(
    patch: object,
    groups: readonly (readonly string[])[],
  ): void {
    for (const keys of groups) {
      // No empty-group guard: `aliasGroupsOf` returns only groups of two or
      // more, so destructuring types `first` as `string` and a `=== undefined`
      // check is a condition with no overlap - which `no-unnecessary-condition`
      // rejects. The bound lives at the producer, and this is the reader that
      // depends on it.
      const [first, ...rest] = keys;
      const representative: unknown = Reflect.get(patch, first);
      for (const key of rest) Reflect.set(patch, key, representative);
    }
  }

  /**
   * The relocated runtime, reached through the bridge.
   *
   * This store no longer CONSTRUCTS a runtime. The composition root moved into
   * the worker (`install-epic-runtime-core.ts`), so what is left here is the
   * binding the session provider spawned: `call` for the four ask-shaped
   * members, `command` for the fifteen fire-and-forget ones, and the two
   * lifetime members. Everything below that used to read `runtime.*`
   * synchronously either became one of those, moved to the main-side body
   * plane, or is answered from the projection.
   */
  const runtime = options.runtime;

  /**
   * One mutation, over the bridge. Callers narrow on their own literal `kind`.
   */
  const applyMutation = async (
    mutation: EpicMutation,
  ): Promise<EpicMutationResult> => {
    try {
      return await runtime.port.call("mutation/apply", mutation, NO_TRANSFER);
    } catch (cause: unknown) {
      // A DISPOSED session answers INERT, it does not reject.
      //
      // Every one of these members had a falsy no-op answer before the
      // relocation - `false` for a retire, `null` for a mint - because a
      // mutation against a torn-down replica has always been a no-op rather
      // than an error. Across the bridge that same teardown arrives as a
      // rejection, so a caller that used to read `false` now gets an unhandled
      // one.
      //
      // `inertMutationResult` is the SHARED answer the worker already returns
      // for a mutation it cannot serve, so the two sides agree on the shape
      // rather than this file inventing a second one per kind.
      //
      // Narrowed on the error type: a mutation that genuinely threw (an
      // illegal reparent) must still reach its caller as a rejection, which is
      // how a cycle is told from a no-op.
      if (cause instanceof BridgeDisposedError) {
        return inertMutationResult(mutation);
      }
      throw cause;
    }
  };

  let nextBodyLocalSequence = 1;
  const heldBodyCarryAttempts = new Map<string, CompletionId>();
  const carryCutReader = new AcknowledgedBodyCutReader();
  const bodyProgressDestinations = new Map<
    string,
    {
      placed: boolean;
      onAuthorityUpdate: () => void;
      onCaptureReady: () => void;
      onPlacedRefused: (docGuid: string) => void;
      placedDocuments: () => ReadonlySet<string>;
    }
  >();
  const takeoverWatchOwners = new Map<string, object>();

  const viewedBodies = new Map<string, number>();
  /**
   * Each viewer of a body and the kind it shows the body as, latest mounted
   * last. A viewer is removed by its own identity, so closing one view never
   * changes what a later view of the same body shows, and it counts in
   * `viewedBodies` exactly while it is listed here.
   */
  const shownBodyViews = new Map<string, readonly ShownBodyView[]>();
  const viewedBodyListeners = new Set<() => void>();
  const bodySendingPauses = new Set<object>();
  let bodySendingStopped = false;
  const bodyWriters = new Map<string, Set<(suspended: boolean) => void>>();
  /**
   * Restores of edits kept on the device still to be placed in each body. A
   * body with any takes no typing: no restore lands in a body the person can
   * type in.
   */
  const bodyRestoresPending = new Map<string, number>();
  function setBodyWritersSuspended(artifactId: string, suspended: boolean) {
    for (const setSuspended of [...(bodyWriters.get(artifactId) ?? [])])
      setSuspended(suspended);
  }
  /** Keeps the body read-only until the answer is called. */
  function holdBodyForRestore(artifactId: string): () => void {
    const pending = bodyRestoresPending.get(artifactId) ?? 0;
    bodyRestoresPending.set(artifactId, pending + 1);
    if (pending === 0) setBodyWritersSuspended(artifactId, true);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (bodyRestoresPending.get(artifactId) ?? 1) - 1;
      if (left > 0) {
        bodyRestoresPending.set(artifactId, left);
        return;
      }
      bodyRestoresPending.delete(artifactId);
      setBodyWritersSuspended(artifactId, false);
    };
  }
  function registeredBodyEditors(artifactId: string): BodyEditorHandoff[] {
    return [...mountedBodyEditors]
      .filter(
        (entry) =>
          entry.epicId === epicId &&
          entry.userId === userId &&
          entry.artifactId === artifactId,
      )
      .map((entry) => entry.editor);
  }
  function ownsMountedBodyEditor(artifactId: string): boolean {
    const fragment = bodyDocs.fragment(artifactId, artifactId);
    const awareness = bodyDocs.awareness(artifactId);
    const doc = fragment?.doc ?? null;
    if (doc === null || fragment === null || awareness === null) return false;
    const current: BodyEditorBinding = { doc, fragment, awareness };
    return registeredBodyEditors(artifactId).some((editor) =>
      editor.ownsBinding(current),
    );
  }
  const bodyWriterDrains = new Set<() => void>();
  const bodySequenceByDocKey = new Map<string, number>();
  const pendingBodyApplications = new Set<Promise<void>>();
  const pendingBodyDispatches = new Map<Promise<void>, string>();

  function forgetUnmountedWriter(artifactId: string): void {
    if (
      viewedBodies.has(artifactId) ||
      options.isDisplayedMovePending?.(artifactId) === true ||
      ownsMountedBodyEditor(artifactId)
    )
      return;
    externalWriterLoss.delete(artifactId);
    grantedRecords.delete(artifactId);
    const state = storeApi?.getState();
    if (
      state === undefined ||
      !Object.hasOwn(state.displayedWriterByArtifactId, artifactId)
    )
      return;
    const displayedWriterByArtifactId = {
      ...state.displayedWriterByArtifactId,
    };
    delete displayedWriterByArtifactId[artifactId];
    storeApi?.setState({ displayedWriterByArtifactId });
  }

  function observeMountedBody(artifactId: string, kind: string): () => void {
    // A viewed body's writer waits for its record, so the record is held.
    const releaseRecord = holdArtifactRecord(artifactId);
    const view: ShownBodyView = { kind };
    shownBodyViews.set(artifactId, [
      ...(shownBodyViews.get(artifactId) ?? []),
      view,
    ]);
    const viewers = viewedBodies.get(artifactId) ?? 0;
    viewedBodies.set(artifactId, viewers + 1);
    if (viewers === 0) {
      const state = storeApi?.getState();
      if (state !== undefined) {
        const displayedWriterByArtifactId = displayedWriterProjection(
          state,
          {},
          [artifactId],
        );
        if (displayedWriterByArtifactId !== state.displayedWriterByArtifactId)
          storeApi?.setState({ displayedWriterByArtifactId });
      }
      notifyViewedBodies();
    }
    return () => {
      // A view is stopped once: a second stop finds it gone and leaves the
      // other views, their count and their record hold as they are.
      const shown = shownBodyViews.get(artifactId) ?? [];
      if (!shown.includes(view)) return;
      releaseRecord();
      const views = shown.filter((other) => other !== view);
      if (views.length > 0) shownBodyViews.set(artifactId, views);
      else shownBodyViews.delete(artifactId);
      const count = viewedBodies.get(artifactId) ?? 0;
      if (count > 1) {
        viewedBodies.set(artifactId, count - 1);
        return;
      }
      if (viewedBodies.delete(artifactId)) {
        forgetUnmountedWriter(artifactId);
        notifyViewedBodies();
      }
    };
  }

  function notifyViewedBodies(): void {
    for (const listener of [...viewedBodyListeners]) listener();
  }

  function pauseBodySending(): BodySendingPause {
    const pause = {};
    bodySendingPauses.add(pause);
    const settled = callOrNullOnTeardown(() =>
      runtime.port.call("body/pause-sending", { paused: true }, NO_TRANSFER),
    ).then(
      (answer) => {
        if (answer === null || !bodySendingPauses.has(pause)) return false;
        bodySendingStopped = true;
        return true;
      },
      (cause: unknown) => {
        appLogger.error(
          "[open-epic] could not pause document sending",
          { epicId },
          cause,
        );
        return false;
      },
    );
    return {
      settled,
      resume: () => {
        if (!bodySendingPauses.delete(pause) || bodySendingPauses.size > 0)
          return;
        bodySendingStopped = false;
        if (sessionEndedReason !== null) return;
        void callOrNullOnTeardown(() =>
          runtime.port.call(
            "body/pause-sending",
            { paused: false },
            NO_TRANSFER,
          ),
        ).catch((cause: unknown) => {
          appLogger.error(
            "[open-epic] could not resume document sending",
            { epicId },
            cause,
          );
        });
      },
    };
  }

  function registerBodyWriter(
    artifactId: string,
    setSuspended: (suspended: boolean) => void,
  ): () => void {
    const writers =
      bodyWriters.get(artifactId) ?? new Set<(suspended: boolean) => void>();
    bodyWriters.set(artifactId, writers);
    writers.add(setSuspended);
    // An editor mounted while a restore is pending joins the read-only body.
    if (bodyRestoresPending.has(artifactId)) setSuspended(true);
    return () => {
      writers.delete(setSuspended);
      if (writers.size === 0) bodyWriters.delete(artifactId);
      for (const drain of bodyWriterDrains) drain();
    };
  }

  function historicalRendererCuts(
    scope: OpenEpicBodyCarryScope | undefined,
    binding: WriteBinding,
    heldAttachment: BodyTarget["attachment"] | undefined,
    includes: (artifactId: string) => boolean,
  ): Set<RendererBodyCutRef> {
    if (scope?.heldPrefix !== true || heldAttachment === undefined)
      return new Set();
    return new Set(
      (scope.cuts ?? []).filter(
        (cut) =>
          cut.binding === binding &&
          includes(cut.artifactId) &&
          cut.attachment !== heldAttachment,
      ),
    );
  }

  function pinBodyCarry(
    signal: AbortSignal,
    scope: OpenEpicBodyCarryScope | undefined,
  ): OpenEpicBodyCarryPin {
    const includes = (artifactId: string): boolean =>
      (scope?.artifactId === undefined || scope.artifactId === artifactId) &&
      scope?.exclude?.has(artifactId) !== true;
    const writersPending = () =>
      Array.from(bodyWriters.keys()).some((artifactId) =>
        includes(artifactId),
      ) ||
      [...mountedBodyEditors].some(
        (entry) =>
          entry.epicId === epicId &&
          entry.userId === userId &&
          includes(entry.artifactId) &&
          ownsMountedBodyEditor(entry.artifactId),
      );
    const lastLocalSequence = () => {
      if (scope === undefined) return nextBodyLocalSequence;
      let latest = 0;
      for (const [docKey, sequence] of bodySequenceByDocKey) {
        if (includes(docKey)) latest = Math.max(latest, sequence);
      }
      return latest;
    };
    const sourceGone = () => bodyWorkerLost || isDisposed();
    const drained =
      signal.aborted ||
      sourceGone() ||
      scope?.cuts !== undefined ||
      !writersPending()
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            const onEditorChange = (
              changedEpic: string,
              changedUser: string | null,
              changedArtifact: string,
            ) => {
              if (
                changedEpic === epicId &&
                changedUser === userId &&
                includes(changedArtifact)
              )
                finish();
            };
            const finish = () => {
              if (!signal.aborted && !sourceGone() && writersPending()) return;
              bodyWriterDrains.delete(finish);
              mountedBodyEditorObservers.delete(onEditorChange);
              signal.removeEventListener("abort", finish);
              resolve();
            };
            bodyWriterDrains.add(finish);
            mountedBodyEditorObservers.add(onEditorChange);
            signal.addEventListener("abort", finish, { once: true });
          });

    let cutoff: number | null = null;
    let acknowledgedRevision: number | null = null;
    const pinned = scope?.cuts;
    const heldTarget =
      scope?.heldPrefix === true && scope.artifactId !== undefined
        ? namedBodies.displayed(scope.artifactId)
        : null;
    const heldAttachment = heldTarget?.attachment;
    const binding = pinned?.[0]?.binding ?? getBodyWriteBinding();
    const inHeldBinding = (cut: RendererBodyCutRef) =>
      cut.binding === binding &&
      includes(cut.artifactId) &&
      (scope?.heldPrefix !== true ||
        (heldAttachment !== undefined && cut.attachment === heldAttachment));
    // Registry-selected earlier attachment cuts remain independently owed.
    // Include only these frozen refs, never newly discovered older work.
    const priorCuts = historicalRendererCuts(
      scope,
      binding,
      heldAttachment,
      includes,
    );
    let rendererPin = pinned?.filter(
      (cut) => inHeldBinding(cut) || priorCuts.has(cut),
    );
    const isBindingCurrent = () =>
      !signal.aborted &&
      (scope?.heldPrefix !== true ||
        sourceGone() ||
        (scope.artifactId !== undefined &&
          heldTarget !== null &&
          isSameCarryTarget(
            namedBodies.displayed(scope.artifactId),
            heldTarget,
          ))) &&
      (getBodyWriteBinding() === binding ||
        (sourceGone() && rendererPin?.some((cut) => cut.isOwed()) === true));
    const manifest = drained.then(
      // eslint-disable-next-line complexity -- Attribute every captured cut to its worker answer.
      async (): Promise<CapturedBodyCarryManifest> => {
        if (!isBindingCurrent()) return { bodies: [], complete: false };
        if (scope?.heldPrefix === true && heldAttachment === undefined)
          return { bodies: [], complete: false, bodyComplete: false };
        cutoff = lastLocalSequence();
        acknowledgedRevision = namedBodies.acknowledgedCarryRevision(
          scope?.artifactId,
        );
        function includeAcknowledged(
          manifest: CapturedBodyCarryManifest,
        ): CapturedBodyCarryManifest {
          const bodies = (
            scope?.acknowledged ?? namedBodies.readAcknowledgedCarry(includes)
          )
            .filter((capture) => capture.binding === binding)
            .map(({ artifactId, cutId, source }) => ({
              artifactId,
              cutId,
              source,
              acknowledged: true as const,
            }));
          if (bodies.length === 0) return manifest;
          return {
            ...manifest,
            bodies: [...bodies, ...manifest.bodies].sort(
              (left, right) =>
                left.source.includedLocalSequence -
                right.source.includedLocalSequence,
            ),
          };
        }
        const recover = (cuts: readonly RendererBodyCutRef[]) =>
          includeAcknowledged(
            combineBodyCutCapturesWith(
              carryCutReader,
              { bodies: [], complete: false, bodyComplete: true },
              cuts,
            ),
          );
        // A detached replica's empty manifest can retire its worker. Finish
        // its unheld application receipts before certifying that manifest.
        if (
          sessionEndedReason === "transport-detached" &&
          pendingBodyApplications.size > 0
        )
          await Promise.all(pendingBodyApplications);
        if (sourceGone())
          return recover(
            rendererPin ??
              namedBodies
                .readOwedBodyCuts(scope?.artifactId)
                .filter(inHeldBinding),
          );

        if (scope?.heldPrefix !== true) {
          await Promise.all(
            Array.from(pendingBodyDispatches)
              .filter(([, docKey]) => includes(docKey))
              .map(([pending]) => pending),
          );
        }
        if (!isBindingCurrent()) return { bodies: [], complete: false };

        const rendererCuts =
          rendererPin ??
          namedBodies
            .readOwedBodyCuts(scope?.artifactId)
            .filter(
              (cut) => inHeldBinding(cut) && cut.sequence <= (cutoff ?? -1),
            );
        const captured = await callOrNullOnTeardown(() =>
          runtime.port.call(
            "body/read-carry",
            scope?.artifactId === undefined
              ? {}
              : { artifactId: scope.artifactId },
            NO_TRANSFER,
          ),
        );
        if (!isBindingCurrent()) return { bodies: [], complete: false };
        if (captured === null) return recover(rendererCuts);
        let attributedCuts = rendererCuts;
        if (scope?.heldPrefix === true && rendererPin !== undefined) {
          attributedCuts = [
            ...new Set([
              ...rendererPin,
              ...namedBodies
                .readOwedBodyCuts(scope.artifactId)
                .filter(
                  (cut) =>
                    cut.binding === binding &&
                    cut.attachment === heldAttachment &&
                    includes(cut.artifactId),
                ),
            ]),
          ];
          rendererPin = attributedCuts;
        }
        const rendererComplete =
          !namedBodies.hasUncapturedRendererWork(includes) &&
          !Array.from(refusedBodyUpdateDocKeys).some(includes);
        return includeAcknowledged(
          combineBodyCutCapturesWith(
            carryCutReader,
            {
              ...captured,
              complete: captured.complete && rendererComplete,
              bodyComplete: captured.bodyComplete === true && rendererComplete,
            },
            attributedCuts,
          ),
        );
      },
    );
    return {
      binding,
      heldAttachment,
      settleOwners: (coverage) => {
        if (!sourceGone() && isBindingCurrent() && coverage.binding === binding)
          runtime.command({
            kind: "settle-body-carry-owners",
            payload: coverage,
          });
      },
      isBindingCurrent,
      isCurrent: () =>
        isBindingCurrent() &&
        acknowledgedRevision ===
          namedBodies.acknowledgedCarryRevision(scope?.artifactId) &&
        ((sourceGone() || scope?.heldPrefix === true) &&
        rendererPin !== undefined
          ? rendererPin.every((cut) => cut.isOwed())
          : cutoff === lastLocalSequence()),
      manifest,
    };
  }

  function stageHeldCarryCandidate(
    artifactId: string,
    resident: Y.Doc,
    captures: readonly OpenEpicBodyCarryPlacement[],
    {
      docGuid,
      authority,
      keepCandidate = false,
      intervals,
      records,
    }: {
      readonly docGuid: string;
      readonly authority: Y.Snapshot | null;
      readonly keepCandidate?: boolean;
      readonly intervals?: BodyCarryIntervals;
      readonly records?: SessionRecords;
    },
  ): StagedBodyCarries | null {
    const candidate = new Y.Doc({ guid: docGuid });
    let retained = false;
    try {
      Y.applyUpdate(candidate, Y.encodeStateAsUpdate(resident));
      const attempt = new BodyCarryAttempt();
      const staged = stageBodyCarries(
        artifactId,
        { candidate, authority, attempt, intervals, records },
        captures,
      );
      assertOwedBodyCandidateCanInstall(artifactId, candidate);
      retained = keepCandidate;
      return { ...staged, attempt, ...(keepCandidate ? { candidate } : {}) };
    } catch (cause: unknown) {
      appLogger.error(
        "[open-epic] could not stage a held body carry",
        { artifactId },
        cause,
      );
      return null;
    } finally {
      if (!retained) candidate.destroy();
    }
  }

  // eslint-disable-next-line complexity -- Keep admission and cleanup in the same handoff.
  async function placeHeldBodyCarry(
    artifactId: string,
    at: ArtifactBodyTakeoverSeed,
    captures: readonly OpenEpicBodyCarryPlacement[],
    {
      ownsCut,
      adopt,
      signal,
      managed,
      source,
      sourceRecord,
      prefixCuts,
      priorCuts,
      armInput,
    }: HeldBodyCarryAdoption & {
      readonly managed?: ManagedHeldBodyCarry;
    },
  ): Promise<HeldCarryAttempt> {
    function reportAcceptedFault(): void {
      try {
        captureReportIssueError({
          error: new Error("Body handoff failed after acceptance"),
          componentStack: null,
          errorCode: null,
          sourceAction: "Canvas tile",
        });
      } catch {
        // Reporting must not undo acceptance or prevent custody from settling.
      }
    }
    const fragment = bodyDocs.fragment(artifactId, artifactId);
    if (fragment === null || fragment.doc === null)
      return { kind: "wait", for: "proof" };
    const resident = fragment.doc;
    const binding = getBodyWriteBinding();
    const target = getBodyTarget(artifactId);
    if (target === null || target.docGuid !== at.docGuid)
      return { kind: "wait", for: "proof" };
    // eslint-disable-next-line complexity -- Every authority check must hold at adoption.
    function canAdopt(expected: BodyTarget): boolean {
      const state = storeApi?.getState();
      const sourceState = source.store.getState();
      const rooms = state?.artifactRooms;
      // A body is adopted only onto a record answered live, of the kind the
      // source holds when it holds one; one not answered yet waits.
      const record =
        state === undefined
          ? PENDING_ARTIFACT_RECORD
          : artifactRecordOf(state, artifactId);
      return (
        sessionEndedReason === null &&
        state?.accessLost === false &&
        state.epicDeleted === null &&
        !state.writeSessionEnded &&
        state.hostTransportStatus === "open" &&
        state.permissionRole !== null &&
        (captures.length === 0 ||
          isWritablePermissionRole(state.permissionRole)) &&
        (captures.length === 0 ||
          rooms?.readOnlyByArtifactId?.[artifactId] !== true) &&
        record.state === "live" &&
        heldKindMatches({ artifactId, source, sourceRecord }, record) &&
        !sourceState.accessLost &&
        sourceState.epicDeleted === null &&
        getBodyWriteBinding() === binding &&
        isSameCarryTarget(getBodyTarget(artifactId), expected) &&
        bodyDocs.isResidentDoc(artifactId, resident) &&
        bodyDocs.docGuid(artifactId) === at.docGuid &&
        rooms?.bodyGenerationByArtifactId?.[artifactId] === at.generation &&
        rooms.reconnectingByArtifactId?.[artifactId] !== true &&
        ownsCut()
      );
    }
    const isReadOnly = () =>
      storeApi?.getState().artifactRooms.readOnlyByArtifactId?.[artifactId] ===
      true;
    if (signal.aborted || !canAdopt(target)) {
      return { kind: "wait", for: isReadOnly() ? "admission" : "proof" };
    }
    const needsReservation = captures.length > 0;
    if (
      needsReservation &&
      writableCarryGeneration(artifactId, at.docGuid) !== at.generation
    ) {
      return { kind: "wait", for: isReadOnly() ? "admission" : "proof" };
    }

    let staged: StagedBodyCarries | null;
    if (!needsReservation) {
      staged = {
        seedSnapshot: Y.encodeSnapshot(Y.snapshot(resident)),
        update: null,
        placedCarries: [],
        unplacedCarries: [],
      };
    } else if (managed === undefined) {
      staged = stageHeldCarryCandidate(artifactId, resident, captures, {
        docGuid: at.docGuid,
        authority: completeSnapshot(at.update),
        keepCandidate: true,
      });
    } else {
      staged = managed.stage(resident, true);
    }
    if (staged === null) return { kind: "wait", for: "proof" };
    if (staged.unplacedCarries.length > 0) {
      staged.candidate?.destroy();
      return { kind: "unplaced" };
    }

    const request = {
      artifactId,
      binding,
      target,
      docGuid: at.docGuid,
      generation: at.generation,
      update: staged.update,
      seedSnapshot: staged.seedSnapshot,
      attemptId: crypto.randomUUID(),
    };
    if (needsReservation)
      heldBodyCarryAttempts.set(artifactId, request.attemptId);
    const attempt = { committed: false, cancelled: false };
    const cancel = () => {
      if (attempt.committed || attempt.cancelled) return;
      attempt.cancelled = true;
      // A parked coverage check or a lost reply can still own this attempt.
      void callOrNullOnTeardown(() =>
        runtime.port.call(
          "body/accept-carry",
          { ...request, admission: "cancel" },
          NO_TRANSFER,
        ),
      ).catch((cause: unknown) => {
        appLogger.error(
          "[open-epic] could not release a carry reservation",
          { artifactId },
          cause,
        );
      });
    };
    if (!needsReservation) return commitPreparedCarry(staged, target);
    return prepareAndCommit(staged, target);

    function reportCleanupFault(error: unknown): void {
      if (!attempt.committed) throw error;
      reportAcceptedFault();
      appLogger.error(
        "[open-epic] body handoff cleanup failed after acceptance",
        { artifactId },
        new Error("Synthetic body handoff fault"),
      );
    }

    function prepareCurrent(expected: BodyTarget): boolean {
      return (
        !signal.aborted &&
        heldBodyCarryAttempts.get(artifactId) === request.attemptId &&
        canAdopt(expected) &&
        writableCarryGeneration(artifactId, at.docGuid) === at.generation
      );
    }

    async function requestPreparation(): Promise<
      "admitted" | "refused" | "failed"
    > {
      try {
        const answer = await callOrNullOnTeardown(() =>
          runtime.port.call(
            "body/accept-carry",
            { ...request, admission: "prepare" },
            NO_TRANSFER,
          ),
        );
        return answer?.admitted === true ? "admitted" : "refused";
      } catch (cause: unknown) {
        if (signal.aborted) return "refused";
        appLogger.error(
          "[open-epic] could not prepare a held body carry",
          { artifactId },
          cause,
        );
        return "failed";
      }
    }

    async function recordedCarry(
      staged: StagedBodyCarries,
      target: BodyTarget,
    ) {
      const receipts = staged.attempt?.note();
      const written = receipts?.pending();
      if (written) await written;
      return () => prepareCurrent(target) && receipts?.current() !== false;
    }

    async function prepareAndCommit(
      staged: StagedBodyCarries,
      target: BodyTarget,
    ): Promise<HeldCarryAttempt> {
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const current = await recordedCarry(staged, target);
        if (!current()) return { kind: "wait", for: "proof" };
        let outcome = await requestPreparation();
        if (
          outcome === "failed" &&
          current() &&
          Y.equalSnapshots(
            Y.snapshot(resident),
            Y.decodeSnapshot(staged.seedSnapshot),
          )
        ) {
          // The worker may have reserved the first token before it failed.
          // Cancel only that token, then ask once with a new identity.
          cancel();
          request.attemptId = crypto.randomUUID();
          attempt.cancelled = false;
          heldBodyCarryAttempts.set(artifactId, request.attemptId);
          outcome = await requestPreparation();
        }
        if (outcome !== "admitted" || !current()) {
          return {
            kind: "wait",
            for: isReadOnly() ? "admission" : "authority",
          };
        }
        return commitPreparedCarry(staged, target);
      } finally {
        if (
          staged.candidate !== undefined &&
          !staged.candidate.isDestroyed &&
          !bodyDocs.isResidentDoc(artifactId, staged.candidate) &&
          managed?.keeps(staged.candidate) !== true
        ) {
          staged.candidate.destroy();
        }
        signal.removeEventListener("abort", cancel);
        if (heldBodyCarryAttempts.get(artifactId) === request.attemptId) {
          heldBodyCarryAttempts.delete(artifactId);
          try {
            namedBodies.carryWorkChanged(artifactId);
          } catch (error: unknown) {
            reportCleanupFault(error);
          }
        }
        cancel();
      }
    }

    // eslint-disable-next-line complexity -- Refusals precede the single synchronous custody and install step.
    function commitPreparedCarry(
      staged: StagedBodyCarries,
      expected: BodyTarget,
    ): HeldCarryAttempt {
      let carried = staged;
      let carriedCuts = prefixCuts;
      const sourceBinding = source.getBodyWriteBinding?.();
      const sourceTarget = source.getDisplayedBodyTarget?.(artifactId);
      const sourceState = source.store.getState();
      const sourceFragment = sourceState.getArtifactFragment(artifactId);
      const sourceDoc = sourceFragment?.doc ?? null;
      const sourceAwareness = sourceState.getArtifactBodyAwareness(artifactId);
      if (
        sourceBinding === undefined ||
        sourceTarget === null ||
        sourceTarget === undefined ||
        sourceDoc === null ||
        sourceFragment === null ||
        sourceAwareness === null
      )
        return { kind: "wait", for: "proof" };
      const outgoing: BodyEditorBinding = {
        doc: sourceDoc,
        fragment: sourceFragment,
        awareness: sourceAwareness,
      };
      const editors = (
        source.readBodyEditorHandoffs?.(artifactId) ?? []
      ).filter((editor) => editor.ownsBinding(outgoing));
      if (
        source.mountedBodyIds?.().includes(artifactId) === true &&
        editors.length === 0
      ) {
        armInput(editors)(true);
        return { kind: "wait", for: "proof" };
      }
      const finishInputWait = armInput(editors);
      let blocked: BodyEditorHandoff[];
      try {
        blocked = editors.filter((editor) => !editor.drain());
      } catch (error: unknown) {
        finishInputWait(false);
        throw error;
      }
      if (blocked.length > 0) {
        finishInputWait(true);
        return { kind: "wait", for: "proof" };
      }
      // Keep the one-shot settlement listener armed through preparation: an
      // editor can refuse there after a successful drain. A settlement during
      // the synchronous preflight must wake the pending retry too.
      let prepareBlocked = false;
      try {
        if (
          !canAdopt(expected) ||
          (needsReservation &&
            writableCarryGeneration(artifactId, at.docGuid) !==
              at.generation) ||
          !Y.equalSnapshots(
            Y.snapshot(resident),
            Y.decodeSnapshot(staged.seedSnapshot),
          )
        )
          return { kind: "wait", for: isReadOnly() ? "admission" : "proof" };
        const readTail = () =>
          source.readRendererBodyTail?.(
            artifactId,
            sourceBinding,
            sourceTarget,
            carriedCuts,
            priorCuts,
          ) ?? null;
        const waitForRendererCuts = (): HeldCarryAttempt | null => {
          const tail = readTail();
          if (tail === null) return { kind: "wait", for: "proof" };
          if (tail.length === 0) return null;
          bodyProgressDestinations.get(artifactId)?.onCaptureReady();
          return { kind: "wait", for: "capture" };
        };
        // Keys typed after the capture are drained into the held display.
        // Place them on the same candidate so this commit carries them;
        // otherwise they stay owed and the attempt recaptures before any
        // commit. A prepare that only proved equality reserved no write: it
        // recaptures.
        const drainedTail = staged.update === null ? null : readTail();
        if (drainedTail !== null && drainedTail.length > 0) {
          // A new cut needs its own coverage check before any editor sees it.
          const extended = staged.checked
            ? null
            : (managed?.extend(drainedTail, staged) ?? null);
          if (extended === null) {
            bodyProgressDestinations.get(artifactId)?.onCaptureReady();
            return { kind: "wait", for: "capture" };
          }
          // The synchronous editor drain can add translations after the
          // journal wait. Keep the extended candidate for the next capture.
          if (extended.attempt?.note().current() === false) {
            bodyProgressDestinations.get(artifactId)?.onCaptureReady();
            return { kind: "wait", for: "capture" };
          }
          carried = extended;
          carriedCuts = [...prefixCuts, ...drainedTail];
        }
        const afterDrain = waitForRendererCuts();
        if (afterDrain !== null) return afterDrain;

        const candidate =
          carried.update === null
            ? resident
            : (carried.candidate ?? new Y.Doc());
        let awareness: Awareness | null = null;
        let candidateSnapshot: Y.Snapshot | null = null;
        const accepted = { value: false };
        const prepared: PreparedBodyEditorInstall[] = [];
        try {
          if (carried.update !== null && carried.candidate === undefined) {
            Y.applyUpdate(candidate, Y.encodeStateAsUpdate(resident));
            Y.applyUpdate(candidate, carried.update);
            assertOwedBodyCandidateCanInstall(artifactId, candidate);
          }
          const currentAwareness = bodyDocs.awareness(artifactId);
          if (currentAwareness === null) return { kind: "wait", for: "proof" };
          if (candidate !== resident) {
            awareness = new Awareness(candidate);
            const peers = [...currentAwareness.getStates().keys()].filter(
              (id) => id !== currentAwareness.clientID,
            );
            if (peers.length > 0)
              applyAwarenessUpdate(
                awareness,
                encodeAwarenessUpdate(currentAwareness, peers),
                null,
              );
          }
          const nextBinding: BodyEditorBinding = {
            doc: candidate,
            fragment: candidate.getXmlFragment(
              artifactBodyFragmentName(artifactId),
            ),
            awareness: awareness ?? currentAwareness,
          };
          candidateSnapshot = Y.snapshot(candidate);
          for (const editor of editors) {
            const next = editor.prepareInstall(nextBinding);
            if (next === null) {
              prepareBlocked = true;
              return { kind: "wait", for: "proof" };
            }
            prepared.push(next);
          }
          const currentEditors = (
            source.readBodyEditorHandoffs?.(artifactId) ?? []
          ).filter((editor) => editor.ownsBinding(outgoing));
          // A child or plugin can append a cut during editor preparation.
          const afterPrepare = waitForRendererCuts();
          if (afterPrepare !== null) return afterPrepare;
          if (
            !canAdopt(expected) ||
            source.getBodyWriteBinding?.() !== sourceBinding ||
            !isSameCarryTarget(
              source.getDisplayedBodyTarget?.(artifactId) ?? null,
              sourceTarget,
            ) ||
            !editors.every((editor) => editor.ownsBinding(outgoing)) ||
            currentEditors.length !== editors.length ||
            currentEditors.some((editor, index) => editor !== editors[index]) ||
            !Y.equalSnapshots(Y.snapshot(candidate), candidateSnapshot) ||
            !Y.equalSnapshots(
              Y.snapshot(resident),
              Y.decodeSnapshot(staged.seedSnapshot),
            )
          )
            return { kind: "wait", for: isReadOnly() ? "admission" : "proof" };
          let adopted: { announce(): void } | null = null;
          let settlement: Promise<BodyProgressResult> | null = null;
          try {
            const didAdopt = adopt(
              () => {
                const placed =
                  carried.update === null
                    ? undefined
                    : (carried.checked ??
                      statePlacing(at.publishedSeq, carried.readPlaced));
                const commit = {
                  ...request,
                  update: carried.update,
                  ...(carried.parts === undefined
                    ? {}
                    : { parts: carried.parts }),
                  admission: "commit",
                  ...(placed === undefined
                    ? {}
                    : {
                        placed,
                        ...statePlacedThrough(at.publishedSeq, carried),
                      }),
                } as const;
                const fallback = (
                  editor: PreparedBodyEditorInstall,
                  error: unknown,
                ) => {
                  try {
                    editor.fallback(error);
                  } catch {
                    reportAcceptedFault();
                    appLogger.error(
                      "[open-epic] could not rebuild a body editor",
                      { artifactId },
                      new Error("Synthetic body handoff fault"),
                    );
                  }
                };
                try {
                  namedBodies.retainAdoptedHold(artifactId, expected);
                  if (needsReservation) {
                    if (managed !== undefined)
                      settlement = managed.commit(commit, carried);
                    else
                      void dispatchBodyProgressCarry(
                        commit,
                        carried,
                        () =>
                          isSameCarryTarget(
                            getBodyTarget(artifactId),
                            expected,
                          ),
                        () => undefined,
                      );
                  }
                  for (const editor of prepared) {
                    try {
                      editor.install();
                    } catch (error: unknown) {
                      fallback(editor, error);
                    }
                  }
                  try {
                    establishAdoptedWriter(candidate, expected);
                  } catch {
                    reportAcceptedFault();
                    appLogger.error(
                      "[open-epic] could not publish adopted writer authority",
                      { artifactId },
                      new Error("Synthetic body handoff fault"),
                    );
                  }
                  if (prepared.length > 0)
                    queueMicrotask(() => {
                      for (const listener of [...mountedBodyEditorObservers])
                        listener(epicId, userId, artifactId);
                    });
                } catch (error: unknown) {
                  for (const editor of prepared) fallback(editor, error);
                  reportAcceptedFault();
                  appLogger.error(
                    "[open-epic] body handoff failed after acceptance",
                    { artifactId },
                    new Error("Synthetic body handoff fault"),
                  );
                } finally {
                  adopted?.announce();
                }
              },
              () => {
                adopted =
                  candidate === resident
                    ? { announce: () => undefined }
                    : bodyDocs.adoptPrepared({
                        docKey: artifactId,
                        expectedResident: resident,
                        expectedDocGuid: at.docGuid,
                        doc: candidate,
                        awareness: nextBinding.awareness,
                      });
                if (adopted === null) return false;
                accepted.value = true;
                attempt.committed = true;
                return true;
              },
            );
            return didAdopt
              ? { kind: "accepted", settlement }
              : { kind: "wait", for: "proof" };
          } catch (error: unknown) {
            if (!accepted.value) throw error;
            reportAcceptedFault();
            appLogger.error(
              "[open-epic] body handoff publication failed after acceptance",
              { artifactId },
              new Error("Synthetic body handoff fault"),
            );
            return { kind: "accepted", settlement };
          }
        } finally {
          if (!accepted.value) {
            for (const editor of prepared) editor.dispose();
            const isResident = bodyDocs.isResidentDoc(artifactId, candidate);
            // A kept candidate the refused commit left as staged serves the
            // next capture.
            const keptAsStaged =
              managed?.keeps(candidate) === true &&
              (candidateSnapshot === null ||
                Y.equalSnapshots(Y.snapshot(candidate), candidateSnapshot));
            if (!isResident) awareness?.destroy();
            if (!isResident && !keptAsStaged) candidate.destroy();
          }
        }

        /** Establish the accepted writer before the registry publishes the release. */
        function establishAdoptedWriter(
          candidate: Y.Doc,
          expected: BodyTarget,
        ): void {
          function outgoingWritable(state: OpenEpicState): boolean {
            return (
              state.displayedWriterByArtifactId[artifactId] === "writable" &&
              source.getBodyWriteBinding?.() === sourceBinding &&
              !state.accessLost &&
              state.epicDeleted === null &&
              !Object.hasOwn(state.deletedArtifacts.byId, artifactId)
            );
          }
          function matchingRoom(current: OpenEpicState): boolean {
            const rooms = current.artifactRooms;
            return (
              rooms.stateByArtifactId[artifactId] === "ready" &&
              rooms.readOnlyByArtifactId?.[artifactId] !== true &&
              rooms.reconnectingByArtifactId?.[artifactId] !== true &&
              rooms.bodyGenerationByArtifactId?.[artifactId] ===
                at.generation &&
              getBodyWriteBinding() === binding &&
              isSameCarryTarget(getBodyTarget(artifactId), expected) &&
              bodyDocs.docGuid(artifactId) === at.docGuid &&
              bodyDocs.isResidentDoc(artifactId, candidate)
            );
          }
          function compatibleTarget(current: OpenEpicState): boolean {
            // No writer is established on a record not answered yet.
            const record = artifactRecordOf(current, artifactId);
            return (
              current.displayedWriterByArtifactId[artifactId] === undefined &&
              !externalWriterLoss.has(artifactId) &&
              !current.accessLost &&
              current.epicDeleted === null &&
              !current.writeSessionEnded &&
              current.hostTransportStatus === "open" &&
              current.permissionRole !== null &&
              isWritablePermissionRole(current.permissionRole) &&
              record.state !== "deleted" &&
              record.state !== "pending" &&
              heldKindMatches({ artifactId, source, sourceRecord }, record) &&
              matchingRoom(current)
            );
          }
          storeApi?.setState((current) => {
            const original = source.store.getState();
            if (!outgoingWritable(original) || !compatibleTarget(current))
              return current;
            grantedRecords.set(
              artifactId,
              artifactRecordOf(current, artifactId),
            );
            return {
              displayedWriterByArtifactId: {
                ...current.displayedWriterByArtifactId,
                [artifactId]: "writable",
              },
            };
          });
        }
      } finally {
        finishInputWait(prepareBlocked);
      }
    }
  }

  const inheritedBodiesOnChain = new Set<string>();

  function bodiesOnChain(): ReadonlySet<string> {
    return new Set([
      ...inheritedBodiesOnChain,
      ...Object.keys(
        storeApi?.getState().artifactRooms.onChainByArtifactId ?? {},
      ),
    ]);
  }

  function documentStreamMinor(artifactId: string): DocumentStreamMinor {
    const state = storeApi?.getState();
    const served =
      state?.artifactRooms.bodyServedMinorByArtifactId?.[artifactId] ??
      options.readDocumentStreamMinor?.() ??
      null;
    return served ?? "unknown";
  }

  /**
   * Whether this session's server serves a document on the revision chain from
   * the room it left: old text, and a place where typing is acknowledged and
   * never reaches the document. Asked at every read, so the document is there
   * again with the first copy of a server that is new enough.
   */
  function servesRetiredRoom(artifactId: string): boolean {
    const isOnChain =
      inheritedBodiesOnChain.has(artifactId) ||
      storeApi?.getState().artifactRooms.onChainByArtifactId?.[artifactId] ===
        true;
    return isOnChain && servesOnlyTheRoom(documentStreamMinor(artifactId));
  }

  let resolveBodyWork: ResolveBodyWork | undefined;
  /** The document of each body whose last placing the server refused. */
  const refusedPlacings = new Map<string, string>();
  let notePlacing: NotePlacing | undefined;
  async function notePlacingWhile(
    isFresh: () => boolean,
    artifactId: string,
    docGuid: string,
  ): Promise<void> {
    if (isFresh())
      await notePlacing?.(artifactId, docGuid, HELD_BODY_RESTORE_HOLD_MS);
  }

  function bodyProgressDestination(
    artifactId: string,
    heldContext: BodyProgressHeldContext,
  ): BodyProgressDestination<
    RendererBodyCutRef,
    BodyTarget,
    OpenEpicStoreHandle
  > | null {
    let releaseEditorWait: (() => void) | null = null;
    // Each capture's sources are immutable, so their reads carry over to a
    // later capture together with the candidate staged from them.
    let inspected: {
      readonly seed: ArtifactBodyTakeoverSeed | null;
      readonly intervals: WeakMap<ArtifactBodyReplaySource, BodyCarryInterval>;
      readonly sources: WeakSet<ArtifactBodyReplaySource>;
    } | null = null;
    const inspectedIntervals: BodyCarryIntervals = {
      get: (source) => inspected?.intervals.get(source),
    };
    /** Inspect immutable sources once per seed; a refusal is not kept. */
    function inspectCarrySources(
      seed: ArtifactBodyTakeoverSeed | null,
      sources: readonly ArtifactBodyReplaySource[],
    ) {
      if (inspected?.seed !== seed)
        inspected = { seed, intervals: new WeakMap(), sources: new WeakSet() };
      const cache = inspected;
      const unseen = sources.filter((source) => !cache.sources.has(source));
      if (unseen.length === 0)
        return { intervals: inspectedIntervals, unreadable: null };
      const read = inspectBodyCarrySources(artifactId, unseen);
      if (read.unreadable !== null) return read;
      for (const source of unseen) {
        const interval = read.intervals.get(source);
        if (interval !== undefined) cache.intervals.set(source, interval);
        cache.sources.add(source);
      }
      return { intervals: inspectedIntervals, unreadable: null };
    }
    const seedAuthorities = new WeakMap<Uint8Array, Y.Snapshot | null>();
    let keptStaging: HeldCarryStaging | null = null;
    function releaseHeldStaging(): void {
      const kept = keptStaging;
      keptStaging = null;
      if (
        kept !== null &&
        !kept.candidate.isDestroyed &&
        !bodyDocs.isResidentDoc(artifactId, kept.candidate)
      )
        kept.candidate.destroy();
    }
    function seedAuthority(update: Uint8Array): Y.Snapshot | null {
      let authority = seedAuthorities.get(update);
      if (authority === undefined) {
        authority = completeSnapshot(update);
        seedAuthorities.set(update, authority);
      }
      return authority;
    }
    /**
     * Stage the capture's carries on the kept candidate when they extend the
     * carries it already holds, on the same resident, seed and binding;
     * otherwise on a new candidate. A capture that only adds keys stages only
     * the added keys.
     */
    function stageOnKeptCandidate(
      resident: Y.Doc,
      carries: readonly OpenEpicBodyCarryPlacement[],
      {
        docGuid,
        authority,
        records,
      }: {
        docGuid: string;
        authority: Y.Snapshot | null;
        records: SessionRecords;
      },
    ): StagedBodyCarries | null {
      const binding = getBodyWriteBinding();
      const kept = keptStaging;
      if (
        kept === null ||
        kept.candidate.isDestroyed ||
        kept.resident !== resident ||
        kept.authority !== authority ||
        kept.records !== records ||
        kept.binding !== binding ||
        kept.docGuid !== docGuid ||
        !extendsCarries(kept.carries, carries) ||
        !kept.batch.extends(carries.slice(kept.carries.length)) ||
        !Y.equalSnapshots(
          Y.snapshot(resident),
          Y.decodeSnapshot(kept.batch.seedSnapshot),
        )
      )
        releaseHeldStaging();
      try {
        const staging = (keptStaging ??= startHeldStaging(resident, {
          docGuid,
          authority,
          binding,
          records,
        }));
        const staged = stageBodyCarries(
          artifactId,
          { batch: staging.batch },
          carries.slice(staging.carries.length),
        );
        staging.carries = carries;
        assertOwedBodyCandidateCanInstall(artifactId, staging.candidate);
        const { candidate, attempt } = staging;
        // A carry left unplaced or skipped ends what this candidate can extend.
        if (staged.placedCarries.length !== carries.length) {
          keptStaging = null;
          return { ...staged, attempt, candidate };
        }
        return {
          ...staged,
          placedCarries: carries,
          attempt,
          candidate,
          staging,
        };
      } catch (cause: unknown) {
        releaseHeldStaging();
        appLogger.error(
          "[open-epic] could not stage a held body carry",
          { artifactId },
          cause,
        );
        return null;
      }
    }
    /**
     * `staged` with the held cuts drained after its capture placed after it on
     * the kept candidate, as one stage of all the carries would place them.
     * Null when they cannot all be: the candidate is then either untouched or
     * released and destroyed, so no part of the tail reaches a commit.
     */
    function extendKeptStaging(
      tail: readonly RendererBodyCutRef[],
      {
        staged,
        capture,
      }: { staged: StagedBodyCarries; capture: ProgressCapture },
      {
        source,
        seed,
      }: {
        source: OpenEpicStoreHandle;
        seed: ArtifactBodyTakeoverSeed;
      },
    ): StagedBodyCarries | null {
      // The driver runs one attempt per destination and aborts it whenever it
      // releases the kept staging. The attempt checks that abort, its binding
      // and its resident against this staging's seed after its last await,
      // then drains in the same turn, so this staging is still kept and live.
      const { staging } = staged;
      if (staging === undefined)
        throw new Error("a held carry drained without its kept staging");
      const read = source.captureBodyCut;
      const added = capture.extend?.(tail, (cut) =>
        read === undefined ? cut.capture() : read(cut),
      );
      if (
        added === undefined ||
        added === null ||
        inspectCarrySources(
          seed,
          added.map((carry) => carry.source),
        ).unreadable !== null
      )
        return null;
      try {
        const extended = extendBodyCarryBatch(
          artifactId,
          staging.batch,
          staging.carries,
          added,
        );
        if (extended === "refused") return null;
        if (extended === "partial") {
          releaseHeldStaging();
          return null;
        }
        const carries = [...staging.carries, ...added];
        staging.carries = carries;
        assertOwedBodyCandidateCanInstall(artifactId, staging.candidate);
        const { attempt, candidate } = staging;
        return {
          ...extended,
          placedCarries: carries,
          attempt,
          candidate,
          staging,
        };
      } catch (cause: unknown) {
        releaseHeldStaging();
        appLogger.error(
          "[open-epic] could not stage keys typed during a held carry",
          { artifactId },
          cause,
        );
        return null;
      }
    }
    function startHeldStaging(
      resident: Y.Doc,
      at: {
        docGuid: string;
        authority: Y.Snapshot | null;
        binding: WriteBinding;
        records: SessionRecords;
      },
    ): HeldCarryStaging {
      const candidate = new Y.Doc({ guid: at.docGuid });
      Y.applyUpdate(candidate, Y.encodeStateAsUpdate(resident));
      const attempt = new BodyCarryAttempt();
      return {
        ...at,
        resident,
        candidate,
        attempt,
        batch: new BodyCarryBatch(
          artifactId,
          {
            candidate,
            authority: at.authority,
            attempt,
            records: at.records,
          },
          inspectedIntervals,
          at.authority,
        ),
        carries: [],
      };
    }
    function armEditorInput(
      editors: readonly BodyEditorHandoff[],
      signal: AbortSignal,
    ): (blocked: boolean) => void {
      releaseEditorWait?.();
      let arming = true;
      let notified = false;
      let release: () => void = () => undefined;
      const wake = () => {
        if (arming) {
          notified = true;
          return;
        }
        release();
        bodyProgressDestinations.get(artifactId)?.onAuthorityUpdate();
      };
      const releases = editors.map((editor) => editor.onInputSettled(wake));
      const onRegistrationChange = (
        changedEpic: string,
        changedUser: string | null,
        changedArtifact: string,
      ) => {
        if (
          changedEpic !== epicId ||
          changedUser !== userId ||
          changedArtifact !== artifactId
        )
          return;
        wake();
      };
      mountedBodyEditorObservers.add(onRegistrationChange);
      const stopMounted = heldContext
        .getHeldBody()
        ?.source.onMountedBodiesChanged?.(wake);
      release = () => {
        for (const stop of releases) stop();
        stopMounted?.();
        mountedBodyEditorObservers.delete(onRegistrationChange);
        signal.removeEventListener("abort", release);
        if (releaseEditorWait === release) releaseEditorWait = null;
      };
      releaseEditorWait = release;
      signal.addEventListener("abort", release, { once: true });
      if (signal.aborted) release();
      return (blocked) => {
        arming = false;
        if (!blocked || signal.aborted) release();
        else if (notified) wake();
      };
    }
    const watch = {};

    type Archives = ReadonlyMap<object, readonly AcknowledgedBodyCarry[]>;
    interface ArchiveReading {
      readonly sources: Archives;
      proof: AcknowledgedArchiveProof | null;
      readonly revisions: readonly CarryRevision[];
      readonly binding: WriteBinding;
      readonly target: BodyTarget;
    }
    interface BodySeedReading {
      readonly seed: Promise<ArtifactBodyTakeoverSeed | null>;
      prepared?: ArchiveReading;
      records?: {
        readonly asked: ReadonlySet<string>;
        readonly heldSince: number | undefined;
        readonly answer: Promise<SessionRecords>;
      };
    }
    function beginSeedRead(): BodySeedReading {
      return { seed: readBodyProgressSeed(artifactId, watch, null) };
    }
    let seedRead: BodySeedReading | null = null;
    /** The wait for the server's answer, on one opening of the document. */
    let recordsWait: (RecordsWait & { readonly generation: number }) | null =
      null;
    function endRecordsWait(): void {
      recordsWait?.cancel();
      recordsWait = null;
    }
    let poolProofTimer: { cancel(): void } | null = null;
    let poolProofExpired = false;
    let poolProofTarget: BodyTarget | null = null;
    let poolProofRevisions: readonly CarryRevision[] = [];
    let wakePoolProof: (() => void) | null = null;
    function resetPoolProofWait(): void {
      poolProofTimer?.cancel();
      poolProofTimer = null;
      poolProofExpired = false;
      poolProofTarget = null;
      poolProofRevisions = [];
    }
    const readGeneration = () =>
      storeApi?.getState().artifactRooms.bodyGenerationByArtifactId?.[
        artifactId
      ];
    function readTarget(): BodyTarget | null {
      if (servesRetiredRoom(artifactId)) return null;
      const target = getBodyTarget(artifactId);
      const rooms = storeApi?.getState().artifactRooms;
      if (
        target === null ||
        rooms?.attachmentByArtifactId?.[artifactId] !== target.attachment ||
        rooms.docGuidByArtifactId?.[artifactId] !== target.docGuid ||
        rooms.reconnectingByArtifactId?.[artifactId] === true
      )
        return null;
      return target;
    }

    /** Recheck at adoption because the outgoing editor can still receive a key. */
    function heldDisplayOwesNothing(
      held: HeldArtifactBody,
      owedCuts: number,
    ): boolean {
      return (
        owedCuts === 0 &&
        held.source.mountedBodyOwesWork?.(artifactId) === false
      );
    }

    /** A positioned seed can settle acknowledged edits through a covered read. */
    function positionProvesHeldDisplay(
      held: HeldArtifactBody,
      owedCuts: number,
      archived: Archives,
      seed: ArtifactBodyTakeoverSeed,
    ): boolean {
      return (
        owedCuts === 0 &&
        held.source.mountedBodyOwesUnacknowledgedWork?.(artifactId) === false &&
        archived.size > 0 &&
        [...archived.values()].every((archive) =>
          positionProvesArchive(archive, seed.publishedSeq),
        )
      );
    }

    /** A held display that takes the seed as served, by `followHeldBody`. */
    interface HeldBodyFollow {
      readonly kind: "follow";
      readonly held: HeldArtifactBody;
      readonly seed: ArtifactBodyTakeoverSeed;
      readonly isFresh: () => boolean;
      /** Asked live at adoption: the display may still take the seed. */
      readonly releasable: () => boolean;
      /**
       * Whether the display waits for the successor's room to serve the
       * seed's document before it may take the seed. Asked before adoption
       * and when it is refused. A read-only room serves it: the editor then
       * refuses typing, as for any read-only room.
       */
      readonly awaitsService: () => boolean;
    }

    /**
     * The follow for a held display the seed's position proves, or null. Its
     * archive is proved against this candidate only, and `releasable` asks
     * the position again against the live archive and display.
     *
     * Coverage and settlement are separate decisions. The archive left with
     * the outgoing source holds only acknowledged words, so it settles with
     * a read check and no write admission (`creditArchiveByRead`), on a
     * read-only successor too. The display therefore waits only while the
     * room does not serve the seed's document, or is reconnecting
     * (`servedCarryGeneration`): the read check cannot run then.
     */
    function followByPosition({
      held,
      owedCuts,
      archived,
      seed,
      isFresh,
    }: {
      readonly held: HeldArtifactBody | null;
      readonly owedCuts: number;
      readonly archived: Archives;
      readonly seed: ArtifactBodyTakeoverSeed;
      readonly isFresh: () => boolean;
    }): HeldBodyFollow | null {
      if (
        held === null ||
        !positionProvesHeldDisplay(held, owedCuts, archived, seed)
      )
        return null;
      const awaitsService = () =>
        servedCarryGeneration(artifactId, seed.docGuid) !== seed.generation;
      return {
        kind: "follow",
        held,
        seed,
        isFresh,
        releasable: () =>
          isFresh() &&
          !awaitsService() &&
          positionProvesHeldDisplay(held, owedCuts, archived, seed),
        awaitsService,
      };
    }

    /** The held display, when it has no acknowledged archive and owes nothing. */
    function heldDisplayToFollow(
      held: HeldArtifactBody | null,
      archived: number,
      owedCuts: number,
    ): HeldArtifactBody | null {
      return held !== null &&
        archived === 0 &&
        heldDisplayOwesNothing(held, owedCuts)
        ? held
        : null;
    }

    /**
     * Releases a held display that owes nothing onto the seed, as served, or
     * one whose only work is acknowledged words the seed's position holds
     * (`positionProvesHeldDisplay`). `releasable` is asked again at adoption,
     * against the live archive and the live display. The archive stays with
     * the outgoing source and is settled after this, by the unheld path, as
     * any acknowledged archive is.
     * The check and the adoption run in one synchronous step: with nothing to
     * place, `placeHeldBodyCarry` reaches `adopt` before its first await, so
     * no keystroke can land between them. A word typed before it is owed work
     * by now, and the display is then carried like any other edit instead. No
     * capture runs: there is nothing to capture, and an incomplete capture
     * must not keep a display held that owes nothing.
     *
     * The outgoing writer is never sealed here. The editor still bound to the
     * outgoing body until it rebinds stays typeable, and a word typed there
     * is an edit of the outgoing source, which stays a carry source. Every
     * retirement scan of that source, including the one asked for below and
     * any the adoption starts, pins it only once its unsealed writers have
     * left (`pinBodyCarry`, `writersPending`), so the source outlives the
     * editor and the word is carried once instead of refused or orphaned.
     */
    async function followHeldBody(
      { held, seed, isFresh, releasable, awaitsService }: HeldBodyFollow,
      signal: AbortSignal,
    ): Promise<BodyProgressResult> {
      // The room serves the document again only with a seed or a room
      // change, which wakes the proof.
      if (!isFresh() || awaitsService()) return { kind: "wait", for: "proof" };
      if (!releasable()) return { kind: "wait", for: "capture" };
      const placed = await placeHeldBodyCarry(artifactId, seed, [], {
        signal,
        source: held.source,
        sourceRecord: held.sourceRecord,
        prefixCuts: [],
        priorCuts: [],
        armInput: (editors) => armEditorInput(editors, signal),
        ownsCut: () =>
          isFresh() &&
          held.ownsBinding() &&
          heldContext.getHeldBody() === held &&
          releasable(),
        adopt: (publish, accept) =>
          heldContext.adoptHeldBody(held, publish, accept),
      });
      if (placed.kind !== "accepted")
        return releasable() ? placed : { kind: "wait", for: "capture" };
      // The outgoing handle stays a carry source until the registry finds
      // nothing left in it once its writer has gone; this asks for that scan.
      heldContext.retireCoveredSource(held.source);
      // Nothing was placed, so no coverage will come. A word typed in the
      // outgoing editor before it rebinds is a new cut on that carry source,
      // and its capture wakes this destination to place it.
      return { kind: "wait", for: "capture" };
    }

    type CarryRevision = {
      readonly origin: OpenEpicStoreHandle;
      readonly revision: number | undefined;
    };

    function preparedFor(
      reading: ArchiveReading,
      target: BodyTarget,
      revisions: readonly CarryRevision[],
    ): boolean {
      return (
        reading.binding === getBodyWriteBinding() &&
        isSameCarryTarget(reading.target, target) &&
        reading.revisions.length === revisions.length &&
        revisions.every(
          ({ origin, revision }, i) =>
            revision !== undefined &&
            reading.revisions[i].origin === origin &&
            reading.revisions[i].revision === revision,
        )
      );
    }

    function captureArchives(revisions: readonly CarryRevision[]): Archives {
      return new Map(
        revisions.flatMap(({ origin }) => {
          const archive = origin.readAcknowledgedBodyCarry?.(artifactId) ?? [];
          return archive.length === 0 ? [] : [[origin, archive] as const];
        }),
      );
    }

    function waitForPoolProof(
      prepared: ArchiveReading,
      seed: ArtifactBodyTakeoverSeed,
      records: SessionRecords,
      resumed: boolean,
    ): boolean {
      const { sources: archives, revisions, target } = prepared;
      const outstanding = (cut: AcknowledgedBodyCarry) =>
        isUncoveredBodyCarry(heldContext.work, cut.binding, cut);
      const poolRevisions = revisions.filter(
        ({ origin }) =>
          origin.hostId === POOL_HOST_ID &&
          archives.get(origin)?.some(outstanding) === true,
      );
      // Only new outstanding acknowledgements create a new pool obligation.
      if (
        poolProofTarget !== null &&
        poolRevisions.some(
          ({ origin, revision }) =>
            !poolProofRevisions.some(
              (previous) =>
                previous.origin === origin && previous.revision === revision,
            ),
        )
      )
        resetPoolProofWait();
      const poolIds = new Set(
        poolRevisions.flatMap(({ origin }) =>
          (archives.get(origin) ?? [])
            .filter(outstanding)
            .map((cut) => cut.cutId),
        ),
      );
      if (!resumed) {
        const cuts = [...archives.values()].flatMap((archive) =>
          archive.filter(outstanding),
        );
        prepared.proof = proveAcknowledgedArchive(
          artifactId,
          cuts,
          seed,
          records,
        );
        if (prepared.proof !== null) {
          notePositionRetiredSelfDeletions(
            cuts,
            seed.publishedSeq,
            heldContext.work,
          );
        }
      }
      const awaits = [...poolIds].some((id) => !prepared.proof?.cuts.get(id));
      if (
        poolProofTarget !== null &&
        !isSameCarryTarget(poolProofTarget, target)
      )
        resetPoolProofWait();
      if (!awaits) {
        resetPoolProofWait();
        return false;
      }
      if (poolProofExpired) return false;
      poolProofTarget = target;
      poolProofRevisions = poolRevisions;
      poolProofTimer ??= bodyScheduler.schedule(
        HELD_BODY_RESTORE_HOLD_MS,
        () => {
          poolProofTimer = null;
          poolProofExpired = true;
          wakePoolProof?.();
        },
      );
      return true;
    }

    /**
     * The documents the held edits were made in, or placed in since, and a
     * saved version from before all of them. None when the seed's position
     * settles every one of them.
     */
    function heldEdits({
      archives,
      cuts,
      sources,
      seed,
    }: {
      archives: Archives;
      cuts: readonly RendererBodyCutRef[];
      sources: readonly OpenEpicStoreHandle[];
      seed: ArtifactBodyTakeoverSeed;
    }): HeldEdits {
      const acknowledged = [...archives.values()]
        .flat()
        .filter(
          (cut) =>
            isUncoveredBodyCarry(heldContext.work, cut.binding, cut) &&
            !positionCoversAcknowledgement(cut.publishedSeq, seed.publishedSeq),
        );
      if (cuts.length === 0 && acknowledged.length === 0)
        return { sessions: new Set(), since: undefined };
      const held = new Set<string>();
      const add = (docGuid: string | undefined) => {
        if (docGuid !== undefined) held.add(docGuid);
      };
      for (const { source } of acknowledged) add(source.sourceDocGuid);
      for (const cut of cuts) add(cutDocument(cut));
      for (const origin of sources)
        add(origin.getDisplayedBodyTarget?.(artifactId)?.docGuid);
      return {
        sessions: heldLast(heldContext.work.placedDocuments(), held),
        since: heldSince([
          ...acknowledged.map(({ source }) => source.knownSeq),
          ...cuts.map(cutKnownSeq),
        ]),
      };
    }

    /**
     * The wait ends once edits are placed with an answer, when only their
     * coverage is waited for. It goes on where nothing was placed, as they are
     * placed again after another question. Once over, it stays over.
     */
    function settleRecordsWait(
      result: BodyProgressResult,
      { outdated }: SessionRecords,
    ): void {
      const isPlaced = result.kind === "wait" && result.for === "coverage";
      if (isPlaced && outdated !== true) endRecordsWait();
    }

    /**
     * One question for each seed, and another when more edits are held. An
     * answer that nothing arrived says nothing of an edit typed before it.
     */
    function recordsFor(
      reading: BodySeedReading,
      { docGuid, generation }: ArtifactBodyTakeoverSeed,
      { sessions, since }: HeldEdits,
      signal: AbortSignal,
    ): Promise<SessionRecords> {
      const asked = askedDocuments(docGuid, sessions);
      const earlier = reading.records;
      const countsAll =
        earlier?.heldSince === undefined ||
        (since !== undefined && since >= earlier.heldSince);
      if (
        earlier &&
        countsAll &&
        asked.every((session) => earlier.asked.has(session))
      )
        return earlier.answer;
      if (recordsWait?.generation !== generation) {
        // Edits held before a lost connection are held on: the new wait says
        // so before the old one stops saying it.
        const wait = beginRecordsWait(
          artifactId,
          SESSION_RECORDS_WAIT_MS,
          recordsWait?.isHeld() === true,
        );
        endRecordsWait();
        recordsWait = { ...wait, generation };
      }
      const answer = recordsWait.ask(
        docGuid,
        { sessions: asked, since },
        {
          signal,
          abortOnWake: true,
        },
      );
      reading.records = { asked: new Set(asked), heldSince: since, answer };
      // The answer belongs to the attempt that asked. The attempt that replaces
      // it on the same seed asks for itself.
      signal.addEventListener(
        "abort",
        () => {
          if (reading.records?.answer === answer) reading.records = undefined;
        },
        { once: true },
      );
      return answer;
    }

    /**
     * A body holding content the replay schema does not declare can never be
     * proved or placed by this app version. Said at once, instead of waiting
     * for a proof that no later seed with the same content gives. A resumed
     * reading was found readable when it began.
     */
    function undeclaredHeldContent(
      archives: Archives,
      seed: ArtifactBodyTakeoverSeed,
      resumed: boolean,
    ): string | null {
      if (resumed) return null;
      const outstanding = [...archives.values()]
        .flat()
        .filter(
          (cut) =>
            isUncoveredBodyCarry(heldContext.work, cut.binding, cut) &&
            !positionCoversAcknowledgement(cut.publishedSeq, seed.publishedSeq),
        );
      return undeclaredBodyContentIn(artifactId, [
        seed.update,
        ...outstanding.flatMap(({ source }) => replaySourceUpdates(source)),
      ]);
    }

    async function qualifyBodyProgressSeed({
      held,
      target,
      cuts,
      signal,
      isCurrent,
      sources,
      sourcesCurrent,
    }: {
      held: HeldArtifactBody | null;
      target: BodyTarget;
      cuts: readonly RendererBodyCutRef[];
      signal: AbortSignal;
      isCurrent: () => boolean;
      sources: readonly OpenEpicStoreHandle[];
      sourcesCurrent: () => boolean;
    }): Promise<
      | {
          readonly kind: "ready";
          readonly seed: ArtifactBodyTakeoverSeed | null;
          readonly archives: Archives;
          readonly proof: AcknowledgedArchiveProof | null;
          readonly records: SessionRecords;
          readonly isFresh: () => boolean;
        }
      | HeldBodyFollow
      | { readonly kind: "wait"; readonly for: "capture" | "proof" }
      | { readonly kind: "unreadable"; readonly content: string }
    > {
      const owedCuts = cuts.length;
      const revisions = sources.map((origin) => ({
        origin,
        revision: origin.readAcknowledgedCarryRevision?.(artifactId),
      }));
      const binding = getBodyWriteBinding();
      if (held === null && revisions.length === 0 && owedCuts === 0)
        return {
          kind: "ready",
          seed: null,
          archives: new Map(),
          proof: null,
          records: NO_SESSION_RECORDS,
          isFresh: isCurrent,
        };
      const reading = (seedRead ??= beginSeedRead());
      const seed = await reading.seed;
      if (seed === null) {
        if (seedRead === reading) seedRead = null;
        return { kind: "wait", for: "proof" };
      }
      const sameArchives = () =>
        sourcesCurrent() &&
        revisions.every(
          ({ origin, revision }) =>
            origin.readAcknowledgedCarryRevision?.(artifactId) === revision,
        );
      const isFresh = () =>
        isCurrent() &&
        (held === null || held.ownsBinding()) &&
        heldContext.getHeldBody() === held &&
        sameArchives() &&
        seedRead === reading &&
        seed.generation === readGeneration() &&
        seed.docGuid === target.docGuid;
      if (!isFresh()) return { kind: "wait", for: "proof" };
      const previous = reading.prepared;
      const resumed =
        previous !== undefined && preparedFor(previous, target, revisions);
      const archives = resumed ? previous.sources : captureArchives(revisions);
      // Nothing to place and nothing to prove: the display takes the seed as
      // served, whatever it holds.
      const following = heldDisplayToFollow(held, archives.size, owedCuts);
      if (following !== null)
        return {
          kind: "follow",
          held: following,
          seed,
          isFresh,
          releasable: () => heldDisplayOwesNothing(following, owedCuts),
          // Nothing is left to settle, so the display takes the seed as served.
          awaitsService: () => false,
        };
      const unreadable = undeclaredHeldContent(archives, seed, resumed);
      if (unreadable !== null)
        return { kind: "unreadable", content: unreadable };
      const byPosition = followByPosition({
        held,
        owedCuts,
        archived: archives,
        seed,
        isFresh,
      });
      if (byPosition !== null) return byPosition;
      const records = await recordsFor(
        reading,
        seed,
        heldEdits({ archives, cuts, sources, seed }),
        signal,
      );
      await notePlacingWhile(isFresh, artifactId, seed.docGuid);
      if (!isFresh()) return { kind: "wait", for: "proof" };
      // Let the destination receive the pool's acknowledged words before
      // placing later typing on them. The bound preserves the replay backstop.
      const prepared = resumed
        ? previous
        : { sources: archives, target, revisions, binding, proof: null };
      const waiting = waitForPoolProof(prepared, seed, records, resumed);
      reading.prepared = prepared;
      if (waiting) return { kind: "wait", for: "proof" };
      return {
        kind: "ready",
        seed,
        archives,
        proof: prepared.proof,
        records: currentAnswer(records, recordsWait),
        isFresh,
      };
    }

    return createBodyProgressDestination({
      readBinding: () =>
        storeApi?.getState().installedArm === "lanes" &&
        sessionEndedReason === null
          ? namedBodies.demandBinding()
          : null,
      readTarget,
      readUnreadable: () => namedBodies.unreadable(artifactId),
      observeNamedRoom: (listener) =>
        namedBodies.observeProgress(artifactId, listener),
      observePlacement(wake) {
        wakePoolProof = () => wake("proof");
        const onAuthorityUpdate = () => {
          seedRead = null;
          recordsWait?.wake();
          wake("proof");
        };
        const subscription = {
          placed: false,
          onAuthorityUpdate,
          onCaptureReady: () => wake("capture"),
          placedDocuments: () => heldContext.work.placedDocuments(),
          onPlacedRefused: (docGuid: string) => {
            heldContext.work.refusePlaced(docGuid, null);
            releaseHeldStaging();
            onAuthorityUpdate();
          },
        };
        bodyProgressDestinations.set(artifactId, subscription);
        let requestedRefusal: string | null = null;
        function retryHeldRefusal(state: OpenEpicState): void {
          const refusal =
            state.artifactRooms.heldRetryByArtifactId?.[artifactId];
          if (refusal === undefined || requestedRefusal === refusal) return;
          const held = heldContext.getHeldBody();
          if (
            sessionEndedReason !== null ||
            state.installedArm !== "lanes" ||
            state.accessLost ||
            state.epicDeleted !== null ||
            state.writeSessionEnded ||
            !mayRetryHeldBody(artifactRecordOf(state, artifactId)) ||
            namedBodies.demandBinding() === null ||
            held === null ||
            !held.ownsBinding() ||
            !held.source.mountedBodyIds?.().includes(artifactId)
          )
            return;
          requestedRefusal = refusal;
          runtime.command({
            kind: "retry-artifact-body",
            payload: { artifactId, refusal },
          });
        }
        // The record as the handoff last saw it: a change wakes it, whether
        // it arrives in the projection or as the record's pin answering.
        let seenRecord =
          storeApi === null
            ? PENDING_ARTIFACT_RECORD
            : artifactRecordOf(storeApi.getState(), artifactId);
        const recordMoved = (state: OpenEpicState): boolean => {
          const record = artifactRecordOf(state, artifactId);
          if (sameArtifactRecord(record, seenRecord)) return false;
          seenRecord = record;
          return true;
        };
        const releaseRecord = holdArtifactRecord(artifactId);
        const unsubscribeRecords = options.artifactRecords?.subscribe(() => {
          const state = storeApi?.getState();
          if (state === undefined) return;
          retryHeldRefusal(state);
          if (recordMoved(state)) onAuthorityUpdate();
        });
        // eslint-disable-next-line complexity -- Distinct authority changes wake the same held handoff.
        const unsubscribe = storeApi?.subscribe((state, previous) => {
          const rooms = state.artifactRooms;
          const oldRooms = previous.artifactRooms;
          retryHeldRefusal(state);
          const recordChanged = recordMoved(state);
          if (state.installedArm !== previous.installedArm) {
            if (
              state.installedArm === "lanes" &&
              heldContext.getHeldBody() !== null
            )
              seedRead = beginSeedRead();
            wake("demand");
          }
          if (
            rooms.bodyGenerationByArtifactId?.[artifactId] !==
              oldRooms.bodyGenerationByArtifactId?.[artifactId] ||
            rooms.bodyPublishedSeqByArtifactId?.[artifactId] !==
              oldRooms.bodyPublishedSeqByArtifactId?.[artifactId] ||
            state.permissionRole !== previous.permissionRole ||
            state.hostTransportStatus !== previous.hostTransportStatus ||
            recordChanged ||
            state.artifacts.byId[artifactId]?.artifactRoomId !==
              previous.artifacts.byId[artifactId]?.artifactRoomId
          )
            onAuthorityUpdate();
          if (
            oldRooms.readOnlyByArtifactId?.[artifactId] === true &&
            rooms.readOnlyByArtifactId?.[artifactId] !== true
          )
            wake("admission");
        });
        const current = storeApi?.getState();
        if (current !== undefined) retryHeldRefusal(current);
        if (heldContext.getHeldBody() !== null) {
          seedRead = beginSeedRead();
        }
        return () => {
          releaseEditorWait?.();
          releaseEditorWait = null;
          resetPoolProofWait();
          wakePoolProof = null;
          releaseHeldStaging();
          inspected = null;
          unsubscribe?.();
          unsubscribeRecords?.();
          releaseRecord();
          void readBodyProgressSeed(artifactId, watch, "release");
          if (bodyProgressDestinations.get(artifactId) === subscription) {
            bodyProgressDestinations.delete(artifactId);
            namedBodies.carryWorkChanged(artifactId);
          }
          // No destination is left here; the next read rebuilds the document.
          if (bodyProgressDestinations.size === 0) carryCutReader.destroy();
          seedRead = null;
          endRecordsWait();
        };
      },
      acquire() {
        const lease = acquireResidentBodyLease(artifactId, "immediate");
        void lease.resident.catch(() => undefined);
        return lease.release;
      },
      // eslint-disable-next-line complexity -- Qualify the exact sources selected for capture before placing them.
      async place(...[target, cuts, signal, onCovered, getOrigin]) {
        const binding = getBodyWriteBinding();
        const isCurrent = () =>
          !signal.aborted &&
          namedBodies.demandBinding() === binding &&
          isSameCarryTarget(readTarget(), target);
        if (!isCurrent()) return { kind: "wait", for: "proof" };
        const held = heldContext.getHeldBody();
        const selectSources = () =>
          selectCarrySources({
            artifactId,
            binding,
            target,
            cuts,
            getOrigin,
            retainedSources: heldContext.readCarrySources(),
            ...(held === null ? {} : { heldSource: held.source }),
          });
        const selected = selectSources();
        if (selected.kind !== "sources") return selected;
        const sources = [...selected.sources.keys()];
        const sourcesCurrent = () => {
          const current = selectSources();
          if (current.kind !== "sources") return false;
          if (current.sources.size !== sources.length) return false;
          let index = 0;
          for (const [origin, groups] of current.sources) {
            const previous = selected.sources.get(origin);
            if (origin !== sources[index++] || previous?.size !== groups.size)
              return false;
            for (const [key, cuts] of groups) {
              const prior = previous.get(key);
              if (
                prior?.length !== cuts.length ||
                cuts.some((cut, i) => cut !== prior[i])
              )
                return false;
            }
          }
          return true;
        };
        const qualified = await qualifyBodyProgressSeed({
          held,
          target,
          cuts,
          signal,
          isCurrent,
          sources,
          sourcesCurrent,
        });
        if (qualified.kind === "follow")
          return followHeldBody(qualified, signal);
        if (qualified.kind !== "ready") return qualified;
        const { seed, archives, proof, records, isFresh } = qualified;
        const readAcknowledged = (origin: OpenEpicStoreHandle) =>
          archives.get(origin);
        if (!isFresh()) return { kind: "wait", for: "proof" };
        const capture = await captureBodyProgress({
          selectedSources: selected.sources,
          readAcknowledged,
          work: heldContext.work,
          artifactId,
          binding,
          target,
          cuts,
          signal,
          onCovered,
          getOrigin,
          retainedSources: heldContext.readCarrySources(),
          ...(held === null ? {} : { heldSource: held.source }),
          retireCoveredSource: (source) =>
            heldContext.retireCoveredSource(source),
          ...(held === null ? {} : { writerOpen: true as const }),
        });
        if (held !== null && seed !== null && proof !== null) {
          const handedOff = await handOffProvedArchive(held, seed, capture);
          if (handedOff !== null) return handedOff;
        }
        // A successor can begin placing while an earlier worker's apply
        // reply is in transit. Resolve custody before translating again.
        while (heldContext.work.pendingApplication !== null)
          await heldContext.work.pendingApplication;
        if (!isFresh()) return { kind: "wait", for: "proof" };
        if (capture.kind !== "captured") return capture;
        if (!capture.isCurrent()) return { kind: "wait", for: "capture" };
        const { settlement } = await placeCaptured(capture);
        const result = await settlement;
        settleRecordsWait(result, records);
        return result;

        /**
         * Follow a held display when every carry source's current work is an
         * acknowledged edit proved by this candidate. The capture pins the
         * cuts it reads while the editor stays open; adoption rechecks whether
         * the display has acquired unacknowledged work. The archives settle
         * after adoption. Unconfirmed work or a blocked manifest falls back
         * to the ordinary carry path, which stages it with the adoption.
         */
        async function handOffProvedArchive(
          heldBody: HeldArtifactBody,
          heldSeed: ArtifactBodyTakeoverSeed,
          capture: BodyProgressResult | ProgressCapture,
        ): Promise<BodyProgressResult | null> {
          const owesNoUnacknowledged = () =>
            heldBody.source.mountedBodyOwesUnacknowledgedWork?.(artifactId) ===
            false;
          if (cuts.length > 0 || !owesNoUnacknowledged()) return null;
          if (!isFresh()) return { kind: "wait", for: "proof" };
          // A wait or stale capture needs a fresh proof or capture. A blocked
          // manifest falls back to the ordinary carry path.
          if (capture.kind === "wait") return capture;
          if (capture.kind !== "captured") return null;
          if (!capture.isCurrent()) return { kind: "wait", for: "capture" };
          // An archive may already have been credited.
          const proved =
            capture.placements.length === 0
              ? "none"
              : provedArchiveSnapshot(capture.placements);
          // The ordinary carry path stages unconfirmed work with the adoption.
          if (proved === null) return null;
          const awaitsService = () =>
            servedCarryGeneration(artifactId, heldSeed.docGuid) !==
            heldSeed.generation;
          const result = await followHeldBody(
            {
              kind: "follow",
              held: heldBody,
              seed: heldSeed,
              isFresh,
              releasable: () =>
                !awaitsService() &&
                capture.isCurrent() &&
                owesNoUnacknowledged(),
              awaitsService,
            },
            signal,
          );
          return result;
        }

        async function placeCaptured(
          capture: ProgressCapture,
        ): Promise<PlacementSettlement> {
          const ownsPlacement = () => isFresh() && capture.isCurrent();
          const adoption: HeldBodyCarryAdoption | null =
            held === null
              ? null
              : {
                  signal,
                  source: held.source,
                  sourceRecord: held.sourceRecord,
                  prefixCuts: capture.prefixCuts,
                  priorCuts: capture.priorCuts,
                  armInput: (editors) => armEditorInput(editors, signal),
                  ownsCut: () =>
                    ownsPlacement() &&
                    held.ownsBinding() &&
                    heldContext.getHeldBody() === held,
                  adopt: (publish, accept) =>
                    heldContext.adoptHeldBody(held, publish, accept),
                };
          if (capture.placements.length === 0) {
            if (adoption !== null && seed !== null) {
              const adoptedClean = await placeHeldBodyCarry(
                artifactId,
                seed,
                [],
                adoption,
              );
              if (adoptedClean.kind !== "accepted")
                return { settlement: adoptedClean };
            }
            if (isCurrent()) capture.covered();
            return { settlement: { kind: "wait", for: "coverage" } };
          }
          const { unreadable, intervals } = inspectCarrySources(
            seed,
            capture.placements.flatMap((carry) =>
              carry.acknowledged !== undefined &&
              archives.has(carry.acknowledged.origin)
                ? []
                : [carry.source],
            ),
          );
          if (unreadable !== null)
            return {
              settlement: { kind: "unreadable", content: unreadable },
            };
          const generation = writableCarryGeneration(
            artifactId,
            target.docGuid,
          );
          // Words still to be written wait for the write admission; a capture
          // of acknowledged words alone settles with a read check.
          if (generation === undefined)
            return (
              creditArchiveByRead(capture) ?? {
                settlement: { kind: "wait", for: "admission" },
              }
            );
          // The body the edits would be placed into, as this window holds it
          // when staging. Recorded so a refusal for undeclared content is
          // reported as that, not as a wait for a proof.
          const residentRead: { unreadable: string | null } = {
            unreadable: null,
          };
          function stage(
            resident: Y.Doc,
            keepCandidate: boolean,
          ): StagedBodyCarries | null {
            residentRead.unreadable = findUndeclaredBodyContent(
              artifactId,
              Y.encodeStateAsUpdate(resident),
            );
            if (residentRead.unreadable !== null) return null;
            const carries = capture.placements;
            const authority = seed === null ? null : seedAuthority(seed.update);
            if (
              records.opening &&
              !recordsWait?.expired() &&
              refusedPlacings.get(artifactId) !== target.docGuid &&
              seed?.publishedSeq === records.heldSince
            ) {
              const checked = tryHeldDeletion(records, carries, () =>
                tryCheckedCarry(resident, carries, authority, keepCandidate),
              );
              if (checked) return checked;
            }
            const certain = records.opening ? withoutNothing(records) : records;
            if (keepCandidate)
              return stageOnKeptCandidate(resident, carries, {
                docGuid: target.docGuid,
                authority,
                records: certain,
              });
            return stageHeldCarryCandidate(artifactId, resident, carries, {
              docGuid: target.docGuid,
              authority,
              keepCandidate,
              intervals,
              records: certain,
            });
          }

          // This candidate cannot be extended after the statement was checked.
          // Use the ordinary unanswered path if the batch splits, is missing
          // any original cut or cannot state its deletions.
          function tryCheckedCarry(
            resident: Y.Doc,
            carries: readonly OpenEpicBodyCarryPlacement[],
            authority: Y.Snapshot | null,
            keepCandidate: boolean,
          ): StagedBodyCarries | null {
            const draft = stageHeldCarryCandidate(
              artifactId,
              resident,
              carries,
              {
                docGuid: target.docGuid,
                authority,
                keepCandidate,
                intervals,
                records,
              },
            );
            if (!draft) return null;
            if (
              draft.update &&
              draft.update.byteLength <= ROOM_JOINED_WRITE_LIMIT_BYTES &&
              draft.unplacedCarries.length === 0 &&
              draft.placedCarries.length === carries.length
            ) {
              const checked = checkedPlacing(
                records,
                target.docGuid,
                carries.map(({ source, authored }) => ({
                  docGuid: source.sourceDocGuid,
                  knownSeq: source.knownSeq,
                  restored: source.restored,
                  update: authored?.readHeld?.()?.update,
                })),
                statePlacing(seed?.publishedSeq, draft.readPlaced),
              );
              if (checked) return { ...draft, checked };
            }
            draft.candidate?.destroy();
            return null;
          }
          const prefix = tryAcknowledgeArchivePrefix(generation, capture);
          if (prefix !== null) return prefix;
          const placed =
            adoption !== null && seed !== null
              ? await placeManagedHeld({
                  seed,
                  adoption,
                  stage,
                  capture,
                })
              : placeUnheld({ generation, stage, ownsPlacement, capture });
          return residentRead.unreadable === null
            ? placed
            : {
                settlement: {
                  kind: "unreadable",
                  content: residentRead.unreadable,
                },
              };
        }

        async function placeManagedHeld({
          seed,
          adoption,
          stage,
          capture,
        }: {
          seed: ArtifactBodyTakeoverSeed;
          adoption: HeldBodyCarryAdoption;
          stage: (
            resident: Y.Doc,
            keepCandidate: boolean,
          ) => StagedBodyCarries | null;
          capture: ProgressCapture;
        }): Promise<PlacementSettlement> {
          const result = await placeHeldBodyCarry(
            artifactId,
            seed,
            capture.placements,
            {
              ...adoption,
              managed: {
                stage,
                keeps: (candidate) => keptStaging?.candidate === candidate,
                extend: (tail, staged) =>
                  extendKeptStaging(
                    tail,
                    { staged, capture },
                    { source: adoption.source, seed },
                  ),
                commit: (request, staged) => {
                  if (keptStaging?.candidate === staged.candidate)
                    keptStaging = null;
                  return dispatchBodyProgressCarry(
                    request,
                    staged,
                    isCurrent,
                    capture.covered,
                  );
                },
              },
            },
          );
          if (result.kind === "accepted")
            return {
              settlement: result.settlement ?? { kind: "wait", for: "proof" },
            };
          return {
            settlement: capture.isCurrent()
              ? result
              : waitAfterRefusedAdoption(capture),
          };
        }

        /** A key that landed first is in the next capture, not in a new seed. */
        function waitAfterRefusedAdoption(
          capture: ProgressCapture,
        ): BodyProgressResult {
          return {
            kind: "wait",
            for: isFresh() && !capture.isCurrent() ? "capture" : "proof",
          };
        }

        function tryAcknowledgeArchivePrefix(
          generation: number,
          capture: ProgressCapture,
        ): PlacementSettlement | null {
          if (proof === null) return null;
          const covered = capture.placements.filter(
            ({ acknowledged }) =>
              acknowledged !== undefined && proof.cuts.get(acknowledged.cutId),
          );
          if (covered.length === 0) return null;
          const { seedSnapshot } = proof;
          // A later write can only prove its own bytes. Settle the prefix
          // from the frozen authority seed before submitting any suffix.
          let credited = false;
          const settlement = dispatchBodyProgressCarry(
            {
              artifactId,
              binding,
              target,
              docGuid: target.docGuid,
              generation,
              update: null,
              seedSnapshot,
            },
            {
              seedSnapshot,
              update: null,
              placedCarries: covered,
              unplacedCarries: [],
            },
            () => isFresh() && capture.isCurrent(),
            () => {
              credited = true;
              capture.covered();
              if (isCurrent())
                bodyProgressDestinations.get(artifactId)?.onCaptureReady();
            },
          ).then((result): BodyProgressResult =>
            credited ? { kind: "wait", for: "capture" } : result,
          );
          return { settlement };
        }

        /**
         * Settles a capture made only of acknowledged words, every one proved
         * against this candidate's seed, on a successor that admits no write:
         * read-only, or not yet writable. Null when any placement is not
         * acknowledged: those words still need a writable successor, and the
         * whole capture waits for the write admission as before.
         *
         * Nothing is written or sent. The worker answers whether the
         * successor's covered copy, served at this generation and document,
         * is still the proved seed (`admission: "read"`). The credit is
         * given only if, after that answer, this candidate is still fresh
         * (binding, target, seed read, generation and document), the room
         * still serves that generation, not reconnecting, and the capture is
         * still current, so no acknowledgement has landed since it was taken.
         * A cut the seed does not hold is never proved here, so never
         * retired.
         */
        function creditArchiveByRead(
          capture: ProgressCapture,
        ): PlacementSettlement | null {
          const proved = provedArchiveSnapshot(capture.placements);
          if (proved === null) return null;
          const generation = servedCarryGeneration(artifactId, target.docGuid);
          const ownsCredit = () =>
            generation !== undefined &&
            seed?.generation === generation &&
            isFresh() &&
            capture.isCurrent() &&
            servedCarryGeneration(artifactId, target.docGuid) === generation;
          if (generation === undefined || !ownsCredit())
            return {
              settlement: {
                kind: "wait",
                for: capture.isCurrent() ? "proof" : "capture",
              },
            };
          return {
            settlement: settleArchiveByRead({
              request: {
                artifactId,
                binding,
                target,
                docGuid: target.docGuid,
                generation,
                update: null,
                seedSnapshot: proved,
                admission: "read",
              },
              placements: capture.placements,
              ownsCredit,
              capture,
            }),
          };
        }

        function provedArchiveSnapshot(
          placements: readonly OpenEpicBodyCarryPlacement[],
        ): Uint8Array | null {
          return proof !== null &&
            placements.length > 0 &&
            placements.every(
              ({ acknowledged }) =>
                acknowledged !== undefined &&
                proof.cuts.get(acknowledged.cutId),
            )
            ? proof.seedSnapshot
            : null;
        }

        async function settleArchiveByRead({
          request,
          placements,
          ownsCredit,
          capture,
        }: {
          readonly request: RuntimeWorkerCallRequest<"body/accept-carry">;
          readonly placements: readonly OpenEpicBodyCarryPlacement[];
          readonly ownsCredit: () => boolean;
          readonly capture: ProgressCapture;
        }): Promise<BodyProgressResult> {
          const answer = await callOrNullOnTeardown(() =>
            runtime.port.call("body/accept-carry", request, NO_TRANSFER),
          ).catch((cause: unknown) => {
            appLogger.error(
              "[open-epic] could not check acknowledged words against the served copy",
              { artifactId },
              cause,
            );
            return null;
          });
          if (answer?.covered !== true || !ownsCredit())
            return {
              kind: "wait",
              for: capture.isCurrent() ? "proof" : "capture",
            };
          for (const carry of placements) carry.covered();
          capture.covered();
          if (isCurrent())
            bodyProgressDestinations.get(artifactId)?.onCaptureReady();
          return { kind: "wait", for: "capture" };
        }

        // eslint-disable-next-line complexity -- Preserve native dependencies while staging a retry.
        function placeUnheld({
          generation,
          stage,
          ownsPlacement,
          capture,
        }: {
          generation: number;
          stage: (
            resident: Y.Doc,
            keepCandidate: boolean,
          ) => StagedBodyCarries | null;
          ownsPlacement: () => boolean;
          capture: ProgressCapture;
        }): PlacementSettlement {
          const resident = bodyDocs.fragment(artifactId, artifactId)?.doc;
          if (resident === null || resident === undefined)
            return { settlement: { kind: "wait", for: "proof" } };
          const placed = stage(resident, false);
          if (placed === null)
            return { settlement: { kind: "wait", for: "proof" } };
          if (placed.placedCarries.length === 0)
            return { settlement: { kind: "unplaced" } };
          const staged = placed;
          if (!ownsPlacement())
            return { settlement: { kind: "wait", for: "capture" } };
          if (
            writableCarryGeneration(artifactId, target.docGuid) !== generation
          )
            return { settlement: { kind: "wait", for: "proof" } };
          const placing =
            staged.update === null
              ? undefined
              : (staged.checked ??
                statePlacing(seed?.publishedSeq, staged.readPlaced));
          const request = {
            artifactId,
            binding,
            target,
            docGuid: target.docGuid,
            generation,
            update: staged.update,
            ...(staged.parts === undefined ? {} : { parts: staged.parts }),
            seedSnapshot: staged.seedSnapshot,
            ...(placing === undefined
              ? {}
              : {
                  placed: placing,
                  ...statePlacedThrough(seed?.publishedSeq, staged),
                }),
          };
          return {
            settlement:
              staged.update === null
                ? dispatchBodyProgressCarry(
                    request,
                    staged,
                    isCurrent,
                    capture.covered,
                  )
                : applyUnheld(staged.update),
          };

          async function applyUnheld(
            update: Uint8Array,
          ): Promise<BodyProgressResult> {
            const pending = Promise.withResolvers<void>();
            pendingBodyApplications.add(pending.promise);
            heldContext.work.pendingApplication = pending.promise;
            try {
              const receipts = staged.attempt?.note();
              const written = receipts?.pending();
              if (written) {
                await written;
                if (
                  !receipts?.current() ||
                  !ownsPlacement() ||
                  !isCurrent() ||
                  writableCarryGeneration(artifactId, target.docGuid) !==
                    generation
                )
                  return { kind: "wait", for: "proof" };
              }
              const applied = await callOrNullOnTeardown(() =>
                runtime.port.call(
                  "body/accept-carry",
                  { ...request, update, admission: "apply" },
                  NO_TRANSFER,
                ),
              );
              if (applied?.admitted !== true)
                return { kind: "wait", for: "proof" };
              staged.attempt?.offered();
            } finally {
              pendingBodyApplications.delete(pending.promise);
              heldContext.work.pendingApplication = null;
              pending.resolve();
            }
            if (
              !isCurrent() ||
              writableCarryGeneration(artifactId, target.docGuid) !== generation
            )
              return { kind: "wait", for: "proof" };
            // Already-integrated bytes need not produce a worker doc-in event.
            bodyDocs.applyRemote(artifactId, update);
            return dispatchBodyProgressCarry(
              { ...request, admission: "coverage", update },
              staged,
              isCurrent,
              capture.covered,
            );
          }
        }
      },
    });
  }

  async function readBodyProgressSeed(
    artifactId: string,
    watch: object,
    cursor: null | "release",
  ): Promise<ArtifactBodyTakeoverSeed | null> {
    try {
      return await readOwnedTakeoverSeed(artifactId, cursor, watch);
    } catch (cause: unknown) {
      appLogger.error(
        "[open-epic] could not read a body progress seed",
        { artifactId },
        cause,
      );
      return null;
    }
  }

  async function readOwnedTakeoverSeed(
    artifactId: string,
    cursor: number | null | "release",
    owner: object,
  ): Promise<ArtifactBodyTakeoverSeed | null> {
    if (cursor === "release") {
      if (takeoverWatchOwners.get(artifactId) !== owner) return null;
      takeoverWatchOwners.delete(artifactId);
    } else {
      takeoverWatchOwners.set(artifactId, owner);
    }
    const answer = await callOrNullOnTeardown(() =>
      runtime.port.call(
        "body/takeover-seed",
        { artifactId, cursor },
        NO_TRANSFER,
      ),
    );
    return answer?.seed ?? null;
  }

  /**
   * What the server says `docGuid`, the document it serves now, took in of the
   * documents in `sessions`. Nothing when it does not say so in time, and then
   * every held edit is placed again.
   */
  const recordsHeldCounts = new Map<string, number>();
  const activeRecordsWaits = new Set<RecordsWait>();

  function setRecordsHeld(artifactId: string, held: boolean): void {
    const before = recordsHeldCounts.get(artifactId) ?? 0;
    const next = held ? before + 1 : Math.max(0, before - 1);
    if (next === 0) recordsHeldCounts.delete(artifactId);
    else recordsHeldCounts.set(artifactId, next);
    if (before > 0 === next > 0) return;
    storeApi?.setState((state) => {
      const current = state.heldForRecordsByArtifactId;
      if (next > 0) {
        if (current[artifactId] === true) return state;
        return {
          heldForRecordsByArtifactId: { ...current, [artifactId]: true },
        };
      }
      if (current[artifactId] !== true) return state;
      const updated = { ...current };
      delete updated[artifactId];
      return { heldForRecordsByArtifactId: updated };
    });
  }

  async function askSessionRecords(
    artifactId: string,
    docGuid: string,
    sessions: readonly string[],
    since: number | undefined,
  ): Promise<{
    readonly records: SessionRecords;
    readonly askAgain: boolean;
  }> {
    const answer = await callOrNullOnTeardown(() =>
      runtime.port.call(
        "body/session-records",
        {
          artifactId,
          docGuid,
          sessions,
          ...(since === undefined ? {} : { heldSince: since }),
        },
        NO_TRANSFER,
      ),
    ).catch((cause: unknown) => {
      appLogger.error(
        "[open-epic] could not ask which held edits arrived",
        { artifactId },
        cause,
      );
      return null;
    });
    if (answer?.unreadableEntry === true) {
      appLogger.warn(
        "[open-epic] session records answer carried an unreadable entry",
        { artifactId },
      );
    }
    if (answer?.missingAsked === true) {
      appLogger.warn(
        "[open-epic] session records answer omitted an asked document",
        { artifactId },
      );
    }
    return {
      records: readSessionRecords(
        answer?.records ?? [],
        answer?.opening?.docGuid === docGuid ? since : undefined,
        answer?.opening,
      ),
      askAgain: answer?.askAgain === true,
    };
  }

  /**
   * One wait for the server's word on held edits. When someone changes the
   * document before the answer, the server is asked again: `outdatedRecords`
   * says why the answer is not enough then. It is also asked again when it
   * could read none of its records and says that this may help. An answer that
   * names any record is used at once: waiting on could only make it outdated.
   * The wait runs on over all of these questions, so that others who keep
   * typing cannot put off the held edits for good.
   */
  interface RecordsWait {
    /** The answer, or what earlier ones named once the wait is over. */
    readonly ask: (
      docGuid: string,
      held: HeldEdits,
      askOptions: {
        readonly signal?: AbortSignal;
        readonly abortOnWake?: boolean;
      } | null,
    ) => Promise<SessionRecords>;
    /** Ends any active ask-again pause early so the next question goes now. */
    readonly wake: () => void;
    /**
     * Whether edits are held because a server could not read its records. A
     * lost connection cuts a question off and leaves them held.
     */
    readonly isHeld: () => boolean;
    readonly expired: () => boolean;
    readonly cancel: () => void;
  }

  function currentAnswer(
    records: SessionRecords,
    wait: RecordsWait | null | undefined,
  ): SessionRecords {
    return records.opening && wait?.expired()
      ? withoutNothing(records)
      : records;
  }

  function beginRecordsWait(
    artifactId: string,
    waitMs: number,
    heldAlready: boolean,
  ): RecordsWait {
    let latest = NO_SESSION_RECORDS;
    let ended = false;
    let cancelled = false;
    let held = false;
    let questions = 0;
    const { promise: end, resolve } = Promise.withResolvers<SessionRecords>();
    let timer: RuntimeTimer | null = null;
    let pauseTimer: RuntimeTimer | null = null;
    let wakePause: ((reason: "timer" | "wake" | "stop") => void) | null = null;

    const setHeld = (next: boolean): void => {
      if (held === next) return;
      held = next;
      setRecordsHeld(artifactId, next);
    };

    const stopPause = (reason: "wake" | "stop"): void => {
      pauseTimer?.cancel();
      pauseTimer = null;
      const finish = wakePause;
      wakePause = null;
      finish?.(reason);
    };

    const onClockEnd = (): void => {
      ended = true;
      // With no question open nothing is placed now: the edits stay held until
      // the next one.
      if (questions > 0) setHeld(false);
      stopPause("stop");
      resolve(outdatedRecords(latest));
    };

    const isClosed = (): boolean => cancelled || ended;

    const pauseBeforeAskAgain = (): Promise<"timer" | "wake" | "stop"> => {
      const pause = Promise.withResolvers<"timer" | "wake" | "stop">();
      wakePause = pause.resolve;
      pauseTimer = bodyScheduler.schedule(SESSION_RECORDS_ASK_AGAIN_MS, () => {
        pauseTimer = null;
        const finish = wakePause;
        wakePause = null;
        finish?.("timer");
      });
      // No pause outlasts the wait it belongs to.
      return Promise.race([pause.promise, end.then(() => "stop" as const)]);
    };

    const askRound = async (
      docGuid: string,
      asked: readonly string[],
      since: number | undefined,
      {
        signal,
        abortOnWake,
      }: { signal: AbortSignal | undefined; abortOnWake: boolean },
    ): Promise<SessionRecords | "again"> => {
      if (isClosed()) return end;
      if (signal?.aborted) return NO_SESSION_RECORDS;
      const settled = await Promise.race([
        end.then((records) => ({ kind: "ended" as const, records })),
        askSessionRecords(artifactId, docGuid, asked, since).then((answer) => ({
          kind: "answered" as const,
          answer,
        })),
      ]);
      if (settled.kind === "ended") return settled.records;
      // An attempt that was replaced leaves nothing behind for the next one.
      if (signal?.aborted) return NO_SESSION_RECORDS;
      const { records, askAgain } = settled.answer;
      if (records.size > 0) latest = records;
      if (!askAgain || records.size > 0) {
        setHeld(false);
        return records;
      }
      if (isClosed()) return end;
      setHeld(true);
      const reason = await pauseBeforeAskAgain();
      if (isClosed()) return end;
      if (signal?.aborted) return NO_SESSION_RECORDS;
      if (reason === "wake" && abortOnWake) return NO_SESSION_RECORDS;
      return "again";
    };

    const wait: RecordsWait = {
      ask: async (docGuid, { sessions, since }, askOptions) => {
        const asked = askedDocuments(docGuid, sessions);
        // With nothing held there is nothing to ask, and nothing waits.
        if (asked.length === 0) {
          setHeld(false);
          return NO_SESSION_RECORDS;
        }
        if (isClosed()) {
          setHeld(false);
          return end;
        }
        timer ??= bodyScheduler.schedule(waitMs, onClockEnd);
        const signal = askOptions?.signal;
        const abortOnWake = askOptions?.abortOnWake === true;
        const onAbort = (): void => stopPause("stop");
        signal?.addEventListener("abort", onAbort, { once: true });
        questions += 1;
        try {
          for (;;) {
            const round = await askRound(docGuid, asked, since, {
              signal,
              abortOnWake,
            });
            if (round !== "again") return round;
          }
        } finally {
          questions -= 1;
          signal?.removeEventListener("abort", onAbort);
        }
      },
      wake: () => stopPause("wake"),
      isHeld: () => held,
      expired: () => ended,
      cancel: () => {
        if (cancelled) return;
        cancelled = true;
        activeRecordsWaits.delete(wait);
        timer?.cancel();
        timer = null;
        setHeld(false);
        stopPause("stop");
        if (!ended) resolve(NO_SESSION_RECORDS);
      },
    };
    activeRecordsWaits.add(wait);
    if (heldAlready) setHeld(true);
    return wait;
  }

  interface RecordsQuestion {
    readonly artifactId: string;
    readonly docGuid: string;
    readonly held: HeldEdits;
  }

  /**
   * What arrived of the `held` edits, asked until nobody changed the document
   * before the answer, or `waitMs` are over. `note` runs before each
   * answer is used.
   */
  async function readSettledRecords(
    { artifactId, docGuid, held }: RecordsQuestion,
    waitMs: number,
    note: () => Promise<void> | null,
    signal: AbortSignal | undefined,
  ): Promise<SessionRecords> {
    const wait = beginRecordsWait(artifactId, waitMs, false);
    const stopProgress = namedBodies.observeProgress(artifactId, () =>
      wait.wake(),
    );
    try {
      for (;;) {
        const counted = namedBodies.changes(artifactId);
        const records = await wait.ask(
          docGuid,
          held,
          signal === undefined ? null : { signal },
        );
        if (signal?.aborted) return NO_SESSION_RECORDS;
        const noted = note();
        if (noted !== null) await noted;
        if (records.opening && wait.expired()) return withoutNothing(records);
        if (
          records.outdated === true ||
          namedBodies.changes(artifactId) === counted
        )
          return records;
      }
    } finally {
      stopProgress();
      wait.cancel();
    }
  }

  const documentArrivals = createDocumentArrivals((artifactId, cause) => {
    appLogger.error(
      "[open-epic] a wait for an arriving document failed",
      { artifactId },
      cause,
    );
  });
  /**
   * The last question asked for each document: whether it has its answer, and
   * whether the document it was asked for is still on its way to install or
   * has already reached install.
   */
  const openings = new Map<
    string,
    {
      answered: boolean;
      stillOpening: () => boolean;
      installed: () => boolean;
    }
  >();
  /** When the restore that runs for a document gives its edits up again. */
  const restoreEnds = new Map<string, { readonly at: number }>();
  /**
   * Answers about a document that came after their question's edits were
   * withdrawn again.
   */
  const lateRecords = new Map<
    string,
    { records: SessionRecords; changes: number }
  >();

  /** Notes a placing in `docGuid`. Null when there is nothing to wait for. */
  function noteWithin(
    artifactId: string,
    docGuid: string,
    waitMs: number,
  ): Promise<void> | null {
    return notePlacing?.(artifactId, docGuid, Math.max(0, waitMs)) ?? null;
  }

  /** What arrived of the held edits a document is about to be installed with. */
  async function readOpeningRecords(
    question: RecordsQuestion,
    state: {
      readonly stillOpening: () => boolean;
      readonly installed: () => boolean;
    },
  ): Promise<SessionRecords> {
    const { artifactId, docGuid } = question;
    const opening = { answered: false, ...state };
    openings.set(artifactId, opening);
    const late = lateRecords.get(docGuid);
    if (late !== undefined) {
      lateRecords.delete(docGuid);
      opening.answered = true;
      // The body takes no typing now, so it does not wait for another answer,
      // nor for the device, which had its time while the body was open.
      await noteWithin(artifactId, docGuid, 0);
      return namedBodies.changes(artifactId) === late.changes
        ? late.records
        : outdatedRecords(late.records);
    }
    // The person types on in a document they see. Where there is none yet, one
    // limit covers the answer and the note: what earlier sessions left of it.
    const isShown = namedBodies.displayed(artifactId) !== null;
    const now = bodyClock.monotonicNow();
    const end = Math.min(
      now + HELD_BODY_RESTORE_HOLD_MS,
      restoreEnds.get(artifactId)?.at ?? Infinity,
    );
    const records = await readSettledRecords(
      question,
      isShown ? SESSION_RECORDS_WAIT_MS : Math.max(0, end - now),
      () =>
        noteWithin(
          artifactId,
          docGuid,
          isShown ? HELD_BODY_RESTORE_HOLD_MS : end - bodyClock.monotonicNow(),
        ),
      undefined,
    );
    opening.answered = records.outdated !== true;
    return records;
  }

  /** The document the person can type in, once there is one. */
  async function shownBody(artifactId: string): Promise<BodyTarget> {
    for (;;) {
      const target = namedBodies.target(artifactId);
      if (target !== null) return target;
      const { promise, resolve } = Promise.withResolvers<void>();
      const stop = namedBodies.observeProgress(artifactId, resolve);
      await promise;
      stop();
    }
  }

  async function readLateBodyRecords(
    artifactId: string,
    edits: readonly RestoredRendererEdit[],
    session: "asked" | "not-asked",
  ): Promise<boolean> {
    if (session === "asked" && openings.get(artifactId)?.answered !== false)
      return false;
    let end: number | null = null;
    const sessions = edits.flatMap(({ source, placedIn }) => [
      source.docGuid,
      ...(placedIn ?? []),
    ]);
    for (;;) {
      const target = await shownBody(artifactId);
      // Counted from here: the document itself can take long to come.
      end ??=
        bodyClock.monotonicNow() +
        SESSION_RECORDS_WAIT_MS -
        HELD_BODY_RESTORE_HOLD_MS;
      const { docGuid } = target;
      const targetGone = new AbortController();
      const stopTargetWatch = namedBodies.observeProgress(artifactId, () => {
        if (namedBodies.target(artifactId) !== target) targetGone.abort();
      });
      const records = await readSettledRecords(
        { artifactId, docGuid, held: { sessions, since: undefined } },
        Math.max(0, end - bodyClock.monotonicNow()),
        () => noteWithin(artifactId, docGuid, HELD_BODY_RESTORE_HOLD_MS),
        targetGone.signal,
      ).finally(stopTargetWatch);
      // A lost connection cuts the answer off, so the document that is shown
      // after it is asked about again.
      if (
        targetGone.signal.aborted ||
        namedBodies.target(artifactId) !== target
      )
        continue;
      const changes = namedBodies.changes(artifactId);
      lateRecords.set(docGuid, { records, changes });
      return true;
    }
  }

  /**
   * What each write of a carry too large for one states, but the last, whose
   * statement is the carry's own. The body's queue joins the parts into
   * writes under its limit; each of those states what the parts up to its
   * end place.
   */
  function statePlacedThrough(
    onPublishedSeq: number | undefined,
    { update, parts, readPlacedThrough }: StagedBodyCarries,
  ): Pick<RuntimeWorkerCallRequest<"body/accept-carry">, "placedThrough"> {
    if (
      update === null ||
      update.byteLength <= ROOM_JOINED_WRITE_LIMIT_BYTES ||
      parts === undefined ||
      readPlacedThrough === undefined
    )
      return {};
    const placedThrough: NonNullable<
      RuntimeWorkerCallRequest<"body/accept-carry">["placedThrough"]
    >[number][] = [];
    let next = joinedWrite(parts, 0).count;
    while (next < parts.length) {
      const part = next - 1;
      const placed = statePlacing(onPublishedSeq, () =>
        readPlacedThrough(part),
      );
      if (placed !== undefined) placedThrough.push({ part, placed });
      next += joinedWrite(parts, next).count;
    }
    return placedThrough.length === 0 ? {} : { placedThrough };
  }

  /**
   * Lets held edits go as the writes that hold them are answered, not only
   * when the whole carry is. A document that ends in the middle of a train is
   * rebuilt from what was saved, and an edit in an answered write must not be
   * placed in it again. An edit goes once every part up to its last is
   * answered and no earlier edit of its document still waits: letting a later
   * one go first would let the earlier one go with it.
   */
  function releaseAnsweredCarries(
    request: RuntimeWorkerCallRequest<"body/accept-carry">,
    staged: StagedBodyCarries,
    isCurrent: () => boolean,
  ) {
    const { artifactId, binding, target, docGuid, generation, seedSnapshot } =
      request;
    const { parts } = request;
    const { lastPartOf } = staged;
    const released = new Set<OpenEpicBodyCarryPlacement>();
    const answered = new Set<number>();
    const release = () => {
      let through = -1;
      while (answered.has(through + 1)) through += 1;
      if (
        through < 0 ||
        !isCurrent() ||
        writableCarryGeneration(artifactId, docGuid) !== generation
      )
        return;
      const waits = (carry: OpenEpicBodyCarryPlacement) => {
        const last = lastPartOf?.(carry);
        return last === undefined || last > through;
      };
      const earliest = new Map<string, number>();
      for (const carry of [
        ...staged.placedCarries,
        ...staged.unplacedCarries,
      ]) {
        if (released.has(carry) || !waits(carry)) continue;
        const { sourceDocGuid, includedLocalSequence } = carry.source;
        earliest.set(
          sourceDocGuid,
          Math.min(
            includedLocalSequence,
            earliest.get(sourceDocGuid) ?? Number.POSITIVE_INFINITY,
          ),
        );
      }
      for (const carry of staged.placedCarries) {
        const { sourceDocGuid, includedLocalSequence } = carry.source;
        if (
          released.has(carry) ||
          waits(carry) ||
          includedLocalSequence >=
            (earliest.get(sourceDocGuid) ?? Number.POSITIVE_INFINITY)
        )
          continue;
        released.add(carry);
        carry.covered();
      }
    };
    return {
      released,
      /** After the carry went to the body: the last part's answer is the carry's. */
      watch: () => {
        if (parts === undefined || lastPartOf === undefined) return;
        for (const [index, update] of parts.slice(0, -1).entries())
          void callOrNullOnTeardown(() =>
            runtime.port.call(
              "body/accept-carry",
              {
                artifactId,
                binding,
                target,
                docGuid,
                generation,
                seedSnapshot,
                admission: "coverage",
                update,
              },
              NO_TRANSFER,
            ),
          )
            .then((answer) => {
              if (answer?.covered !== true) return;
              answered.add(index);
              release();
            })
            .catch((cause: unknown) => {
              // The whole carry's answer still lets its edits go.
              appLogger.error(
                "[open-epic] could not follow a carried write's answer",
                { artifactId },
                cause,
              );
            });
      },
    };
  }

  async function dispatchBodyProgressCarry(
    request: RuntimeWorkerCallRequest<"body/accept-carry">,
    staged: StagedBodyCarries,
    isCurrent: () => boolean,
    onCovered: () => void,
  ): Promise<BodyProgressResult> {
    const answeredWrites = releaseAnsweredCarries(request, staged, isCurrent);
    const answer = await callOrNullOnTeardown(() => {
      const placement = bodyProgressDestinations.get(request.artifactId);
      if (placement !== undefined) placement.placed = true;
      if (request.admission === "commit") staged.attempt?.offered();
      const call = runtime.port.call("body/accept-carry", request, NO_TRANSFER);
      if (request.admission !== undefined) answeredWrites.watch();
      return call;
    }).catch((cause: unknown) => {
      appLogger.error(
        "[open-epic] carried artifact edits remain pending",
        { artifactId: request.artifactId },
        cause,
      );
      return null;
    });
    const covered =
      answer?.covered === true &&
      isCurrent() &&
      writableCarryGeneration(request.artifactId, request.docGuid) ===
        request.generation;
    if (covered) {
      if (request.admission === undefined) staged.attempt?.offered();
      for (const carry of staged.placedCarries)
        if (!answeredWrites.released.has(carry)) carry.covered();
      onCovered();
      if (staged.unplacedCarries.length > 0) {
        // A covered worker-only cut retires no renderer ref. Recapture the
        // remaining cuts even when the placement wrote no bytes to echo.
        bodyProgressDestinations.get(request.artifactId)?.onCaptureReady();
        return { kind: "wait", for: "capture" };
      }
    }
    return {
      kind: "wait",
      for: covered ? "coverage" : "proof",
    };
  }

  function writableCarryGeneration(
    artifactId: string,
    docGuid: string,
  ): number | undefined {
    return storeApi?.getState().artifactRooms.readOnlyByArtifactId?.[
      artifactId
    ] === true
      ? undefined
      : servedCarryGeneration(artifactId, docGuid);
  }

  /**
   * The generation the room serves `docGuid` at, read-only or not: what a
   * credit that writes nothing needs (`creditArchiveByRead`). Undefined while
   * the room serves another document or is reconnecting.
   */
  function servedCarryGeneration(
    artifactId: string,
    docGuid: string,
  ): number | undefined {
    const rooms = storeApi?.getState().artifactRooms;
    if (
      rooms?.docGuidByArtifactId?.[artifactId] !== docGuid ||
      rooms.reconnectingByArtifactId?.[artifactId] === true
    ) {
      return undefined;
    }
    return rooms.bodyGenerationByArtifactId?.[artifactId];
  }

  function isSameCarryTarget(
    target: BodyTarget | null,
    expected: BodyTarget,
  ): boolean {
    return (
      target?.attachment === expected.attachment &&
      target.docGuid === expected.docGuid &&
      target.hold === expected.hold
    );
  }

  function reportBodyUpdateFailure(docKey: string, cause: unknown): void {
    if (cause instanceof BridgeDisposedError) return;
    appLogger.error(
      "[open-epic] body update refused by the runtime worker",
      { docKey },
      cause,
    );
  }

  /**
   * On the lanes arm the named bodies keep every typed edit for the device
   * copy until a server confirms it. No key press is known to reach a branch
   * that leaves them out. This line is how an installed round shows one that
   * does; it changes nothing about how the edit is sent.
   */
  function reportBodyEditWithoutDeviceCopy(
    docKey: string,
    reason: "no-display" | "refused" | "no-basis",
  ): void {
    // The error is only for its stack, which says how the edit got here.
    appLogger.error(
      "[open-epic] typed body edit has no device copy",
      { docKey, reason },
      new Error(`typed body edit has no device copy: ${reason}`),
    );
  }

  function dispatchBodyUpdate(
    docKey: string,
    update: Uint8Array,
    basis: RendererBodyBasis | undefined,
  ): void {
    // A lane-level transport refusal does NOT reach this caller as loss.
    // The worker first applies the update to its tier; that tier marks the
    // room dirty and either sends or queues the bytes, then answers `sent`
    // because it accepted ownership. That is the lane-arm proof the old
    // "next cycle regardless" comment was missing.
    //
    // `dropped` is different: the worker held no replica, so main's live doc
    // is the only proven holder. A non-teardown handler rejection is the
    // same ownership fact with no parsed outcome. While the dispatch still
    // belongs to this resident doc lineage, both latch it into `isDirty`
    // until its full state crosses on demote or an authoritative replacement
    // retires it. The edit remains visually successful; state and the log
    // make the recovery obligation observable without turning typing into a
    // rejected user action.
    const docGuid = bodyDocs.docGuid(docKey);
    const localSequence = nextBodyLocalSequence++;
    bodySequenceByDocKey.set(docKey, localSequence);
    // The edit is already in main's live doc, so it counts as new unsynced
    // work immediately.
    storeApi?.setState((state) => ({
      localBodyEditRevision: state.localBodyEditRevision + 1,
    }));
    const target = namedBodies.displayed(docKey);
    if (target !== null) {
      const remembered = namedBodies.sendEdit(
        docKey,
        { source: target, sequence: localSequence, update },
        basis,
      );
      if (!remembered) reportBodyEditWithoutDeviceCopy(docKey, "refused");
      else if (basis === undefined)
        reportBodyEditWithoutDeviceCopy(docKey, "no-basis");
      return;
    }
    if (storeApi?.getState().installedArm === "lanes")
      reportBodyEditWithoutDeviceCopy(docKey, "no-display");
    const dispatchedGeneration = bodyDocGenerationForDispatch(docKey);
    // Latched BEFORE the call, synchronously - see
    // `pendingBodyUpdateCallCountByGeneration`'s own doc for the window
    // this closes. Cleared in `finally` regardless of outcome: by settle
    // time ownership has resolved one way or the other, through the paths
    // below.
    notePendingBodyUpdate(dispatchedGeneration);
    publishDirtyState();
    const pending = runtime.port
      .call(
        "body/update",
        {
          docKey,
          docGuid,
          localSequence,
          update,
        },
        NO_TRANSFER,
      )
      .then((answer) => {
        if (answer.outcome.kind !== "dropped") return;
        markBodyUpdateRefused(docKey, dispatchedGeneration);
        reportBodyUpdateFailure(docKey, new Error(answer.outcome.reason));
      })
      .catch((cause: unknown) => {
        // Teardown, not a failure: the session is going away and this edit
        // is already in main's live doc. Narrowed on the error type so a
        // real fault is still reported rather than being swallowed as "the
        // session closed".
        if (cause instanceof BridgeDisposedError) return;
        markBodyUpdateRefused(docKey, dispatchedGeneration);
        // LOGGED, not rethrown. Rethrowing from inside a `.catch` returns a
        // freshly rejected promise, and this chain is `void`ed - so the
        // rethrow did not reach the console the comment above promised, it
        // became an unhandled rejection. In this app it does not even
        // surface: `vitest.config.ts` ignores them under test and a
        // process-level handler swallows them at runtime. And because this
        // fires on EVERY local Yjs update, one broken worker handler
        // produced one per edit for as long as the person kept typing.
        reportBodyUpdateFailure(docKey, cause);
      })
      .finally(() => {
        pendingBodyDispatches.delete(pending);
        clearPendingBodyUpdate(dispatchedGeneration);
      });
    pendingBodyDispatches.set(pending, docKey);
  }

  const bodyDocs = createMainThreadBodyDocStore({
    onResidencyChange: () => {
      // Residency is a MAIN-THREAD fact and nothing else publishes it.
      // Availability comes from the projection and says the room is `ready`;
      // this says the fragment exists. Without the bump an editor that
      // re-rendered on availability alone would read `null` at `ready` and
      // never look again.
      storeApi?.setState((state) => ({
        bodyResidencyVersion: state.bodyResidencyVersion + 1,
      }));
    },
    onDocRetired: (docKey) => {
      // A lane body retires only after its full main-side state was accepted
      // by the worker's demote, or after an authoritative replacement/drop.
      // Either way main is no longer the sole holder of the refused edit, so
      // this doc-local latch has reached its proof-based clearing point.
      bodySequenceByDocKey.delete(docKey);
      if (storeApi?.getState().installedArm !== "lanes") {
        retireBodyDoc(docKey);
      }
    },
    needsLocalCutBasis: (docKey) => namedBodies.displayed(docKey) !== null,
    knownSeq: (docKey) => {
      const shown = namedBodies.displayed(docKey);
      const rooms = storeApi?.getState().artifactRooms;
      if (
        shown === null ||
        rooms?.docGuidByArtifactId?.[docKey] !== shown.docGuid ||
        rooms.attachmentByArtifactId?.[docKey] !== shown.attachment
      )
        return undefined;
      return rooms.bodyPublishedSeqByArtifactId?.[docKey];
    },
    onLocalDocUpdate: dispatchBodyUpdate,
    onLocalAwareness: (docKey, frame, localClientId) => {
      runtime.awarenessOut(
        docKey,
        frame,
        localClientId,
        bodyDocs.docGuid(docKey),
      );
    },
  });

  const bodyBudget = createHotBodyBudgetAdapter(options.accounting);
  const { scheduler: bodyScheduler, clock: bodyClock } =
    createRendererRuntimeEnvironment();
  /** Set while edits kept on the device are being restored; see `holdBodyInstallsUntil`. */
  let bodyRestoreGate: Promise<void> | null = null;
  let reopenHeldBody: ((artifactId: string) => void) | null = null;

  const namedBodies = createNamedBodyObligations({
    readCarryWork: (key) => ({
      incomingCarry: bodyProgressDestinations.get(key)?.placed === true,
      outgoingCarry: heldBodyCarryAttempts.has(key),
    }),
    retainsProgressDemand: (key) => bodyProgressDestinations.has(key),
    isSendingStopped: (docKey) =>
      bodySendingStopped &&
      storeApi?.getState().artifactRooms.onChainByArtifactId?.[docKey] === true,
    docs: bodyDocs,
    budget: bodyBudget,
    scheduler: bodyScheduler,
    lingerMs: ARTIFACT_BODY_LEASE_POLICY.cooldownMs,
    maxHotDocs: ARTIFACT_BODY_LEASE_POLICY.maxMaterialized,
    positionsCoverEarlierAcks: hostId === POOL_HOST_ID,
    readProof: (key) => {
      const rooms = storeApi?.getState().artifactRooms;
      if (
        rooms?.stateByArtifactId[key] !== "ready" ||
        rooms.reconnectingByArtifactId?.[key] === true
      )
        return null;
      const attachment = rooms.attachmentByArtifactId?.[key];
      const docGuid = rooms.docGuidByArtifactId?.[key];
      return attachment === undefined || docGuid === undefined
        ? null
        : { docGuid, attachment };
    },
    isRoomUnavailable: (key) => {
      // A queued refusal can arrive after the tile closes. The detached
      // source still owes its displayed binding to the reserved handoff.
      if (
        sessionEndedReason === "transport-detached" &&
        options.isDisplayedMovePending?.(key) === true
      )
        return false;
      const rooms = storeApi?.getState().artifactRooms;
      const availability = rooms?.stateByArtifactId[key];
      return (
        availability !== undefined &&
        availability !== "ready" &&
        !(
          (rooms?.reconnectingByArtifactId?.[key] === true ||
            (availability === "unavailable" &&
              options.isDisplayedMovePending?.(key) === true)) &&
          (viewedBodies.has(key) || ownsMountedBodyEditor(key))
        )
      );
    },
    materialize: async ({
      key: artifactId,
      binding,
      previousHold,
      sourceGuid: sourceDocGuid,
      completionIds,
      heldSessions,
      accept,
      heldSince: readHeldSince,
    }) => {
      const request = {
        artifactId,
        binding,
        sourceDocGuid,
        ...(previousHold === null ? {} : { previousHold }),
        ...(completionIds.length === 0
          ? {}
          : { pendingCompletionIds: completionIds }),
      };
      const restoring = bodyRestoreGate;
      if (restoring !== null) await restoring;
      const body = await runtime.port.call(
        "body/materialize",
        request,
        NO_TRANSFER,
      );
      if (body.docGuid === null || body.update === null) return body;
      // An answer that is not installed is no arrival: an attempt that was
      // overtaken, or a document the room no longer wants.
      const accepted = accept(body);
      if (accepted === null) return body;
      // Kept edits that waited for this document are held again before it is
      // installed, so it is never shown without them.
      documentArrivals.accepted(artifactId);
      const sessions = heldSessions(body.sources ?? []);
      const placed =
        sessions.length === 0
          ? undefined
          : bodyProgressDestinations.get(artifactId)?.placedDocuments();
      const records = await readOpeningRecords(
        {
          artifactId,
          docGuid: body.docGuid,
          held: {
            sessions: heldLast(placed ?? [], sessions),
            since: readHeldSince(body.sources ?? []),
          },
        },
        accepted,
      );
      return { ...body, records };
    },
    endGrant: async (docKey, binding, hold, displayed) => {
      if (displayed === null) {
        const request = { docKey, binding, hold };
        const result = await runtime.port.call(
          "body/release",
          request,
          NO_TRANSFER,
        );
        return result.released ? "ended" : grantEndRefusal(result.reason);
      }
      const request = {
        docKey,
        binding,
        hold,
        docGuid: displayed.docGuid,
        generation: nextBodyLocalSequence++,
        update: bodyDocs.encode(docKey),
      };
      const result = await runtime.port.call(
        "body/demote",
        request,
        NO_TRANSFER,
      );
      return result.accepted ? "ended" : grantEndRefusal(result.reason);
    },
    send: ({ key: docKey, binding, target, edit, completion }) => {
      const request = {
        docKey,
        binding,
        attachment: target.attachment,
        docGuid: target.docGuid,
        localSequence: edit.sequence,
        ...(edit.cut === undefined ? {} : { rendererOwned: true as const }),
        update: edit.update,
        ...(completion === undefined ? {} : { completion }),
      };
      const response = runtime.port.call("body/update", request, NO_TRANSFER);
      const pending = response
        .then(
          () => undefined,
          () => undefined,
        )
        .finally(() => {
          pendingBodyDispatches.delete(pending);
        });
      pendingBodyDispatches.set(pending, docKey);
      return response.then((answer) => {
        if (answer.outcome.kind === "dropped") {
          if (
            completion !== undefined &&
            answer.outcome.reason === SUPERSEDED_BODY_GRANT
          )
            return { kind: "refused", grantSuperseded: true };
          reportBodyUpdateFailure(docKey, new Error(answer.outcome.reason));
          return { kind: "refused" };
        }
        if (answer.admission === undefined) {
          throw new Error(
            "The named body update did not return an admission receipt",
          );
        }
        return answer.admission;
      });
    },
    install: ({
      key,
      target,
      seed,
      remoteUpdates,
      edits,
      previous,
      owesBodyWork,
    }) => {
      const staged: { current: StagedBodySettlement | null } = {
        current: null,
      };
      const sources = seed.sources ?? [];
      const refused = refusedPlacings.get(key) === target.docGuid;
      bodyDocs.install({
        docKey: key,
        docGuid: target.docGuid,
        update: seed.update,
        seedMode: seed.seedMode,
        hostStateVector: seed.hostStateVector,
        remoteUpdates,
        ...(owesBodyWork
          ? {
              stage: (fresh: Y.Doc) => {
                const binding = getBodyWriteBinding();
                const work =
                  sources.length > 0 || edits.length > 0
                    ? (resolveBodyWork?.(key, sources, target, binding) ?? null)
                    : null;
                if (work !== null) {
                  notePositionRetiredSelfDeletions(
                    namedBodies.readAcknowledgedCarry(
                      (docKey) => docKey === key,
                    ),
                    seed.publishedSeq,
                    work,
                  );
                }
                staged.current = stageBodyObligation({
                  key,
                  target,
                  fresh,
                  work,
                  binding,
                  authority:
                    seed.authoritySnapshot === undefined
                      ? null
                      : Y.decodeSnapshot(seed.authoritySnapshot),
                  records: seed.records,
                  publishedSeq: seed.publishedSeq,
                  refused,
                  sources,
                  edits,
                  previous,
                });
              },
            }
          : {}),
      });
      refusedPlacings.delete(key);
      return staged.current;
    },
    nextSequence: () => nextBodyLocalSequence++,
    onDirtyChange: publishDirtyState,
    reportEditFailure: reportBodyUpdateFailure,
    reportFailure: (docKey, cause) => {
      if (cause instanceof BridgeDisposedError) return;
      appLogger.error(
        "[open-epic] body obligation could not advance",
        { docKey },
        cause,
      );
    },
  });

  function getBodyWriteBinding(): WriteBinding {
    return namedBodies.binding();
  }

  function getBodyTarget(docKey: string): BodyTarget | null {
    return namedBodies.target(docKey);
  }

  function sendBodyBindingFence(payload: {
    previousBinding: WriteBinding;
    nextBinding: WriteBinding;
  }): void {
    runtime.command({ kind: "discard-unsynced-edits", payload });
  }

  function discardNamedBodyBinding(): void {
    namedBodies.discard("replace", sendBodyBindingFence);
  }

  const bodyLeases = createArtifactBodyLeaseBridge({
    bridge: runtime.port,
    docs: bodyDocs,
    budget: bodyBudget,
    // The renderer's own clock. Constructed here rather than taken as an
    // option because the linger is an internal fact about the lifetime of
    // main's hot docs, not something a caller chooses - and every caller that
    // builds this store already runs on this same clock.
    scheduler: bodyScheduler,
    // The SAME value the tier's cooldown used. Imported, never restated: the
    // UX property this preserves is "a tab switch must not pay to
    // re-materialize", and a second number beside the first is how one
    // silently becomes the other.
    lingerMs: ARTIFACT_BODY_LEASE_POLICY.cooldownMs,
    // Same source as the linger, and the same reason: the hot docs are here
    // now, so the ceiling on how many of them exist is here too.
    maxHotDocs: ARTIFACT_BODY_LEASE_POLICY.maxMaterialized,
    // The availability map says this body's room is ready and the runtime
    // still has no bytes for it. The retry stays armed - the next projection
    // push tries again - but the disagreement is reported, because the symptom
    // it produces on screen is an editor that never fills in and there would
    // otherwise be nothing anywhere to read.
    reportAwaitingStalled: (docKey, artifactId) => {
      appLogger.warn("[open-epic] body ready but still unseeded", {
        epicId: options.epicId,
        docKey,
        artifactId,
      });
    },
  });

  const chatRecordListAnswerSequence = createStore<number>(() => 0);
  const store = create<OpenEpicState>()(
    persist(
      (set, get, api) => {
        storeApi = api;
        const mainThreadRowWatermarks = new Map<string, number>();
        const mainThreadRemovalWatermarks = new Map<string, number>();
        /**
         * The removals above that only took access away, each with the refs
         * counter from before it. The removal's own ref delta advances that
         * counter, so only a list asked afterwards carries a higher one.
         */
        const mainThreadRevocations = new Map<string, number>();
        /** The chats this person's own confirmed deletes named, as the worker's table keeps them. */
        const confirmedDeletedChatKeys = new Set<string>();
        const mainThreadOwnerChatWatermarks = new Map<string, number>();
        let mainThreadEvictedByKey = new Map<
          string,
          {
            readonly ownerUserId: string;
            readonly chatId: string;
            readonly rank: number;
          }
        >();
        const syncAdmittedEvictedChatIds = (): void => {
          const next =
            mainThreadEvictedByKey.size === 0
              ? EMPTY_EVICTED_CHAT_IDS
              : new Set(
                  [...mainThreadEvictedByKey.values()].map(
                    (entry) => entry.chatId,
                  ),
                );
          const held = get().evictedChatIds;
          if (
            next.size === held.size &&
            [...next].every((id) => held.has(id))
          ) {
            return;
          }
          set({ evictedChatIds: next });
        };
        const retireSupersededEvictions = (removed: boolean): void => {
          let dropped = removed;
          for (const [key, entry] of mainThreadEvictedByKey) {
            const latest = evictionWatermarks.latestChatRank(
              entry.ownerUserId,
              entry.chatId,
            );
            if (latest !== undefined && latest > entry.rank) {
              mainThreadEvictedByKey.delete(key);
              dropped = true;
            }
          }
          if (dropped) syncAdmittedEvictedChatIds();
        };
        const noteMainThreadOwnerChatWatermark = (
          ownerUserId: string,
          chatId: string,
          rank: number,
        ): void => {
          const ownerChatKey = sessionKeyOf([ownerUserId, chatId]);
          const current = mainThreadOwnerChatWatermarks.get(ownerChatKey);
          if (current === undefined || rank > current) {
            mainThreadOwnerChatWatermarks.set(ownerChatKey, rank);
          }
        };
        const evictionWatermarks: ChatRecordEvictionWatermarks = {
          rowRank: (key) => mainThreadRowWatermarks.get(key),
          removalRank: (key) => mainThreadRemovalWatermarks.get(key),
          latestChatRank: (ownerUserId, chatId) =>
            mainThreadOwnerChatWatermarks.get(
              sessionKeyOf([ownerUserId, chatId]),
            ),
          heldEvictedRank: (key) => mainThreadEvictedByKey.get(key)?.rank,
          noteAdmittedRow: (ownerUserId, originHostId, chatId, rank) => {
            const key = chatRecordKey(ownerUserId, originHostId, chatId);
            const current = mainThreadRowWatermarks.get(key);
            if (current === undefined || rank > current) {
              mainThreadRowWatermarks.set(key, rank);
            }
            noteMainThreadOwnerChatWatermark(ownerUserId, chatId, rank);
          },
          recordAdmittedEvictions: (admitted) => {
            mainThreadEvictedByKey = admitted;
          },
        };
        /** Whether a removal or a newer copy of the row `key` came before this one. */
        const isSupersededCopy = (key: string, rank: number): boolean => {
          const removedRank = mainThreadRemovalWatermarks.get(key);
          const heldRank = mainThreadRowWatermarks.get(key);
          return (
            (removedRank !== undefined && rank <= removedRank) ||
            (heldRank !== undefined && rank < heldRank)
          );
        };
        const mainThreadRowsPatch = <
          TRow extends Pick<
            CompatibleChatRecordSummary,
            | "ownerUserId"
            | "originHostId"
            | "chatId"
            | "ownerEpoch"
            | "head"
            | "starterUserId"
            | "initialPermissionMode"
          >,
        >(
          current: OpenEpicState,
          rows: readonly TRow[],
          onListedRow: ((row: TRow, key: string) => void) | null,
        ): Partial<OpenEpicState> => {
          const heads = chatRecordBatch(current.chatRecordHeads);
          const starters = chatRecordBatch(current.chatRecordStarters);
          const modes = chatRecordBatch(
            current.chatRecordInitialPermissionModes,
          );

          function applyAdmittedMetadata(
            row: TRow,
            key: string,
            replaced: boolean,
          ): void {
            // Only a transfer can supersede a publication with an older head.
            const head = heads.read(key);
            if (
              replaced ||
              (row.head !== null &&
                row.head !== undefined &&
                (head === undefined || row.head.publishedAt > head.publishedAt))
            ) {
              heads.write(key, row.head ?? undefined);
            }
            if (replaced || row.starterUserId !== undefined) {
              starters.write(key, row.starterUserId);
            }
            if (replaced || row.initialPermissionMode !== undefined) {
              modes.write(key, row.initialPermissionMode ?? undefined);
            }
          }

          let advanced = false;
          for (const row of rows) {
            if (row.ownerEpoch === null) continue;
            const key = chatRecordKey(
              row.ownerUserId,
              row.originHostId,
              row.chatId,
            );
            // References and publication coverage have independent admission
            // rules, including a separate fence for in-flight stream writes.
            onListedRow?.(row, key);
            const rank = chatRecordWatermarkRank(row.ownerEpoch);
            if (isSupersededCopy(key, rank)) continue;
            const heldRank = mainThreadRowWatermarks.get(key);
            if (heldRank !== rank) {
              mainThreadRowWatermarks.set(key, rank);
              noteMainThreadOwnerChatWatermark(
                row.ownerUserId,
                row.chatId,
                rank,
              );
              advanced = true;
            }
            applyAdmittedMetadata(
              row,
              key,
              heldRank !== undefined && rank > heldRank,
            );
          }
          if (advanced) retireSupersededEvictions(false);
          return {
            ...(heads.result() === current.chatRecordHeads
              ? {}
              : { chatRecordHeads: heads.result() }),
            ...(starters.result() === current.chatRecordStarters
              ? {}
              : { chatRecordStarters: starters.result() }),
            ...(modes.result() === current.chatRecordInitialPermissionModes
              ? {}
              : { chatRecordInitialPermissionModes: modes.result() }),
          };
        };
        /** Ends each revocation that a list asked after it shows to be over. */
        const endMainThreadRevocations = (
          rows: readonly CompatibleChatRecordSummary[],
          refsIssuedAtSeq: number | null,
        ): void => {
          if (mainThreadRevocations.size === 0 || refsIssuedAtSeq === null) {
            return;
          }
          for (const row of rows) {
            if (row.ownerEpoch === null) continue;
            const key = chatRecordKey(
              row.ownerUserId,
              row.originHostId,
              row.chatId,
            );
            const revokedAfterSeq = mainThreadRevocations.get(key);
            if (
              revokedAfterSeq === undefined ||
              refsIssuedAtSeq <= revokedAfterSeq
            ) {
              continue;
            }
            mainThreadRevocations.delete(key);
            mainThreadRemovalWatermarks.delete(key);
          }
        };
        const admitMainThreadRemoval = (removal: {
          readonly ownerUserId: string;
          readonly originHostId: string;
          readonly chatId: string;
          readonly ownerEpoch: Exclude<
            CompatibleChatRecordSummary["ownerEpoch"],
            null
          >;
          readonly reason: ChatRecordRemovalReasonV112;
        }): string | null => {
          const key = chatRecordKey(
            removal.ownerUserId,
            removal.originHostId,
            removal.chatId,
          );
          const rank = chatRecordWatermarkRank(removal.ownerEpoch);
          const removedRank = mainThreadRemovalWatermarks.get(key);
          if (removedRank !== undefined && rank < removedRank) return null;
          const heldRank = mainThreadRowWatermarks.get(key);
          if (heldRank !== undefined && rank < heldRank) return null;
          // Lost access never softens a delete or a move of the same copy.
          if (removal.reason !== "revoked") {
            mainThreadRevocations.delete(key);
          } else if (removedRank !== rank || mainThreadRevocations.has(key)) {
            mainThreadRevocations.set(key, get().chatRecordRefs.seq);
          }
          mainThreadRemovalWatermarks.set(key, rank);
          mainThreadRowWatermarks.delete(key);
          const droppedEvicted = mainThreadEvictedByKey.delete(key);
          noteMainThreadOwnerChatWatermark(
            removal.ownerUserId,
            removal.chatId,
            rank,
          );
          retireSupersededEvictions(droppedEvicted);
          return key;
        };
        const writeStatePatch = (patch: Partial<OpenEpicState>): void => {
          if (Object.keys(patch).length > 0) set(patch);
        };
        const sendChatRecords = (
          records: readonly CompatibleChatRecordSummary[],
          issuedAtSeq: number | null,
        ): void => {
          chatCreationInputSeq += 1;
          runtime.command({
            kind: "apply-chat-records",
            payload: { records, issuedAtSeq },
          });
        };
        const sendUnlistedRows = (change: UnlistedChatRows): void => {
          const { read, kept, streamed, ended } = change;
          if (read.length + kept.length + streamed.length + ended.length === 0)
            return;
          chatCreationInputSeq += 1;
          runtime.command({
            kind: "apply-unlisted-chat-rows",
            payload: { change },
          });
        };
        /** What this thread keeps beside the record table, without `ended`. */
        const endedRowsPatch = (
          ended: readonly ChatRowIdentity[],
        ): Partial<OpenEpicState> => {
          if (ended.length === 0) return {};
          const current = get();
          const heads = chatRecordBatch(current.chatRecordHeads);
          const starters = chatRecordBatch(current.chatRecordStarters);
          const modes = chatRecordBatch(
            current.chatRecordInitialPermissionModes,
          );
          for (const { ownerUserId, originHostId, chatId } of ended) {
            const key = chatRecordKey(ownerUserId, originHostId, chatId);
            heads.write(key, undefined);
            starters.write(key, undefined);
            modes.write(key, undefined);
            mainThreadRowWatermarks.delete(key);
          }
          return {
            chatRecordHeads: heads.result(),
            chatRecordStarters: starters.result(),
            chatRecordInitialPermissionModes: modes.result(),
          };
        };
        return {
          epicId,
          // The React remount token starts where the runtime's binding epoch
          // does; every later value IS that epoch, translated on delivery.
          bindingVersion: EMPTY_ROOMS_PROJECTION.bindingEpoch,
          bodyResidencyVersion: 0,
          localBodyEditRevision: 0,
          ...initialRecords,
          retainedUnsyncedEdits: null,
          ordinaryTeamCensusHostId: null,
          writeSessionEnded: false,
          acknowledgeCommentThreadDeletion: (artifactId, threadId, version) => {
            const { bindingVersion, commentThreads } = get();
            if (disposed || version !== bindingVersion) return;
            // Records can outlive any observer or unary cache for this artifact.
            const deletedIds =
              acknowledgedCommentDeletions.get(artifactId) ??
              new Map<string, boolean>();
            const threads = Object.hasOwn(
              commentThreads.byArtifactId,
              artifactId,
            )
              ? commentThreads.byArtifactId[artifactId]
              : [];
            const remaining = threads.filter(
              (thread) => thread.threadId !== threadId,
            );
            const seenInRecords = remaining.length !== threads.length;
            deletedIds.set(
              threadId,
              seenInRecords || deletedIds.get(threadId) === true,
            );
            acknowledgedCommentDeletions.set(artifactId, deletedIds);
            if (!seenInRecords) return;
            set({
              commentThreads: {
                byArtifactId: {
                  ...commentThreads.byArtifactId,
                  [artifactId]: remaining,
                },
              },
            });
          },
          filterAcknowledgedCommentThreads: (artifactId, threads) => {
            const deletedIds = acknowledgedCommentDeletions.get(artifactId);
            return deletedIds === undefined
              ? threads
              : threads.filter((thread) => !deletedIds.has(thread.threadId));
          },
          artifactRooms: EMPTY_ROOMS_PROJECTION.artifactRooms,
          displayedWriterByArtifactId: {},
          heldForRecordsByArtifactId: {},
          indexWrites: NO_INDEX_WRITES,
          ...INITIAL_CONTROL_PROJECTION,
          artifactRecordMode: null,
          artifactMembershipNeedsSnapshot: false,
          artifactRecordDisplayMode: null,
          // Not on the control slice, so it has its own seed. `null` is "no arm
          // selected yet", which is what every reader already treats it as.
          installedArm: null,
          poolTaskStatus: null,
          poolTaskUnserved: null,
          poolReplacementWriteEvidence: null,
          poolReplacementReparentFailures: [],
          poolCommentWrites: new Set(),
          beginPoolCommentWrite: () => {
            if (sessionEndedReason !== null) return null;
            const id = Symbol();
            set({
              poolCommentWrites: new Set(get().poolCommentWrites).add(id),
            });
            return () => {
              const pending = get().poolCommentWrites;
              if (!pending.has(id)) return;
              const remaining = new Set(pending);
              remaining.delete(id);
              set({ poolCommentWrites: remaining });
            };
          },
          // Not part of the worker's records projection at all - see the
          // field's own note on why the head is a main-thread plane. Empty
          // until a list answer or a delta carries one.
          chatRecordHeads: EMPTY_CHAT_RECORD_HEADS,
          chatRecordStarters: EMPTY_CHAT_RECORD_STARTERS,
          chatRecordRefs: EMPTY_CHAT_RECORD_REFS,
          chatRecordInitialPermissionModes:
            EMPTY_CHAT_RECORD_INITIAL_PERMISSION_MODES,
          // List-only, like the head: restated by each snapshot.
          evictedChatIds: EMPTY_EVICTED_CHAT_IDS,
          chatRecordListReaders: 0,
          chatRecordListFailed: false,
          poolChatList: null,
          chatsAhead: [],
          aheadTakenBack: null,
          aloneInTask: false,
          showChatsAhead: (ahead, source) => {
            chatsAhead.show(ahead, source);
          },
          chatPublicationRedirectRevision: null,
          chatPublicationRedirectRevisionSupported: null,
          chatPublicationTargetCoverage: [],
          chatRecordListAnswerSequence,
          ingestFenceIdentity: mintedIngestFenceIdentity,
          lastFocusedArtifactId: null,
          lastFocusedThreadId: null,

          setLastFocusedArtifactId: (artifactId) => {
            if (get().lastFocusedArtifactId === artifactId) return;
            set({ lastFocusedArtifactId: artifactId });
          },

          setLastFocusedThreadId: (threadId) => {
            if (get().lastFocusedThreadId === threadId) return;
            set({ lastFocusedThreadId: threadId });
          },

          discardUnsyncedEdits: () => {
            heldBodyCarryAttempts.clear();
            discardNamedBodyBinding();
          },
          refreshArtifactMembership: () =>
            runtime.port
              .call("artifact-membership/refresh", {}, NO_TRANSFER)
              .then(
                ({ applied }) => applied,
                () => false,
              ),
          requestFreshSnapshot: () => {
            runtime.command({ kind: "request-fresh-snapshot", payload: {} });
          },

          wakeTransport: () => {
            // Ended covers BOTH exits: a disposed handle has nothing to wake,
            // and a detached one is frozen by contract ("takes no further
            // input"). There is no dirty-session gate because there is
            // nothing to trade: a
            // wake keeps the replica, the queue and the snapshot exactly as
            // they are, and only declines to sit out the backoff.
            if (sessionEndedReason !== null) return;
            options.onWakeTransport();
          },

          retryMigration: () => {
            runtime.command({ kind: "retry-migration", payload: {} });
          },
          retryChatMigration: () => {
            runtime.command({ kind: "retry-chat-migration", payload: {} });
          },
          /**
           * ASYNC, because the queue is on the other thread and it owns BOTH
           * answers: `CommandQueue.enqueue` mints the id, and it refuses from
           * queue state this side does not hold. Minting here and pushing
           * would hand back an id for a command the queue may have refused,
           * and `waitForWriteCommand` would then watch the projection for a
           * record that never arrives.
           *
           * `null` is still the refusal at this boundary - callers already
           * branch on it - but it is now a REFUSED arm on the wire rather than
           * a nullable, so "refused" and "something went wrong" stay distinct
           * on the way here.
           */
          enqueueWriteCommand: async (intent) => {
            const lane = beginLaneWrite(intent);
            if (lane === "refused") return null;
            try {
              const answer = await callOrNullOnTeardown(() =>
                runtime.port.call(
                  "command/enqueue",
                  { intent: lane?.intent ?? intent },
                  NO_TRANSFER,
                ),
              );
              // `null` is the queue's own REFUSAL, and a torn-down session is
              // a refusal too - it minted no id and recorded nothing. Pre-flip
              // this answered `null` for both; across the bridge the second
              // arrives as a rejection, so it is mapped back.
              const commandId =
                answer?.outcome === "enqueued" ? answer.commandId : null;
              if (commandId === null) lane?.start.cancel();
              else lane?.start.stamp(commandId);
              return commandId;
            } catch (error: unknown) {
              lane?.start.cancel();
              throw error;
            }
          },
          submitWriteCommand: (intent) => {
            if (laneWrites?.dependsOnPendingMove(intent) === true) {
              return Promise.resolve(null);
            }
            const key = writeFieldKeyForIntent(intent);
            if (key === null) return get().enqueueWriteCommand(intent);
            if (sessionEndedReason !== null) return Promise.resolve(null);
            if (
              get().occupiedWriteFields[key] === true ||
              (key === "epic-title" && hasDirectTaskTitleReservation(epicId))
            ) {
              return "busy";
            }
            const reservation: {
              commandId: string | null;
              readonly observedCommandIds: Set<string>;
            } = { commandId: null, observedCommandIds: new Set() };
            writeReservations.set(key, reservation);
            set({ occupiedWriteFields: occupiedWriteFields() });
            const release = (): void => {
              if (writeReservations.get(key) !== reservation) return;
              writeReservations.delete(key);
              set({ occupiedWriteFields: occupiedWriteFields() });
            };
            return get()
              .enqueueWriteCommand(intent)
              .then(
                (commandId) => {
                  reservation.commandId = commandId;
                  if (
                    commandId === null ||
                    reservation.observedCommandIds.has(commandId)
                  ) {
                    release();
                  }
                  return commandId;
                },
                (error: unknown) => {
                  release();
                  throw error;
                },
              );
          },
          preparePoolReplacementWrites: (prefix, ownsSuccessor) => {
            if (sessionEndedReason !== null || !ownsSuccessor()) {
              return new Map(
                prefix.map(({ command }) => [
                  command.commandId,
                  get().waitForWriteCommand(command.commandId),
                ]),
              );
            }
            const entries = prefix.map(({ command }) => {
              const entry: PendingPoolReplacementAdoption = {
                command,
                fieldKey: writeFieldKeyForIntent(command.intent),
                activationPosted: false,
              };
              pendingReplacementAdoptions.set(command.commandId, entry);
              return entry;
            });
            function rejectPreparation(): never {
              const reparentFailures = [
                ...get().poolReplacementReparentFailures,
              ];
              for (const { command } of entries) {
                pendingReplacementAdoptions.delete(command.commandId);
                if (command.intent.kind === "reparent-artifact") {
                  reparentFailures.push({
                    state: "abandoned",
                    commandId: command.commandId,
                    intent: command.intent,
                  });
                }
              }
              set({
                occupiedWriteFields: occupiedWriteFields(),
                poolReplacementReparentFailures: reparentFailures,
              });
              throw new PoolReplacementAbandonedWriteError();
            }
            // A carried lane write executes under the authority this
            // session answers for, never the one it was made on.
            const laneAuthority = carriedLaneAuthority();
            const rows: EpicWriteAdoptionRow[] = prefix.map((candidate) => ({
              ...candidate,
              laneAuthority:
                candidate.baseline.kind === "lane" ? laneAuthority : null,
            }));
            function activate(proven: readonly string[]): void {
              const state = get();
              if (!ownsSuccessor() || state.poolTaskStatus === "replace") {
                return;
              }
              const cancelled = state.accessLost || state.epicDeleted !== null;
              if (!cancelled) {
                for (const entry of entries) entry.activationPosted = true;
              }
              void callOrNullOnTeardown(() =>
                runtime.port.call(
                  "command/adopt-replacement",
                  cancelled
                    ? { phase: "cancel" }
                    : { phase: "activate", proven },
                  NO_TRANSFER,
                ),
              ).catch((error: unknown) => {
                appLogger.error(
                  "[open-epic] replacement write activation failed",
                  {},
                  error,
                );
              });
            }
            // Post the prefix before publishing the busy keys to subscribers,
            // so a gesture that follows the swap cannot enter the queue first.
            const preparing = callOrNullOnTeardown(() =>
              runtime.port.call(
                "command/adopt-replacement",
                { phase: "prepare", commands: rows },
                NO_TRANSFER,
              ),
            ).then((prepared) => {
              const state = get();
              const canActivate =
                ownsSuccessor() && state.poolTaskStatus !== "replace";
              if (canActivate && prepared !== null && !prepared.accepted) {
                return rejectPreparation();
              }
              // Observe terminal projections before activation can produce one.
              // A disposed store's waiter follows the ID into the next owner.
              const waiters = entries.map(({ command }) =>
                state.waitForWriteCommand(command.commandId),
              );
              if (canActivate && prepared?.accepted === true) {
                awaitCarriedProof(
                  laneAuthority === null ? [] : adoptCarried(laneAuthority),
                  ownsSuccessor,
                  activate,
                );
              }
              return waiters;
            });
            /** Draws and holds the carried lane writes; their command ids. */
            function adoptCarried(authorityEpoch: string): string[] {
              return prefix.flatMap(({ command, baseline }) =>
                baseline.kind === "lane" &&
                isLaneWriteIntent(command.intent) &&
                laneWrites?.adopt(
                  command.commandId,
                  command.intent,
                  authorityEpoch,
                  baseline.confirmedTargets,
                ) === true
                  ? [command.commandId]
                  : [],
              );
            }
            set({ occupiedWriteFields: occupiedWriteFields() });
            return new Map(
              entries.map(({ command }, index) => [
                command.commandId,
                preparing.then((waiters) => waiters[index]),
              ]),
            );
          },
          pendingPoolReplacementAdoptions: () => [
            ...pendingReplacementAdoptions.values(),
          ],
          retainWriteCommandSend: (commandId, send) => {
            commandWaiters.set(commandId, { send });
          },
          laneWriteStanding: (commandId, intent, fieldValues) => {
            if (!isLaneWriteIntent(intent) || intent.lane === undefined) {
              return "send";
            }
            const { accessLost, epicDeleted, permissionRole } = get();
            if (accessLost || epicDeleted !== null) return "refuse";
            const standing =
              laneWrites?.standing(
                commandId,
                intent,
                intent.lane,
                fieldValues,
              ) ?? "refuse";
            // As the queue's own gate, a role not answered yet holds a write
            // that is otherwise free to go.
            return standing === "send" &&
              !isWritablePermissionRole(permissionRole)
              ? "hold"
              : standing;
          },
          laneWriteHandedOff: (commandId, attempt, intent) => {
            if (!isLaneWriteIntent(intent) || intent.lane === undefined) return;
            laneWrites?.handedOff(commandId, attempt, intent, intent.lane);
          },
          writeCommandFailure: (commandId, intent, cause) => {
            const failure = classifyEpicWriteCommandFailure(cause);
            const mayRun = writeMayHaveRun(cause);
            if (!isLaneWriteIntent(intent) || intent.lane === undefined) {
              return { ok: false, failure, mayHaveRun: mayRun };
            }
            const mayHaveRun = laneWrites?.failed(commandId, mayRun) ?? mayRun;
            const endsUnsent =
              failure.kind === "rejected" &&
              failure.resolution.kind !== "rejected";
            return {
              ok: false,
              failure:
                mayHaveRun && endsUnsent ? REFUSED_RETRY_IN_DOUBT : failure,
              mayHaveRun,
              attemptDidNotRun: attemptDidNotRun(cause),
            };
          },
          laneWriteApplied: (commandId, attempt) =>
            laneWrites?.applied(commandId, attempt) ?? null,
          noteArtifactWriteReceipt: (
            commandId,
            intent,
            authorityEpoch,
            committedSeq,
          ) => {
            const mode = get().artifactRecordDisplayMode;
            if (
              hostId === POOL_HOST_ID &&
              mode?.pair === "state2Read1" &&
              mode.authorityEpoch === authorityEpoch &&
              committedSeq !== undefined &&
              sessionEndedReason === null
            )
              laneWrites?.noteCommitted(
                commandId,
                intent,
                mode.authorityEpoch,
                committedSeq,
              );
          },
          writeCommandSend: (commandId) =>
            commandWaiters.get(commandId)?.send ?? null,
          followReplacementWrites: (settlements) => {
            if (sessionEndedReason !== null) return;
            for (const [commandId, settlement] of settlements) {
              // A waiter can reach this store after the worker's enqueue
              // reply. Observe rejection even if no waiter has arrived yet.
              void settlement.catch(() => undefined);
              commandWaiters.set(commandId, { replacement: settlement });
            }
          },
          waitForWriteCommand: (commandId) => {
            const terminalCommand = (state: OpenEpicState) =>
              state.writeCommands.find(
                (command) =>
                  command.commandId === commandId &&
                  command.state !== "pending",
              );
            const finish = (record: CommandRecord<EpicWriteCommandIntent>) =>
              record.state === "abandoned"
                ? Promise.reject<CommandRecord<EpicWriteCommandIntent>>(
                    new PoolReplacementAbandonedWriteError(),
                  )
                : Promise.resolve(record);
            const current = terminalCommand(get());
            if (current !== undefined) return finish(current);
            // TOTAL, which it was not: this used to be a `resolve`-only
            // promise, so every teardown route leaked it forever - the
            // re-point's `replaceMounted`, the `isDirty`-only sibling gate,
            // `retireIfDead`, and the retention path. `enqueueAndWait` never
            // returned, and the sidebar's bulk delete awaits an `allSettled`
            // whose `.finally` clears `deletePending`, so ONE unanswerable
            // command disabled bulk delete for the life of the tab.
            if (sessionEndedReason !== null) {
              return (
                commandWaiters.get(commandId)?.replacement ??
                Promise.reject(new EpicSessionEndedError(sessionEndedReason))
              );
            }
            return new Promise((resolve, reject) => {
              // Declared before the subscription so the two can refer to each
              // other without either reading the other's binding early.
              let unsubscribe: (() => void) | null = null;
              // Registered rather than polled: the queue lives on the worker,
              // and a teardown that has already terminated that thread will
              // never publish again - so nothing else can wake this waiter.
              const abandon = (reason: string): void => {
                unsubscribe?.();
                // Another listener may replace the handle before this
                // waiter sees the terminal projection from the same update.
                const terminal = terminalCommand(get());
                if (terminal !== undefined) {
                  resolve(finish(terminal));
                  return;
                }
                const replacement = commandWaiters.get(commandId)?.replacement;
                if (replacement !== undefined) {
                  resolve(replacement);
                } else {
                  reject(new EpicSessionEndedError(reason));
                }
              };
              sessionEndedSettlers.add(abandon);
              unsubscribe = api.subscribe((state) => {
                const command = terminalCommand(state);
                if (command === undefined) return;
                unsubscribe?.();
                sessionEndedSettlers.delete(abandon);
                resolve(finish(command));
              });
            });
          },
          retryWriteCommand: (commandId) => {
            runtime.command({
              kind: "retry-write-command",
              payload: { commandId },
            });
          },
          discardWriteCommand: (commandId) => {
            const failures = get().poolReplacementReparentFailures;
            const remaining = failures.filter(
              (failure) => failure.commandId !== commandId,
            );
            if (remaining.length !== failures.length) {
              set({ poolReplacementReparentFailures: remaining });
              return;
            }
            runtime.command({
              kind: "discard-write-command",
              payload: { commandId },
            });
          },

          applyChatRecords: (records, issuedAtSeq) => {
            // The head, starter and initial-permission-mode planes, folded in
            // HERE rather than in the worker - see
            // `OpenEpicState.chatRecordHeads`. Identity-preserving when the
            // answer re-serves facts this session already holds, so a quiet
            // epic publishes nothing.
            writeStatePatch(mainThreadRowsPatch(get(), records, null));
            sendChatRecords(records, issuedAtSeq);
          },
          applyChatRecordEvictions: (rows) => {
            writeStatePatch(
              chatRecordEvictionsPatch(
                get(),
                rows,
                evictionWatermarks,
                "standalone",
              ),
            );
          },
          applyChatRecordRefs: (
            rows,
            issuedAtSeq,
            publicIdStated,
            askedForViewer,
          ) => {
            writeStatePatch(
              chatRecordRefsPatch(
                get(),
                rows,
                { issuedAtSeq, publicIdStated, askedForViewer },
                null,
              ),
            );
          },
          applyChatRecordSnapshot: (snapshot) => {
            const current = get();
            const { rows, askedForViewer, refsIssuedAtSeq, publicIdStated } =
              snapshot;
            const refs = chatRecordRefBatch(
              current.chatRecordRefs,
              refsIssuedAtSeq,
              publicIdStated,
            );
            endMainThreadRevocations(rows, refsIssuedAtSeq);
            const coverage: string[] = [];
            const evictions: ChatRecordEvictionRow[] = [];
            const metadata = mainThreadRowsPatch(current, rows, (row, key) => {
              refs.add(row, key);
              if (row.evicted || current.evictedChatIds.has(row.chatId))
                evictions.push(row);
              if (
                isChatVisibleToUser(
                  row.origin,
                  row.ownerUserId,
                  askedForViewer,
                  askedForViewer,
                )
              )
                coverage.push(row.chatId);
            });
            writeStatePatch({
              ...publicationRedirectPatch(current, snapshot, coverage),
              ...metadata,
            });
            chatRecordListAnswerSequence.setState(snapshot.answerSequence);
            const { kept, ended } = snapshot;
            sendUnlistedRows({
              read: [],
              kept,
              streamed: refs.streamedBesideList(),
              ended,
            });
            sendChatRecords(rows, snapshot.issuedAtSeq);
            const applied = get();
            const held = applied.chatRecordRefs;
            const { chatRecordRefs: listed = held } = chatRecordRefsPatch(
              applied,
              rows,
              {
                issuedAtSeq: refsIssuedAtSeq,
                publicIdStated,
                askedForViewer,
              },
              refs,
            );
            // One write, so the rows kept are never seen missing.
            const next = chatRecordRefsBesideList(listed, held, kept, ended);
            writeStatePatch({
              ...endedRowsPatch(ended),
              ...chatRecordEvictionsPatch(
                applied,
                applied.evictedChatIds === current.evictedChatIds
                  ? evictions
                  : rows,
                evictionWatermarks,
                "already-admitted",
              ),
              ...(next === held ? {} : { chatRecordRefs: next }),
            });
          },
          applyChatRecordTouches: (patches) => {
            // No head plane to fold in, unlike the rows path above: a recency
            // patch carries the recency pair and nothing else, so it says
            // nothing about a publication head either way.
            runtime.command({
              kind: "apply-chat-record-touches",
              payload: { touched: patches },
            });
          },
          peekChatIngestSeq: () => chatIngestSeq,
          markChatRecordListAuthoritative: () => {
            runtime.command({
              kind: "mark-chat-records-authoritative",
              payload: {},
            });
          },
          noteChatRecordListCycle: (statusCycle) => {
            runtime.command({
              kind: "note-chat-record-list-cycle",
              payload: { statusCycle },
            });
          },
          setChatRecordListFailed: (failed) => {
            // The list fails with the refusal that is being asked about, whose
            // answer says more.
            listFailedWhileQuestioned = failed && chatsAhead.isQuestioned();
            if (listFailedWhileQuestioned) return;
            if (get().chatRecordListFailed === failed) return;
            set({ chatRecordListFailed: failed });
            if (failed) {
              runtime.command({
                kind: "retire-provisional-records",
                payload: {},
              });
            }
          },
          recordChatPublicationRedirectRevision: (
            revision,
            supported,
            answerSequence,
            snapshotChatIds,
          ) => {
            writeStatePatch(
              publicationRedirectPatch(
                get(),
                { revision, supported },
                snapshotChatIds,
              ),
            );
            chatRecordListAnswerSequence.setState(answerSequence);
          },
          refusesChatRow: ({
            ownerUserId,
            originHostId,
            chatId,
            ownerEpoch,
          }) => {
            const key = chatRecordKey(ownerUserId, originHostId, chatId);
            return (
              ownerEpoch === null ||
              confirmedDeletedChatKeys.has(key) ||
              isSupersededCopy(key, chatRecordWatermarkRank(ownerEpoch))
            );
          },
          applyChatRowsReadById: (brought, ended) => {
            const read = brought.filter((row) => !get().refusesChatRow(row));
            if (read.length === 0 && ended.length === 0) return;
            writeStatePatch(endedRowsPatch(ended));
            const current = get();
            const { chatRecordRefs } = current;
            writeStatePatch({
              ...mainThreadRowsPatch(current, read, null),
              chatRecordRefs: read.reduce(
                (refs, { ownerEpoch, ...row }) =>
                  ownerEpoch === null
                    ? refs
                    : applyChatRecordRefUpsert(
                        refs,
                        { ...row, ownerEpoch },
                        row.publicId !== null,
                      ),
                chatRecordRefsBesideList(
                  chatRecordRefs,
                  chatRecordRefs,
                  [],
                  ended,
                ),
              ),
            });
            sendUnlistedRows({ read, kept: [], streamed: [], ended });
          },
          applyConfirmedChatMutation: (mutation) => {
            if (mutation.kind === "remove") {
              confirmedDeletedChatKeys.add(
                chatRecordKey(
                  mutation.ownerUserId,
                  mutation.originHostId,
                  mutation.chatId,
                ),
              );
            }
            chatCreationInputSeq += 1;
            runtime.command({
              kind: "apply-confirmed-chat-mutation",
              payload: {
                mutation:
                  mutation.kind === "remote-archive" &&
                  get().chatRecordListFailed
                    ? { ...mutation, viewerListFailed: true }
                    : mutation,
              },
            });
          },
          applyChatRecordRefDeltas: (deltas, answeredForViewer) => {
            const viewer =
              useAuthStore.getState().contextMetadata?.userId ?? null;
            if (answeredForViewer === null || answeredForViewer !== viewer) {
              return;
            }
            const heldRefs = get().chatRecordRefs;
            const nextRefs = deltas.reduce(
              (refs, delta) =>
                delta.kind === "upsert"
                  ? applyChatRecordRefUpsert(
                      refs,
                      delta.record,
                      Object.hasOwn(delta.record, "publicId"),
                    )
                  : applyChatRecordRefRemoval(refs, delta),
              heldRefs,
            );
            if (nextRefs !== heldRefs) set({ chatRecordRefs: nextRefs });
          },
          applyChatRecordDeltas: (deltas) => {
            // The main-thread caches' push half, scoped by `ChatRef` and
            // ordered by transfer watermark before each plane's own rule.
            // Rows between two removals land as one patch.
            const rows: Extract<
              ChatRecordDelta,
              { kind: "upsert" }
            >["record"][] = [];
            const landRows = (): void => {
              writeStatePatch(mainThreadRowsPatch(get(), rows.splice(0), null));
            };
            for (const delta of deltas) {
              if (delta.kind === "upsert") {
                rows.push(delta.record);
                continue;
              }
              landRows();
              const removedKey = admitMainThreadRemoval(delta);
              if (removedKey !== null) {
                const held = get().chatRecordHeads;
                const heads = dropChatRecordEntry(held, removedKey);
                if (heads !== held) set({ chatRecordHeads: heads });
                const heldStarters = get().chatRecordStarters;
                const starters = dropChatRecordEntry(heldStarters, removedKey);
                if (starters !== heldStarters) {
                  set({ chatRecordStarters: starters });
                }
                const heldModes = get().chatRecordInitialPermissionModes;
                const modes = dropChatRecordEntry(heldModes, removedKey);
                if (modes !== heldModes) {
                  set({ chatRecordInitialPermissionModes: modes });
                }
              }
            }
            landRows();
            chatCreationInputSeq += 1;
            runtime.command({
              kind: "apply-chat-record-deltas",
              payload: { deltas },
            });
          },
          republishChatRecordsForCurrentUser: () => {
            runtime.command({
              kind: "republish-records-for-current-user",
              payload: {},
            });
          },
          beginPendingChatCreation: (pending) => {
            chatCreationInputSeq += 1;
            runtime.command({
              kind: "begin-pending-chat-creation",
              payload: { pending },
            });
          },
          readPendingChatCreations: async () => {
            const issuedAtSeq = chatCreationInputSeq;
            const timer = { id: 0 };
            const timedOut = new Promise<null>((resolve) => {
              timer.id = window.setTimeout(() => {
                resolve(null);
              }, PENDING_CHAT_CREATIONS_READ_TIMEOUT_MS);
            });
            const answer = await Promise.race([
              callOrNullOnTeardown(() =>
                runtime.port.call("chat-creations/read", {}, NO_TRANSFER),
              ),
              timedOut,
            ]).finally(() => {
              window.clearTimeout(timer.id);
            });
            if (answer === null) return null;
            return {
              creations: answer.creations,
              isCurrent: () => chatCreationInputSeq === issuedAtSeq,
            };
          },
          carryProvisionalRecords: (chats, standIns) => {
            runtime.command({
              kind: "carry-provisional-records",
              payload: { chats, standIns },
            });
          },
          carryPendingChatCreations: (creations) => {
            chatCreationInputSeq += 1;
            runtime.command({
              kind: "carry-pending-chat-creations",
              payload: { creations },
            });
          },
          clearPendingChatCreation: (chatId) => {
            chatCreationInputSeq += 1;
            runtime.command({
              kind: "clear-pending-chat-creation",
              payload: { chatId },
            });
          },
          expirePendingChatCreationForCloudRow: (row) => {
            chatCreationInputSeq += 1;
            runtime.command({
              kind: "expire-pending-chat-creation-for-cloud-row",
              payload: { chatId: row.chatId, ownerHostId: row.ownerHostId },
            });
          },

          detachTransport: () => {
            // BEFORE the detach, and it is not merely tidy: a retained buffer
            // keeps serving local-state actions, so this handle lives on with
            // no socket. Its in-flight commands are the ones with nowhere to
            // go, and nothing later in this handle's life settles them.
            endSession("transport-detached");
            namedBodies.detach();
            runtime.detach();
          },
          dispose: () => {
            if (disposed) return;
            unsubscribeAuthUserId?.();
            unsubscribeAuthUserId = null;
            unsubscribeArtifactRecords?.();
            unsubscribeArtifactRecords = null;
            unsubscribeArtifactPages?.();
            laneWrites?.dispose();
            laneWrites = null;
            unsubscribeInstalledArm?.();
            unsubscribeInstalledArm = null;
            disposed = true;
            closeArtifactPages();
            syncRecordHolds();
            // No pane shows the task any more: a first chat still waiting for
            // its row is not drawn as its bot when the task opens again.
            retireNewTaskBotsOf(epicId);
            for (const wait of [...activeRecordsWaits]) wait.cancel();
            carryCutReader.destroy();
            for (const drain of bodyWriterDrains) drain();
            acknowledgedCommentDeletions.clear();
            endSession("disposed");
            // BEFORE dropping the docs, and before the worker goes away: a
            // linger is a bet that the user is coming back to this body, and
            // at dispose that bet is already lost. Waiting it out would hold
            // both sides' state for a full window after everything that could
            // use it is gone - a sixty-second park wearing a UX feature's
            // clothes. Ordering matters: `flushLingering` reads the docs it is
            // settling, so it cannot run after `dropAll`.
            bodyLeases.flushLingering();
            namedBodies.discard("dispose", undefined);
            bodyDocs.dropAll();
            runtime.dispose();
          },

          /**
           * The eight metadata mutations, over `mutation/apply`.
           *
           * Each narrows on its own literal `kind`, which is what lets the
           * answer be typed without an assertion - a generic dispatch over the
           * result union cannot be made to compile without one, at exactly the
           * point where a wrong-shaped answer would be bound to a kind.
           *
           * They became async because the replica is on another thread; every
           * caller is a handler or a promise arm and none reads one during
           * render, which was checked call site by call site before this
           * landed.
           */
          beginRenameMutation: async (nodeId, nextTitle) => {
            // Marked BEFORE the stamp is sent: the worker republishes the
            // optimistic projection before it answers, so a mark taken after
            // the answer would leave a window in which a persisting reader
            // (`rename-in-flight.ts`) sees the overlay with no mark on it.
            const release = markRenameInFlight(epicId, nodeId);
            let result: EpicMutationResult;
            try {
              result = await applyMutation({
                kind: "begin-rename",
                request: { nodeId, title: nextTitle },
              });
            } catch (cause: unknown) {
              release();
              throw cause;
            }
            const requestId =
              result.kind === "begin-rename" ? result.value.requestId : null;
            if (requestId === null) {
              release();
              return null;
            }
            renamesInFlight.set(requestId, {
              nodeId,
              title: nextTitle,
              release,
            });
            return requestId;
          },
          beginEpicTitleMutation: async (nextTitle) => {
            const result = await applyMutation({
              kind: "begin-epic-title",
              request: { title: nextTitle },
            });
            return result.kind === "begin-epic-title"
              ? result.value.requestId
              : null;
          },
          beginReparentMutation: async (nodeId, newParentId) => {
            const result = await applyMutation({
              kind: "begin-reparent",
              request: { nodeId, newParentId },
            });
            return result.kind === "begin-reparent"
              ? result.value.requestId
              : null;
          },
          retirePendingMutation: async (requestId, outcome) => {
            const result = await applyMutation({
              kind: "retire-pending",
              request: { requestId, outcome },
            });
            const rename = renamesInFlight.get(requestId);
            if (rename !== undefined) {
              renamesInFlight.delete(requestId);
              // "landed" is proof the host holds the title, so the mark can
              // go now. "failed" drops the overlay on the worker, which
              // republishes before it answers - but that projection reaches
              // this store on its own path, not ordered against the answer,
              // so the mark holds until the refused title has actually left
              // the projection.
              if (
                outcome === "landed" ||
                projectedNodeTitle(get(), rename.nodeId) !== rename.title
              ) {
                rename.release();
              } else {
                const unsubscribe = api.subscribe((state) => {
                  if (
                    projectedNodeTitle(state, rename.nodeId) === rename.title
                  ) {
                    return;
                  }
                  unsubscribe();
                  rename.release();
                });
              }
            }
            return result.kind === "retire-pending"
              ? result.value.retired
              : false;
          },
          isLatestRenameStamp: async (nodeId, requestId) => {
            const result = await applyMutation({
              kind: "is-latest-rename-stamp",
              request: { nodeId, requestId },
            });
            return result.kind === "is-latest-rename-stamp"
              ? result.value.latest
              : false;
          },
          // Answered from the MAIN-SIDE docs. Both stay SYNCHRONOUS, which
          // is the whole reason the hot half is on this thread: a
          // `Y.XmlFragment` is what Tiptap binds to by reference and cannot
          // become a promise at the binding site.
          getArtifactFragment: (artifactId) => {
            if (servesRetiredRoom(artifactId)) return null;
            const docKey = get().getArtifactBodyDocKey(artifactId);
            return docKey === null
              ? null
              : bodyDocs.fragment(docKey, artifactId);
          },
          getArtifactBodyAwareness: (artifactId) => {
            if (servesRetiredRoom(artifactId)) return null;
            const docKey = get().getArtifactBodyDocKey(artifactId);
            return docKey === null ? null : bodyDocs.awareness(docKey);
          },
          getArtifactBodyAvailability: (artifactId) =>
            // Zero new payload: the runtime's own implementation was already a
            // projection read - `sink.read().artifactRooms.stateByArtifactId[id]
            // ?? "unavailable"` (`epic-bodies-replica.ts:411`). This is the same
            // expression against the same slice, one layer up, so the value and
            // its default are identical rather than merely equivalent. A retired
            // room is ready there, and is not this document.
            servesRetiredRoom(artifactId)
              ? "unavailable"
              : (get().artifactRooms.stateByArtifactId[artifactId] ??
                "unavailable"),
          retryArtifactBody: (artifactId) => {
            if (sessionEndedReason !== null) return;
            runtime.command({
              kind: "retry-artifact-body",
              payload: { artifactId },
            });
            if (get().installedArm === "lanes") namedBodies.retry(artifactId);
          },
          isArtifactBodyReconnecting: (artifactId) => {
            const state = get();
            if (state.installedArm !== "lanes") return false;
            const { reconnectingByArtifactId, docGuidByArtifactId } =
              state.artifactRooms;
            const expected = docGuidByArtifactId?.[artifactId];
            return (
              reconnectingByArtifactId?.[artifactId] === true ||
              namedBodies.isReconnecting(artifactId) ||
              (expected !== undefined &&
                bodyDocs.has(artifactId) &&
                bodyDocs.docGuid(artifactId) !== expected)
            );
          },
          getArtifactBodyDocKey: (artifactId) => {
            // The runtime's own rule, against projected inputs: the lanes arm
            // keys the tier by artifact id, `@1` keys it by the artifact's
            // ROOM. `artifactRoomId` is already projected (`types.ts:46`) with
            // the same `length > 0` guard the doc read applies.
            const state = get();
            if (state.installedArm === "lanes") return artifactId;
            if (!Object.hasOwn(state.artifacts.byId, artifactId)) return null;
            const roomId = state.artifacts.byId[artifactId].artifactRoomId;
            return roomId !== null && roomId.length > 0 ? roomId : null;
          },
          /**
           * SYNCHRONOUS on the way in, asynchronous underneath.
           *
           * The caller is a `useLayoutEffect` that must return its cleanup
           * immediately (`lib/epic-selectors.ts:1147-1150`), so this cannot
           * become a promise. The materialize it starts is a bridge call, so
           * the grant arrives later - which makes RELEASE-BEFORE-GRANT a real
           * ordering: a tile unmounted before its materialize resolves must
           * still release the lease the grant is about to hand it, or the room
           * never cools.
           */
          acquireArtifactBodyLease: (artifactId) => {
            reopenHeldBody?.(artifactId);
            // The layout-effect holder is an EDITOR mount, which is exactly
            // the bet the cooldown is for.
            const lease = acquireResidentBodyLease(artifactId, "linger");
            // HANDLED, not ignored, and CLASSIFIED rather than blanket. This
            // caller has no residency question - it is holding the room open
            // for an editor that binds the fragment by reference and re-reads
            // it on the residency bump - so an unavailable body, a released
            // lease and a torn-down session are all ordinary here, and every
            // one of them arrives as `ArtifactBodyUnavailableError` (a disposed
            // bridge included, mapped at the acquire above). Attaching a
            // handler is what keeps those from surfacing as unhandled
            // rejections for every tile that opens a body the host cannot
            // serve; the promise still carries the rejection to
            // `acquireResidentArtifactBodyLease`'s own callers.
            //
            // A `BridgeCallError` or a `BridgeResponseMismatchError` is none of
            // those - it is a real transport fault - and swallowing all of them
            // alike made each one invisible. Same rule the lease bridge already
            // applies to a body that answers byteless while its room reads
            // ready: report it, because the failure it produces is a tile that
            // never fills in, with nothing in any log.
            lease.resident.catch((cause: unknown) => {
              if (cause instanceof ArtifactBodyUnavailableError) return;
              appLogger.warn("[epic] artifact body lease failed", {
                epicId,
                artifactId,
                error: cause instanceof Error ? cause.name : "unknown",
                message: cause instanceof Error ? cause.message : String(cause),
              });
            });
            return lease.release;
          },
          acquireResidentArtifactBodyLease: (artifactId, retention) =>
            acquireResidentBodyLease(artifactId, retention),
          readArtifactTitle: (artifactId) => {
            // Artifacts first, then chats, falling through on ENTRY PRESENCE:
            // an entry with an empty title still answers.
            const state = get();
            if (Object.hasOwn(state.artifacts.byId, artifactId)) {
              return state.artifacts.byId[artifactId].title;
            }
            if (Object.hasOwn(state.chats.byId, artifactId)) {
              return state.chats.byId[artifactId].title;
            }
            return null;
          },
        };
      },
      {
        ...basePersistOptions(openEpicKey(userId, epicId)),
        storage: createJSONStorage(() => settingStorage),
        partialize: (state): PersistedSlice => ({
          lastFocusedArtifactId: state.lastFocusedArtifactId,
          lastFocusedThreadId: state.lastFocusedThreadId,
        }),
      },
    ),
  );

  // The worker's projector folds on this and has no other source for it, so
  // it is pushed at construction rather than waited for: a session built
  // before the auth profile hydrates would otherwise project its first frames
  // for a null user, which is the fail-OPEN direction - foreign rows visible.
  //
  // Read from the AUTH STORE, not from `options.userId`. The two are the same
  // value in production and are not the same FACT: `options.userId` is the
  // identity persisted state is namespaced under, while the projector's
  // question is who is signed in right now - which is what the subscription
  // below tracks. Pushing the option instead made a caller that namespaces by
  // nothing (every test harness) start the worker with no viewer, and a null
  // viewer hides nothing.
  runtime.currentUser(lastExternalViewer, externalViewerEpoch);

  // A record answered on the index lane reaches the writers' authority as a
  // projected one does with the frame that carries it. Off the lanes arm the
  // projection holds every record, so an index answer changes none of them.
  unsubscribeArtifactRecords =
    options.artifactRecords?.subscribe(() => {
      if (!disposed && store.getState().installedArm === "lanes")
        refreshWriterAuthority();
    }) ?? null;
  // Held for this handle's life, whatever surface draws the writes.
  laneWrites =
    options.artifactRecords === undefined
      ? null
      : createLaneWriteOverlay({
          records: options.artifactRecords,
          oldestCopy: (artifactId) => {
            const pages = artifactPages?.store.getState();
            return pages === undefined
              ? null
              : oldestArtifactCopy(pages.cache, artifactId);
          },
          destinationLags: (parentId, committedSeq, folderPath) => {
            const pages = artifactPages?.store.getState();
            return (
              pages !== undefined &&
              artifactDestinationLags(
                pages.cache,
                parentId,
                committedSeq,
                folderPath,
              )
            );
          },
          scheduler: bodyScheduler,
          scope: () => {
            const mode = store.getState().artifactRecordMode;
            return taskArtifactModeUsesIndex(mode)
              ? { authorityEpoch: mode.authorityEpoch, cycle: mode.cycle }
              : null;
          },
          publish: (indexWrites) => {
            if (!disposed) store.setState({ indexWrites });
          },
          observe: (evidence) => {
            runtime.command({ kind: "observe-lane-pins", payload: evidence });
          },
        });
  if (hostId === POOL_HOST_ID) {
    unsubscribeArtifactPages = artifactPages?.store.subscribe(
      ({ scope, cache }, previous) => {
        if (
          scope !== null &&
          cache.revision !== null &&
          cache !== previous.cache
        )
          laneWrites?.notePublication(
            scope.authorityEpoch,
            cache.revision.published,
          );
      },
    );
  }
  // What draws them has left them already: it asks the same state.
  const unsubscribeChatsAhead = store.subscribe((state) => {
    if (state.accessLost || state.epicDeleted !== null) {
      unsubscribeChatsAhead();
      chatsAhead.close();
    } else if (state.chatRecordListFailed) {
      chatsAhead.fail();
    } else if (state.chatRecordListAuthoritative) {
      chatsAhead.settle();
    }
  });
  // The arm decides where records come from and which pins are held for them.
  unsubscribeInstalledArm = store.subscribe((state, previous) => {
    if (disposed || state.installedArm === previous.installedArm) return;
    syncRecordHolds();
    refreshWriterAuthority();
  });
  unsubscribeAuthUserId = useAuthStore.subscribe((state) => {
    const nextUserId = state.profile?.userId ?? null;
    if (nextUserId === lastExternalViewer || disposed) return;
    lastExternalViewer = nextUserId;
    externalViewerEpoch += 1;
    externalFactsTrusted = false;
    chatsAhead.close();
    const current = store.getState();
    store.setState({
      chats: withoutExternalFacts(current.chats),
      chatRecords: withoutExternalFacts(current.chatRecords),
    });
    // An answer scoped to the previous viewer cannot authorize absence for the
    // next one. The viewer-keyed query will set this again when its own result
    // is applied.
    //
    // Through the runtime, never `store.setState` directly: this is a PROJECTED
    // field, so the sink holds the value its own change gate compares against.
    // Writing it here would leave the two disagreeing, and the gate would then
    // refuse to restore the flag the store had cleared.
    // FIRST, before every command below: `republish-records-for-current-user`
    // re-derives the record slices for "the current user", and the worker's
    // answer to that question is whatever this last pushed. Pushing after
    // would rebuild them for the identity being replaced.
    if (nextUserId !== userId)
      namedBodies.discard("revoke", sendBodyBindingFence);
    runtime.currentUser(nextUserId, externalViewerEpoch);
    runtime.command({
      kind: "mark-chat-records-not-authoritative",
      payload: {},
    });
    chatRecordListAnswerSequence.setState(0);
    store.setState({
      chatRecordListFailed: false,
      poolChatList: null,
      chatPublicationRedirectRevision: null,
      chatPublicationRedirectRevisionSupported: null,
      chatPublicationTargetCoverage: [],
      // Every row the previous viewer's list served, and its public id, goes
      // now: the next viewer's chips match only what its own list serves.
      chatRecordRefs: chatRecordRefsForNewViewer(
        store.getState().chatRecordRefs,
      ),
    });
    // Re-derive the record slices from the RETAINED raw rows, then re-project.
    // The slices are built for one owner (a `byId` keyed on `chatId` can hold
    // no more), so a user switch has to rebuild them rather than merely
    // re-filter downstream - a re-projection alone would keep serving the
    // previous identity's selection. This is what makes the ingest-time owner
    // selection safe.
    runtime.command({
      kind: "republish-records-for-current-user",
      payload: {},
    });
    runtime.command({ kind: "reproject-for-viewer-change", payload: {} });
  });

  // No `start()` here. The worker's composition root calls `runtime.start()`
  // itself, after `installCore` and before it answers `ready` - so by the time
  // this store exists the runtime is already projecting.

  return {
    epicId,
    userId,
    hostId,
    ...(artifactPages === undefined ? {} : { artifactPages }),
    getBodyWriteBinding,
    bindOwedBodyWork: (resolve) => {
      resolveBodyWork = resolve;
    },
    bindPlacingNotes: (note) => {
      notePlacing = note;
    },
    observeBodyCuts: (observer) => namedBodies.observeBodyCuts(observer),
    hasUnattributedWork: () => {
      return (
        (workerReplicaIsDirty &&
          !store.getState().locallyDivergentRoomIds?.length) ||
        refusedBodyUpdateDocKeys.size > 0 ||
        pendingBodyUpdateCallCountByGeneration.size > 0 ||
        namedBodies.hasUncapturedRendererWork(() => true)
      );
    },
    hasUnsyncableBodyWork: () => {
      return (
        refusedBodyUpdateDocKeys.size > 0 ||
        pendingBodyUpdateCallCountByGeneration.size > 0 ||
        namedBodies.hasUncapturedRendererWork(() => true)
      );
    },
    readOwedBodyCuts: (artifactId) => namedBodies.readOwedBodyCuts(artifactId),
    onHeldBodyReopen: (reopen) => {
      reopenHeldBody = reopen;
    },
    holdBodyInstallsUntil: (restored) => {
      const gate = restored.then(
        () => undefined,
        () => undefined,
      );
      bodyRestoreGate = gate;
      void gate.then(() => {
        if (bodyRestoreGate === gate) bodyRestoreGate = null;
      });
    },
    restoreHeldBodyEdits: (artifactId, edits, limitMs) => {
      const openingBefore = openings.get(artifactId);
      const end = { at: bodyClock.monotonicNow() + limitMs };
      restoreEnds.set(artifactId, end);
      const release = holdBodyForRestore(artifactId);
      const restored = namedBodies.restore(artifactId, edits);
      void restored.placed.then(() => {
        if (restoreEnds.get(artifactId) === end) restoreEnds.delete(artifactId);
        release();
      });
      return {
        ...restored,
        // A document given up before it was shown is waited for again.
        waitForDocument: (arrived) => {
          const opening = openings.get(artifactId);
          return namedBodies.displayed(artifactId) !== null ||
            (opening !== undefined &&
              ((!opening.answered && opening.stillOpening()) ||
                (opening !== openingBefore && opening.installed())))
            ? null
            : documentArrivals.wait(artifactId, arrived);
        },
      };
    },
    readLateBodyRecords,
    waitForBodyInput: (artifactId, idle) => {
      let stops: (() => void)[] = [];
      const stop = () => {
        for (const release of stops.splice(0)) release();
      };
      const watch = (): boolean => {
        stop();
        const composing = registeredBodyEditors(artifactId).filter((editor) =>
          editor.composing(),
        );
        if (composing.length === 0) return false;
        const settled = () => {
          if (!watch()) idle();
        };
        const changed = (epic: string, user: string | null) => {
          if (epic === epicId && user === userId) settled();
        };
        mountedBodyEditorObservers.add(changed);
        stops = [
          ...composing.map((editor) => editor.onInputSettled(settled)),
          () => {
            mountedBodyEditorObservers.delete(changed);
          },
        ];
        return true;
      };
      return watch() ? stop : null;
    },
    // eslint-disable-next-line max-params -- Revalidate the same held binding and accounted cuts at install.
    readRendererBodyTail: (
      artifactId,
      binding,
      target,
      prefixCuts,
      priorCuts,
    ) => {
      if (
        getBodyWriteBinding() !== binding ||
        !isSameCarryTarget(namedBodies.displayed(artifactId), target) ||
        namedBodies.hasMissingRendererBasis(artifactId)
      ) {
        return null;
      }
      const accounted = new Set([...prefixCuts, ...priorCuts]);
      const tail = namedBodies
        .readOwedBodyCuts(artifactId)
        .filter((cut) => !accounted.has(cut));
      return tail.every(
        (cut) =>
          cut.binding === binding && cut.attachment === target.attachment,
      )
        ? tail
        : null;
    },
    captureBodyCut: (cut) => carryCutReader.captureCut(cut),
    hasAcknowledgedBodyCarry: namedBodies.hasAcknowledgedCarry,
    readAcknowledgedBodyCarry: (artifactId) =>
      namedBodies.readAcknowledgedCarry((key) => key === artifactId),
    readAcknowledgedCarryRevision: (artifactId) =>
      namedBodies.acknowledgedCarryRevision(artifactId),
    getBodyTarget,
    getDisplayedBodyTarget: (docKey) => namedBodies.displayed(docKey),
    documentStreamMinor,
    setArtifactPublishedSeqDemand: (artifactId, need) =>
      runtime.command({
        kind: "artifact-published-seq-demand",
        payload: { artifactId, need },
      }),
    bodiesOnChain,
    inheritBodiesOnChain: (artifactIds) => {
      for (const artifactId of artifactIds)
        inheritedBodiesOnChain.add(artifactId);
    },
    bodyProgressDestination,
    registerBodyWriter,
    registerBodyEditorInstall: (artifactId, editor) => {
      const registration = { epicId, userId, artifactId, editor };
      mountedBodyEditors.add(registration);
      for (const listener of [...mountedBodyEditorObservers])
        listener(epicId, userId, artifactId);
      return () => {
        if (!mountedBodyEditors.delete(registration)) return;
        forgetUnmountedWriter(artifactId);
        for (const listener of [...mountedBodyEditorObservers])
          listener(epicId, userId, artifactId);
      };
    },
    readBodyEditorHandoffs: registeredBodyEditors,
    observeMountedBody,
    refreshDisplayedWriterAuthority: () => {
      const state = storeApi?.getState();
      if (state === undefined) return;
      // Canceling a move can leave a terminally refused editor without a
      // successor even though the worker has no further frame to publish.
      if (state.installedArm === "lanes") namedBodies.updateProofs();
      refreshWriterAuthority();
    },
    confirmedArtifactRecord: (artifactId) => {
      const pinned = pinnedArtifactRecordOf(store.getState(), artifactId);
      if (pinned === null) return null;
      const grant = grantedRecords.get(artifactId);
      if (grant?.state === "live") return grant;
      const shown = shownBodyViews.get(artifactId)?.at(-1);
      if (shown !== undefined) return { state: "live", kind: shown.kind };
      return grant ?? pinned;
    },
    pinnedArtifactRecordIn: (_state, artifactId) => {
      const records = options.artifactRecords;
      if (records === undefined) return null;
      const record = records.read(artifactId);
      // A negative answer proves absence only under the confirmation that
      // holds now: one kept across a dropped confirmation is stale.
      return (record?.state === "unknown" || record?.state === "deleted") &&
        !records.answerConfirmed(artifactId)
        ? PENDING_ARTIFACT_RECORD
        : record;
    },
    holdArtifactRecord: (artifactId) =>
      options.artifactRecords?.hold(artifactId) ?? NO_RECORD_HOLD,
    refreshArtifactRecord: (artifactId) => {
      options.artifactRecords?.refreshNegative(artifactId);
    },
    subscribeArtifactRecords: (listener) =>
      options.artifactRecords?.subscribe(listener) ?? NO_RECORD_HOLD,
    setExternalDisplayedWriterLoss: (artifactId, lost) => {
      const state = storeApi?.getState();
      if (state === undefined) return;
      if (lost) {
        if (externalWriterLoss.has(artifactId)) return;
        externalWriterLoss.set(
          artifactId,
          state.displayedWriterByArtifactId[artifactId],
        );
        storeApi?.setState({
          displayedWriterByArtifactId: {
            ...state.displayedWriterByArtifactId,
            [artifactId]: "lost",
          },
        });
        return;
      }
      if (!externalWriterLoss.has(artifactId)) return;
      const previous = externalWriterLoss.get(artifactId);
      externalWriterLoss.delete(artifactId);
      const restored = { ...state.displayedWriterByArtifactId };
      if (previous === undefined) delete restored[artifactId];
      else restored[artifactId] = previous;
      storeApi?.setState({
        displayedWriterByArtifactId: displayedWriterProjection(
          { ...state, displayedWriterByArtifactId: restored },
          {},
          [artifactId],
        ),
      });
    },
    mountedBodyIds: () => [
      ...new Set([
        ...viewedBodies.keys(),
        ...[...mountedBodyEditors]
          .filter(
            (entry) =>
              entry.epicId === epicId &&
              entry.userId === userId &&
              ownsMountedBodyEditor(entry.artifactId),
          )
          .map((entry) => entry.artifactId),
      ]),
    ],
    onMountedBodiesChanged: (listener) => {
      viewedBodyListeners.add(listener);
      return () => {
        viewedBodyListeners.delete(listener);
      };
    },
    pauseBodySending,
    retainMountedBody: (artifactId) =>
      namedBodies.retainMountedBody(artifactId),
    mountedBodyOwesWork: (artifactId) =>
      namedBodies.mountedBodyOwesWork(artifactId),
    mountedBodyOwesUnacknowledgedWork: (artifactId) =>
      namedBodies.mountedBodyOwesUnacknowledgedWork(artifactId),
    readBodyDelivery: (artifactId) => namedBodies.readDelivery(artifactId),
    undeliveredBodyIds: () => namedBodies.undeliveredKeys(),
    observeBodyDelivery: (listener) => namedBodies.observeDelivery(listener),
    hasPendingBodyApplication: () => pendingBodyApplications.size > 0,
    pinBodyCarry,
    body: {
      onBodyCutCoverage: (coverage) =>
        namedBodies.noteBodyCutCoverage(coverage),
      onBodyOffered: (offered) => namedBodies.noteBodyOffered(offered),
      onPlacedRefused: ({ docKey, docGuid }) => {
        if (bodyDocs.docGuid(docKey) === docGuid) bodyDocs.abandon(docKey);
        refusedPlacings.set(docKey, docGuid);
        bodyProgressDestinations.get(docKey)?.onPlacedRefused(docGuid);
      },
      onWorkerLost: () => {
        releasePagedWrites();
        bodyWorkerLost = true;
        for (const drain of bodyWriterDrains) drain();
        if (namedBodies.workerLost()) workerReplicaIsDirty = true;
        publishDirtyState();
      },
      applyDocUpdate: (
        docKey,
        update,
        docGuid,
        attachment: AttachmentId | undefined,
      ) => {
        if (attachment !== undefined && docGuid !== null) {
          namedBodies.receive(docKey, {
            source: { docGuid, attachment },
            kind: "update",
            bytes: update,
          });
          const target = getBodyTarget(docKey);
          if (target?.attachment === attachment && target.docGuid === docGuid)
            bodyProgressDestinations.get(docKey)?.onAuthorityUpdate();
          return;
        }
        if (bodyDocs.docGuid(docKey) === docGuid) {
          bodyDocs.applyRemote(docKey, update);
        }
      },
      applyAwareness: (
        docKey,
        frame,
        docGuid,
        attachment: AttachmentId | undefined,
      ) => {
        if (attachment !== undefined && docGuid !== null) {
          namedBodies.receive(docKey, {
            source: { docGuid, attachment },
            kind: "awareness",
            bytes: frame,
          });
          return;
        }
        if (bodyDocs.docGuid(docKey) === docGuid) {
          bodyDocs.applyRemoteAwareness(docKey, frame);
        }
      },
    },
    projection: {
      // A cheap envelope check, which the contract explicitly allows: both
      // ends ship in one bundle graph, so this distinguishes a slice from a
      // FOREIGN payload rather than re-validating a shape the compiler
      // already agreed on.
      accept: (value) => (isProjectionPatch(value) ? value : null),
      apply: (value, revision) => {
        if (disposed) return;
        if (value.snapshotAppliedAt === undefined) {
          applyProjection(value, revision);
          return;
        }
        const { snapshotAppliedAt, ...patch } = value;
        markTaskGate(
          epicId,
          store,
          "workerAppliedMs",
          snapshotAppliedAt - performance.timeOrigin,
        );
        markTaskGate(epicId, store, "projectionReceivedMs", performance.now());
        applyProjection(patch, revision);
      },
      reject: (reason, revision) => {
        appLogger.warn("[open-epic] dropped a projection publication", {
          epicId,
          reason,
          revision,
        });
      },
    },
    store,
    dispose: () => {
      store.getState().dispose();
    },
    detachTransport: () => {
      store.getState().detachTransport();
    },
    hotArtifactRoomIdsForTests: () => bodyDocs.residentDocKeys(),
    requestFreshSnapshot: () => {
      store.getState().requestFreshSnapshot();
    },
    wakeTransport: () => {
      store.getState().wakeTransport();
    },
    isClean: () => {
      const state = store.getState();
      return (
        state.snapshotLoaded &&
        !state.isDirty &&
        !state.writeCommands.some(epicWriteCommandOwesWork) &&
        state.hostTransportStatus === "open" &&
        !hasUnprovenArtifactBody(
          state.artifactRooms,
          state.isArtifactBodyReconnecting,
        )
      );
    },
  };
}
