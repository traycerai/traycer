/**
 * What each plane of the epic runtime PUBLISHES.
 *
 * Plain serializable objects, every one - no `Y.Doc`, no `Awareness`, no store
 * handle, nothing that cannot survive a structured clone. That is the property
 * the worker relocation rests on, and the reason the live-Y escape hatches
 * (`getArtifactFragment`, `getArtifactBodyAwareness`) are runtime METHODS
 * rather than projected fields: a fragment reference is exactly what a
 * projection may not carry.
 *
 * Field names match `OpenEpicState` one-for-one so the zustand adapter can
 * deliver a projection with `setState(projection)` and nothing in between has
 * to translate. That is a deliberate coupling in ONE direction: the runtime
 * names these fields, and the store shape follows. Nothing here imports the
 * store, which is what finally breaks the projector's circular import.
 */
import {
  EMPTY_OCCUPIED_WRITE_FIELDS,
  type OccupiedWriteFields,
} from "../write-field-key";
import type { EpicAdapterArm } from "./epic-adapter-selection";
import type { EpicArtifactsChanged } from "@traycer/protocol/host/epic/index-read";
import type { EpicArtifactPair } from "@traycer/protocol/host/epic/artifact-pair";
import {
  EMPTY_CHAT_MIGRATION_SLICE,
  type ChatMigrationSlice,
} from "./chat-migration-slice";
import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import type { RefusedChange } from "@traycer/protocol/host/epic/refused-changes";
import type {
  EpicArtifactSync,
  EpicConversionLoss,
} from "@traycer/protocol/host/epic/status-subscribe";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  EpicCloudFreshness,
  EpicCloudSyncStatus,
  EpicDurabilityPauseReasonV15,
  EpicDurabilityStatusV15,
  EpicLocalProtection,
  EpicMigrationPhase,
  EpicPromotionState,
} from "@traycer/protocol/host/epic/subscribe";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { EpicDeletedAttribution } from "@traycer-clients/shared/epic/epic-status";
import type {
  AdoptedCommand,
  CommandRecord,
} from "@traycer-clients/shared/replica-runtime";
import type {
  ArtifactRoomsSlice,
  ChatRetractions,
  ChatsSlice,
  CommentThreadsSlice,
  EpicProjectedSlices,
  RecordStandIns,
} from "../types";
import type { EpicWriteCommandIntent } from "./epic-write-command";
import type { EpicWriteAdoptionProof } from "./epic-write-adoption-baseline";
import {
  EMPTY_ARTIFACT_ROOM_DIRTY,
  EMPTY_ARTIFACT_ROOMS_SLICE,
  EMPTY_CHATS_SLICE,
  EMPTY_COMMENT_THREADS_SLICE,
  EMPTY_PROJECTED_SLICES,
  EMPTY_RECORD_STAND_INS,
} from "../types";

export interface PoolReplacementWriteEvidence {
  /** The write as the fence listed it. */
  readonly command: AdoptedCommand<EpicWriteCommandIntent>;
  readonly dispatch: "not-sent" | "sent-or-possibly-sent";
  readonly baseline: EpicWriteAdoptionProof | null;
  /**
   * How the write has ended since the fence, `null` while it is pending. Kept
   * here once it ends, so it still orders the writes behind it at the swap
   * after the person dismisses it.
   */
  readonly ended: Exclude<
    CommandRecord<EpicWriteCommandIntent>["state"],
    "pending"
  > | null;
  /**
   * For a lane write, the values its proof confirms earlier writes committed
   * (`LaneAdoptionProof.confirmedTargets`), whether or not it can carry: if
   * it commits after the fence, they pass to the writes behind it with its
   * own target.
   */
  readonly confirmed: readonly (string | number | null)[];
}

export interface SnapshotFetchError {
  readonly code: FatalErrorDetails["code"];
  readonly message: string;
  /**
   * Direction-aware version-skew signal, carried through only for an
   * `INCOMPATIBLE` close — `null` for every other fatal code. See
   * `describeVersionSkew` (`@/lib/host/version-skew-copy`).
   */
  readonly upgradeGuidance: FatalErrorDetails["upgradeGuidance"];
  readonly clientCompatibilityRequirement?: FatalErrorDetails["clientCompatibilityRequirement"];
  /** The local-store repair copy is carried separately from the error text. */
  readonly localStoreRemedy?: string;
  /** The relay withdrew this host's access. This alone does not imply a destroyed sandbox. */
  readonly hostAccessRevoked?: true;
  /** A non-retryable rejection on a stream that had already opened, without a sign-in verdict. */
  readonly rejectedAfterAdmission?: true;
}

/**
 * Per-epic major-migration slice. The renderer's modal reads these fields
 * directly; the host owns the transitions:
 *
 * - `idle`    - no migration observed, or the snapshot has landed.
 * - `running` - host emitted `migrationStarted`. `phase` carries the
 *   active step and `chunksDone`/`chunksTotal` give the upload fraction
 *   (placeholder `0/1` for prepare/finalize so the modal can pick a
 *   spinner).
 * - `error`   - the stream closed with a fatal error after a migration
 *   started, or the host explicitly reported the migration failed.
 * - `not-allowed` - the epic needs a major migration but the caller lacks the
 *   owner/editor access required to perform it. Terminal and NOT retryable
 *   (unlike `error`): the modal asks an owner/editor to open the epic instead.
 */
export type EpicMigrationStatus = "idle" | "running" | "error" | "not-allowed";
export interface EpicMigrationSlice {
  readonly status: EpicMigrationStatus;
  readonly failureCode?: string;
  readonly waitingForConnection?: boolean;
  readonly waitingFor?: "removal";
  /** Retry was pressed, and the host has not said yet that it runs again. */
  readonly retryIsUnanswered?: true;
  readonly phase: EpicMigrationPhase | null;
  readonly chunksDone: number;
  readonly chunksTotal: number;
}

/**
 * Shared identity for "nothing retracted", so a session that never sees a
 * removal - every session, almost always - hands the same reference to every
 * subscriber and re-renders nobody.
 */
export const EMPTY_CHAT_RETRACTIONS: ChatRetractions = Object.freeze({});

export const IDLE_MIGRATION_SLICE: EpicMigrationSlice = {
  status: "idle",
  phase: null,
  chunksDone: 0,
  chunksTotal: 0,
};

export const ERROR_MIGRATION_SLICE: EpicMigrationSlice = {
  status: "error",
  phase: null,
  chunksDone: 0,
  chunksTotal: 0,
};

export const NOT_ALLOWED_MIGRATION_SLICE: EpicMigrationSlice = {
  status: "not-allowed",
  phase: null,
  chunksDone: 0,
  chunksTotal: 0,
};

// ─── Records plane ────────────────────────────────────────────────────────

/**
 * The record plane's read model.
 *
 * Extends {@link EpicProjectedSlices} rather than sitting beside it because the
 * projected slices ARE this plane's projection - the record tables, the
 * snapshot metadata and the divergence triple are the same plane's answer about
 * the same rows, and splitting them across two sinks would let a consumer
 * observe a projection built from record rows the mirrored copy does not show
 * yet.
 */
export interface EpicRecordsProjection extends EpicProjectedSlices {
  /**
   * The host's store-backed chat records (`epic.listChatRecords`), as last
   * served. Empty in doc-only mode: an older host that lacks the method, or
   * before the first response lands.
   */
  readonly chatRecords: ChatsSlice;
  /**
   * Whether `epic.listChatRecords` has produced an answer this session.
   * Missing rows are not deletion evidence until this is true.
   */
  readonly chatRecordListAuthoritative: boolean;
  /**
   * The {@link EpicControlProjection.statusCycle} the last applied list answer
   * was asked under. `null` before the first, and after one the table held a
   * row back from. The list is whole now only while the two are equal.
   */
  readonly chatRecordListCycle: number | null;
  /**
   * The record table's ingest counter, projected.
   *
   * A caller captures one of these before issuing a list RPC and compares it
   * after, to tell "my response is still the newest thing that happened" from
   * "a delta landed while I was in flight". That is a READ of replica state,
   * so it belongs in the projection rather than in a synchronous call into the
   * replica - which is what it was.
   *
   * Published from the ONE `publish` helper rather than from each ingest path:
   * the counter moves inside the record table, and a patch that had to name it
   * at every call site would go stale the first time somebody added a path.
   */
  readonly chatIngestSeq: number;
  /**
   * The record tables' INCOMPLETE-APPLY counters, projected alongside the
   * ingest ones and from the same `publish` helper.
   *
   * A revision-gated list read can answer `unchanged`, which re-serves no rows
   * at all - so the client may only claim to hold what an answer described when
   * it actually took every row that answer carried. These counters move when it
   * did not (the request-time fence held a row back), and the poll's stamp
   * holder drops any stamp it captured before the move, which makes the next
   * read a full snapshot. See `RecordTable.snapshotIncompleteSeq`.
   */
  readonly chatSnapshotIncompleteSeq: number;
  /**
   * The DELTA half of the same rule: a push delta introduced a row this table
   * cannot fully state (a chat with no home).
   *
   * Projected separately from the snapshot counters because the repair is
   * different - a delta has no dispatch to bind a stamp to, so a move here is
   * treated as a revision gap (drop the stamp, re-read once) rather than as a
   * reason to refuse a dispatch-bound one. See
   * `RecordTable.deltaIncompleteSeq`.
   */
  readonly chatDeltaIncompleteSeq: number;
  /** Chats the record plane RETRACTED while this session was open, and why. */
  readonly chatRetractions: ChatRetractions;
  /**
   * Whether this session's chat table holds any creation open. A swap reads
   * the creations themselves from the worker only when this is true, so a swap
   * with nothing pending waits for nothing.
   */
  readonly holdsPendingChatCreations: boolean;
  /** The rows the record slices show that are not records - see `RecordStandIns`. */
  readonly recordStandIns: RecordStandIns;
  /**
   * Comment threads as the RECORDS LANE serves them, grouped by artifact.
   *
   * Empty on every legacy connection, and that is this arm's true value rather
   * than a placeholder: `epic.subscribe@1` carries no comment records at all,
   * so `epic.listCommentThreads` is the only source there. The lane path fills
   * it, the poll remains the cold-read path on BOTH, and a consumer prefers
   * whichever source has said something about the artifact in hand.
   *
   * Absence of an artifact key is NOT emptiness - see `CommentThreadsSlice`.
   */
  readonly commentThreads: CommentThreadsSlice;
  readonly snapshotMeta: SnapshotMetaEpic | null;
  readonly snapshotLoaded: boolean;
  /**
   * Whether the records are the last ones known, kept while the task loads
   * again. Never true together with `snapshotLoaded`. See `task-reload.ts`.
   */
  readonly reloading: boolean;
  /**
   * Renderer-local divergence: this replica holds root or body bytes the host
   * has not acknowledged. Leg (iv) of the sync indicator's inputs, and NOT the
   * host's own durability (that is {@link EpicControlProjection.rootDirty}).
   */
  readonly isDirty: boolean;
  readonly locallyDivergentRoomIds: readonly string[] | null;
  readonly localRootEditRevision: number;
  readonly dirtyWatermarkStateVectorBase64: string | null;
  readonly latestHostStateVectorBase64: string | null;
  readonly unsyncedQueueSize: number;
  /** Pending and terminal-unacknowledged write commands, in issue order. */
  readonly writeCommands: readonly CommandRecord<EpicWriteCommandIntent>[];
  readonly occupiedWriteFields: OccupiedWriteFields;
}

export const EMPTY_RECORDS_PROJECTION: EpicRecordsProjection = Object.freeze({
  ...EMPTY_PROJECTED_SLICES,
  chatRecords: EMPTY_CHATS_SLICE,
  chatRecordListAuthoritative: false,
  chatRecordListCycle: null,
  chatIngestSeq: 0,
  chatSnapshotIncompleteSeq: 0,
  chatDeltaIncompleteSeq: 0,
  chatRetractions: EMPTY_CHAT_RETRACTIONS,
  holdsPendingChatCreations: false,
  recordStandIns: EMPTY_RECORD_STAND_INS,
  commentThreads: EMPTY_COMMENT_THREADS_SLICE,
  snapshotMeta: null,
  snapshotLoaded: false,
  reloading: false,
  isDirty: false,
  locallyDivergentRoomIds: [],
  localRootEditRevision: 0,
  dirtyWatermarkStateVectorBase64: null,
  latestHostStateVectorBase64: null,
  unsyncedQueueSize: 0,
  writeCommands: Object.freeze([]),
  occupiedWriteFields: EMPTY_OCCUPIED_WRITE_FIELDS,
});

// ─── Artifact-body doc plane ──────────────────────────────────────────────

export interface EpicRoomsProjection {
  /**
   * Per-artifact-room availability. The body of an artifact is renderable only
   * when the room referenced by `artifacts.byId[id].artifactRoomId` reports
   * `ready`. Rooms absent from this slice are implicitly `unavailable`.
   */
  readonly artifactRooms: ArtifactRoomsSlice;
  /**
   * Monotonic invalidation counter for LIVE-Y BINDINGS.
   *
   * The runtime's half of what the store publishes as `bindingVersion`. It says
   * one thing only: the `Y.Doc` / `XmlFragment` / `Awareness` identity behind
   * some artifact body has been replaced, so anything holding one by reference
   * must re-read it. Turning that into a React remount token is the UI's job
   * and stays on the UI's side of the seam - the runtime cannot know what a
   * remount is, and will not be able to even ask once it lives in a worker.
   *
   * Bumped on: a room materialising under a new lease, a snapshot seeding a
   * room that had no prior replica, a room leaving `ready`, a viewer downgrade
   * that drops every room, and a replica replacement.
   */
  readonly bindingEpoch: number;
}

export const EMPTY_ROOMS_PROJECTION: EpicRoomsProjection = Object.freeze({
  artifactRooms: EMPTY_ARTIFACT_ROOMS_SLICE,
  bindingEpoch: 0,
});

// ─── Control plane ────────────────────────────────────────────────────────

export interface EpicControlProjection {
  readonly permissionRole: PermissionRole | null;
  /**
   * The role the computer last confirmed for this person on this task, kept
   * across a reconnect until the new answer replaces it. `null` before any
   * answer, after an explicit loss and after the computer refuses the task's
   * lane. What the person's own actions show; `permissionRole` is what this
   * cycle has proved, and gates writes.
   */
  readonly confirmedPermissionRole: PermissionRole | null;
  /** Counts `permission-changed` events that leave a role, even unchanged. */
  readonly permissionRevision: number;
  /** The authority epoch status has confirmed, or `null` while none is. */
  readonly statusAuthorityEpoch: string | null;
  /**
   * VISIBLE connection status: `deriveConnectionStatus(hostTransportStatus,
   * cloudSyncStatus, hasConnectedOnce)`. Write-gating and "can this surface
   * act right now" checks read this.
   *
   * It is a lossy blend by design - "host unreachable" and "host reachable,
   * cloud link down" both collapse to `reconnecting`. Anything that needs to
   * know WHERE unsynced work is sitting must read the three raw legs below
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
  /**
   * The RECORDS lane's own transport status, as distinct from the blended
   * {@link hostTransportStatus}. Read this when the question is whether record
   * rows are arriving; read the blended one for session-level connectivity.
   */
  readonly recordsTransportStatus: StreamConnectionStatus;
  readonly controlTransportStatus: StreamConnectionStatus;
  /**
   * Host-observed state of the host↔cloud link for this Epic. It remains
   * optimistically `connected` for compatibility with functional connection
   * gates; the separate freshness bit prevents that display default from
   * becoming sync proof.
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
   * `s5-mirror-first-serving`.
   *
   * `null` means the host did not say, and the rule that already governs
   * `durabilityStatus` and `localProtection` governs this too: silence is
   * UNKNOWN, and unknown is not `current`. Mirror-first serving makes an epic
   * usable before it is up to date, so "the document rendered" stopped being
   * evidence that it is the cloud's document.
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
   * carries the three legs above - `s5-status-truthfulness`.
   *
   * Recorded because every one of those legs is optional on the wire, so
   * `null` alone cannot say WHICH silence it is. A pre-`@1.6` peer has no
   * durability opinion and keeps its prior rendering; a `@1.6` peer that omits
   * a leg has stated UNKNOWN, and unknown may not render as reassurance. Both
   * arrive here as `null`, and this bit is what separates them.
   */
  readonly durabilityLegsNegotiated: boolean;
  /** Whether this connection can report `epic.subscribe@1.4` durability. */
  readonly durabilityStatusNegotiated: boolean;
  /**
   * The last durability the host actually STATED, kept across subscription
   * cycles - unlike {@link durabilityStatus}, which a reconnect clears.
   *
   * The two answer different questions. `durabilityStatus` is "what has THIS
   * cycle's peer told us", and clearing it is right: last cycle's answer is no
   * evidence about this one. But where an epic is durable is a property of the
   * EPIC - a local-homed epic does not acquire a cloud room by reconnecting -
   * and a gate that fails dangerous on silence needs the retained fact rather
   * than the cycle's.
   *
   * Written only by a positive statement, so it never manufactures an answer
   * the host has not given, and cleared by `requestFreshSnapshot`, which
   * bootstraps from scratch rather than reconnecting.
   */
  readonly retainedDurabilityStatus: EpicDurabilityStatusV15 | null;
  /** The pause reason observed beside {@link retainedDurabilityStatus}. */
  readonly retainedDurabilityPauseReason: EpicDurabilityPauseReasonV15 | null;
  /** `true` only after a cloud-status frame for this exact open cycle. */
  readonly hasFreshCloudSyncStatus: boolean;
  /**
   * Latched by the first genuine cloud `connected` frame on this subscription
   * (never by the optimistic default), and cleared on re-subscribe.
   */
  readonly hasConnectedOnce: boolean;
  readonly accessLost: boolean;
  /**
   * Set once when the host emits `epicDeleted`. Terminal: the app-level access
   * coordinator force-closes the tab in response, so it is never cleared
   * within a session's lifetime.
   */
  readonly epicDeleted: EpicDeletedAttribution | null;
  readonly migration: EpicMigrationSlice;
  /**
   * The task's chat migration on the status lane's host
   * (`epic.status.subscribe@1.3`): which chats with no kind are read-only and
   * why, and what the row at the top of the task says.
   */
  readonly chatMigration: ChatMigrationSlice;
  /**
   * A Try again (`epic.retryChatMigration`) sent on the current binding has
   * not been answered. Cleared by its answer, whatever it says, and at once
   * when the binding is lost.
   */
  readonly chatMigrationRetryPending: boolean;
  // UNAUTHORIZED stays on `onAuthError` so the sign-out cascade owns it; only
  // non-UNAUTHORIZED fatal closes (e.g. INCOMPATIBLE) land here.
  readonly snapshotFetchError: SnapshotFetchError | null;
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
  /**
   * Per-artifact-room HOST-side sync state: `true` means the host holds work
   * for that room its cloud connection has not acknowledged. Deliberately
   * separate from `artifactRooms` (availability) and from the records plane's
   * `isDirty` (the RENDERER's replica against the host); this is the leg
   * further down the chain, host against cloud.
   */
  readonly artifactRoomDirtyByArtifactRoomId: Readonly<Record<string, boolean>>;
}

/** One array for every "none", so an unchanged answer re-renders nobody. */
export const NO_REFUSED_CHANGES: readonly RefusedChange[] = [];

/**
 * The bootstrap control state.
 *
 * `cloudSyncStatus: "connected"` is load-bearing rather than optimistic
 * decoration: `deriveConnectionStatus` blends it into the `connectionStatus`
 * that gates the chat handoff, so a `"disconnected"` default would make every
 * fresh session read as reconnecting before a single frame arrived.
 */
export const INITIAL_CONTROL_PROJECTION: EpicControlProjection = Object.freeze({
  permissionRole: null,
  confirmedPermissionRole: null,
  permissionRevision: 0,
  statusAuthorityEpoch: null,
  connectionStatus: "connecting",
  hostTransportStatus: "connecting",
  recordsTransportStatus: "connecting",
  controlTransportStatus: "connecting",
  cloudSyncStatus: "connected",
  durabilityStatus: null,
  durabilityPauseReason: null,
  durabilityPromotionState: null,
  localProtection: null,
  cloudFreshness: null,
  artifactSync: null,
  liveUpdatesDelayed: false,
  outboundSyncBlocked: false,
  refusedChanges: NO_REFUSED_CHANGES,
  conversionLoss: null,
  lesson: null,
  hasCurrentStatusSnapshot: false,
  statusCycle: 0,
  durabilityLegsNegotiated: false,
  durabilityStatusNegotiated: false,
  retainedDurabilityStatus: null,
  retainedDurabilityPauseReason: null,
  hasFreshCloudSyncStatus: false,
  hasConnectedOnce: false,
  accessLost: false,
  epicDeleted: null,
  migration: IDLE_MIGRATION_SLICE,
  chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
  chatMigrationRetryPending: false,
  snapshotFetchError: null,
  rootDirty: null,
  hasDirtySnapshotForOpenCycle: false,
  artifactRoomDirtyByArtifactRoomId: EMPTY_ARTIFACT_ROOM_DIRTY,
});

/**
 * Why Traycer cloud cannot open a task, where Retry cannot help.
 *
 *  - `lanes`: the pool's connection does not serve this task's lanes to this
 *    app. Which side has to update is a fact of that connection, so it is
 *    read where the connection lives (`getMethodUpgradeGuidance`).
 *  - `task`: the pool answered that it does not hold the task in a form it can
 *    open (`taskUnavailable` `not-in-cloud` or `old-format`). Only the task's
 *    computer serves it.
 */
export type PoolTaskUnserved = "lanes" | "task";

export interface ArtifactRecordMode {
  readonly pair: EpicArtifactPair;
  readonly authorityEpoch: string;
  readonly replicaGeneration: number;
  /** The matched subscription cycle within this runtime. */
  readonly cycle: number;
}

/**
 * Everything the three planes publish, as one object.
 *
 * The zustand adapter's delivery takes a `Partial` of this: each plane hands
 * over its own projection, the adapter coalesces whatever a frame produced into
 * ONE `setState`, and the store's shape is a superset (it adds the persisted
 * focus ids and the action closures, which are not projections and never cross
 * a sink).
 */
export interface EpicRuntimeProjection
  extends EpicRecordsProjection, EpicRoomsProjection, EpicControlProjection {
  readonly artifactRecordMode: ArtifactRecordMode | null;
  /** An ordered state-lane notice, consumed before committing the projection. */
  readonly artifactIndexNotice?: {
    readonly cycle: number;
    readonly frame: EpicArtifactsChanged;
  };
  /** A resume acknowledges the old cursor before replay sends its last delta. */
  readonly artifactMembershipNeedsSnapshot: boolean;
  /** Lead snapshot publication only. Removed before applying the store patch. */
  readonly snapshotAppliedAt?: number;
  /** Viewer generation whose full chat-record answer reached this worker. */
  readonly externalFactsEpoch?: number | null;
  readonly poolTaskStatus:
    | "status-ready"
    | "failed"
    | "refused"
    | "unserved"
    | "replace"
    | null;
  /** Why an `unserved` pool task cannot be opened; `null` for every other status. */
  readonly poolTaskUnserved: PoolTaskUnserved | null;
  readonly poolReplacementWriteEvidence:
    | readonly PoolReplacementWriteEvidence[]
    | null;
  /**
   * Which adapter arm is installed, projected.
   *
   * `null` before the first selection. A READ of runtime state that the store
   * needs synchronously - `getArtifactBodyDocKey` answers the artifact id on
   * the lanes arm and the artifact's ROOM id on `@1` - so it belongs in the
   * projection rather than in a call into the replica.
   *
   * Top-level, and deliberately NOT on the control slice: the runtime publishes
   * this through `delivery.publish`, and a key belongs on the slice whose sink
   * owns its publishes. A copy on the control slice would keep its initial
   * `null`, and every whole-slice control delivery would republish that over
   * the real arm.
   */
  readonly installedArm: EpicAdapterArm | null;
}
