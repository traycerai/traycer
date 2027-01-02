import {
  artifactSeedCoverageSchema,
  artifactSessionRecordSchemaV18,
  type ArtifactPlacing,
  type ArtifactSeedCoverage,
  type ArtifactSessionRecordV18,
} from "@traycer/protocol/host/epic/artifact-subscribe";
/**
 * Events travel both ways without replies. Projections are broadcasts.
 * Calls require answers. Main asks the worker about the replica, and the worker
 * uses MainCallMap for requests only main can serve. Keep current-user
 * separate from stream/manifest because auth and transport change independently.
 *
 * Keep transport on main. A worker copy of the module-scoped RemoteSession
 * cache would open a second Noise session and relay socket per host and user,
 * including on remote-only mobile. The worker builds proxy sessions locally,
 * so stream operations need only events (see stream-proxy-protocol.ts).
 *
 * Use structured-clone data only. A live Y.Doc, Awareness, function or class
 * instance can lose its behavior or cause a postMessage DataCloneError that
 * does not identify the offending field.
 */
import type {
  StreamProxyFrame,
  StreamProxyManifest,
  StreamProxyOpen,
  StreamProxyParams,
  StreamProxySessionVersion,
  StreamProxyStatus,
  StreamProxyStreamRef,
} from "./stream-proxy-protocol";
import type { CommandResolution, CommandSendFailure } from "../command-overlay";
import type { SendOutcome } from "../adapter";
import type { RuntimeLogFields } from "../runtime-environment";
import type { ProtectedBytes } from "../memory-accountant";
import {
  earlyMetaEpicSchema,
  type EarlyMetaEpic,
} from "@traycer/protocol/host/epic/snapshot-meta";
import {
  retryChatMigrationResponseSchema,
  type RetryChatMigrationResponse,
} from "@traycer/protocol/host/epic/lane-unaries";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { RecordListRecencyPatch } from "@traycer/protocol/host/epic/record-list-revision";
import type { ChatRecordDelta } from "../../host-transport/chat-records-stream-client";

/**
 * Bumped when a frame's shape changes incompatibly.
 *
 * Both sides ship in one bundle graph, so a mismatch is not a fleet problem -
 * it is a stale chunk surviving a dev HMR reload, which otherwise presents as
 * a worker that connects and then quietly ignores half its traffic. The
 * handshake turns that into one loud error at startup.
 */
export const RUNTIME_BRIDGE_PROTOCOL_VERSION = 43;

/**
 * Main's accountant reads synchronously between settlements. Carry the current
 * values on every settlement so it can answer from its cache without a call.
 * The composition root narrows projectionCounts because the GUI budget module
 * owns its shape. Duplicating the type here would risk drift.
 */
export interface RuntimeAccountingSnapshot {
  readonly materializedRoomIds: readonly string[];
  readonly rootBytes: number;
  readonly replicaDataRawBytes: number;
  readonly replicaDataEstimatedHeapBytes: number;
  /**
   * Keep the last known protection breakdown. A deferred eviction and an empty
   * tier both reclaim zero bytes. Defaulting to empty would hide pinned bytes.
   */
  readonly protectedBytesByKind: readonly ProtectedBytes[];
  readonly projectionCounts: unknown;
}

/**
 * Nest the reporting cases to keep the event union small while checking
 * each settlement against the accounting port.
 */
export type RuntimeAccountingSettlement =
  | { readonly kind: "root"; readonly bytes: number }
  | { readonly kind: "root-provisional"; readonly bytes: number }
  | {
      readonly kind: "replica-data";
      readonly rawBytes: number;
      readonly estimatedHeapBytes: number;
    }
  | {
      readonly kind: "cold-room";
      readonly artifactRoomId: string;
      readonly bytes: number;
    }
  | { readonly kind: "command-overlay"; readonly bytes: number }
  | {
      readonly kind: "hot-doc";
      readonly artifactRoomId: string;
      readonly bytes: number;
    }
  | {
      readonly kind: "hot-doc-provisional";
      readonly artifactRoomId: string;
      readonly bytes: number;
    }
  | { readonly kind: "hot-doc-release"; readonly artifactRoomId: string };

/**
 * Keep bootstrap data minimal. Name the worker reader at each new field.
 * Transport stays on main, so no bootstrap userId is needed.
 */
export interface RuntimeWorkerBootstrap {
  readonly protocolVersion: number;
  /**
   * The composition root needs the epic id to create the runtime.
   * One worker serves one epic throughout its lifetime.
   */
  readonly epicId: string;
  /**
   * Each send targets the current host. Writes stay queued while it is missing.
   * The write queue uses `attemptedHostByCommandId` to credit a late
   * confirmation to the host that received the attempt.
   *
   * The binding lasts for the session. Cross-host continuation clones the
   * session, so one worker never needs a second host.
   */
  readonly hostId: string;
  /**
   * The renderer uses the epic id as the stream proxy's log label.
   * It cannot distinguish windows showing the same epic.
   */
  readonly windowLabel: string;
  /**
   * Whether the page offers the task state stream that carries no artifact
   * rows. The reader is the worker's lane selection, which asks the status
   * stream for its selection proof only when this is true.
   *
   * Handed over rather than computed in the worker: the answer needs the list
   * of every host method, and importing that list would more than double the
   * code each task's worker loads before it can answer.
   */
  readonly taskStateSelectionSupported: boolean;
  /**
   * Whether the worker asks for the task's records beside its status. Only over
   * a connection the streams share: elsewhere the second stream is another dial,
   * to a computer that may refuse the first.
   */
  readonly recordsAheadOfStatus: boolean;
}

export interface RuntimeWorkerLogEntry {
  readonly level: "debug" | "warn" | "error";
  readonly message: string;
  readonly fields: RuntimeLogFields;
  /**
   * Stringify caught values in the worker because arbitrary errors may fail
   * structured clone and lose the entire log message. Null for debug and warn.
   */
  readonly error: string | null;
}

export type MainToWorkerEvent =
  | { readonly kind: "bootstrap"; readonly bootstrap: RuntimeWorkerBootstrap }
  | { readonly kind: "stream/frame"; readonly frame: StreamProxyFrame }
  | {
      /**
       * The per-session negotiated version, pushed BEFORE the status transition
       * it belongs to. A push and not a call because the worker's read
       * (`getNegotiatedSchemaVersion`) is synchronous.
       */
      readonly kind: "stream/session-version";
      readonly version: StreamProxySessionVersion;
    }
  | { readonly kind: "stream/status"; readonly status: StreamProxyStatus }
  | { readonly kind: "stream/state-declaration"; readonly streamId: number }
  | {
      /**
       * Client-wide versions, per-method support, and the doc arm - one event
       * because all three are read off the same negotiated manifest and move on
       * the same edge.
       */
      readonly kind: "stream/manifest";
      readonly manifest: StreamProxyManifest;
    }
  | {
      /**
       * Keep useAuthStore changes separate from transport negotiation so
       * neither republishes unrelated state. Null can mean signed out or
       * awaiting profile hydration. Read changes live so the next projection
       * sees the user once the profile loads.
       */
      readonly kind: "current-user";
      readonly userId: string | null;
      readonly viewerEpoch: number;
    }
  | {
      /**
       * Presence corrects itself on the next frame. Unknown docKeys can be
       * dropped without a reply because only cursor freshness is at stake.
       */
      readonly kind: "body/awareness-out";
      readonly docKey: string;
      readonly docGuid: string | null;
      readonly frame: Uint8Array;
      /**
       * Exclude main's Awareness clientID from remote presence or the local
       * cursor could keep a room hot forever. Pass it explicitly so the pin
       * does not depend on decoding an opaque frame.
       */
      readonly localClientId: number;
    }
  | {
      /**
       * Keep commands FIFO with interleaved frames. See RuntimeCommandMap.
       */
      readonly kind: "runtime/command";
      readonly command: RuntimeCommand;
    }
  | {
      /**
       * Main flags a deferral before asking the worker to evict hot docs.
       * It reports zero reclaimed bytes and the last known protection
       * breakdown until the worker sends settlements. A refusal can return
       * the same breakdown without the deferral flag.
       */
      readonly kind: "accounting/demote";
      readonly overBytes: number;
    }
  | { readonly kind: "shutdown" };

/**
 * The `docAck` or whole copy that covered renderer edits: the document and
 * attachment of the lane that delivered it, and the chain position it stated,
 * if any.
 */
export interface BodyCutAcknowledgement {
  readonly docGuid: string | null;
  readonly attachment: AttachmentId;
  readonly publishedSeq?: number;
}

/** Exact renderer edits proven by this worker's authority-only replica. */
export interface BodyCutCoverage {
  readonly archives?: readonly CutUse[];
  readonly docKey: string;
  readonly binding: WriteBinding;
  /**
   * Empty when the server only stated a position, with `acknowledgement`
   * naming it: after the acknowledgements already delivered for its document,
   * and before any later one.
   */
  readonly sequences: readonly number[];
  /**
   * Edits acknowledged before without a position, which the version at
   * `acknowledgement`'s position holds.
   */
  readonly savedSequences?: readonly number[];
  /**
   * Present only when a `docAck` or a whole copy covered them; absent for a
   * delta seed or a replay.
   */
  readonly acknowledgement?: BodyCutAcknowledgement;
}

/**
 * Whether the server was given edits of one document that it has not answered.
 * Posted as it changes, on the port the call replies use: a reply posted after
 * a batch was sent or answered never overtakes it.
 */
export interface BodyOffered {
  readonly docKey: string;
  readonly offered: boolean;
}

/**
 * The host refused a placing in `docGuid`. None of what this client placed
 * there or typed on it since is in the document.
 */
export interface BodyPlacedRefused {
  readonly docKey: string;
  readonly docGuid: string;
}

export type WorkerToMainEvent =
  | { readonly kind: "ready"; readonly protocolVersion: number }
  | { readonly kind: "log"; readonly entry: RuntimeWorkerLogEntry }
  | {
      /**
       * The store owns the slice shape. The composition root narrows value
       * so the bridge need not duplicate the contract.
       *
       * The worker host assigns one increasing revision sequence per worker.
       * Main drops stale revisions through createRuntimeProjectionOrdering.
       * Replaying an older whole value would roll back the UI.
       */
      readonly kind: "projection";
      readonly revision: number;
      readonly value: unknown;
    }
  | {
      /**
       * Open one subscription. The `streamId` is the WORKER's, which is what
       * lets `subscribe` return a session synchronously with no reply.
       */
      readonly kind: "stream/open";
      readonly open: StreamProxyOpen;
    }
  | { readonly kind: "stream/params"; readonly params: StreamProxyParams }
  | { readonly kind: "stream/send"; readonly frame: StreamProxyFrame }
  | { readonly kind: "stream/reconnect"; readonly stream: StreamProxyStreamRef }
  | { readonly kind: "stream/close"; readonly stream: StreamProxyStreamRef }
  | {
      /**
       * The worker failed in a way it cannot continue from.
       *
       * Distinct from a logged `error`: a fatal says the runtime behind this
       * bridge is gone, so the main thread must surface it rather than let the
       * UI wait forever on projections that will never arrive. Reduced to
       * strings for the same reason `RuntimeWorkerLogEntry.error` is.
       */
      readonly kind: "fatal";
      readonly message: string;
      readonly stack: string | null;
    }
  | {
      /**
       * Forward collaborator edits to the live editor doc for keys main
       * holds. Main applies the private install origin so its observer
       * does not echo the edits back.
       */
      readonly kind: "body/doc-in";
      readonly docKey: string;
      readonly docGuid: string | null;
      readonly attachment?: AttachmentId;
      readonly update: Uint8Array;
    }
  | ({ readonly kind: "body/cuts-covered" } & BodyCutCoverage)
  | ({ readonly kind: "body/offered" } & BodyOffered)
  | ({ readonly kind: "body/placed-refused" } & BodyPlacedRefused)
  | {
      /** A remote presence frame for one body, for main's `Awareness`. */
      readonly kind: "body/awareness-in";
      readonly docKey: string;
      readonly docGuid: string | null;
      readonly attachment?: AttachmentId;
      readonly frame: Uint8Array;
    }
  | {
      /**
       * Register separately so the accountant sees a newly opened epic
       * before its first settlement. Send null on deregistration so a
       * concurrent reconcile cannot use a departed runtime's snapshot.
       */
      readonly kind: "accounting/books";
      readonly registered: boolean;
      readonly snapshot: RuntimeAccountingSnapshot | null;
    }
  | {
      /**
       * Refresh main's cache before applying each settlement because the
       * settlement can trigger a synchronous reconciliation.
       */
      readonly kind: "accounting/settle";
      readonly settlement: RuntimeAccountingSettlement;
      readonly snapshot: RuntimeAccountingSnapshot;
    };

// RuntimeCommandMap groups void commands under one event. The dispatch
// switch checks exhaustiveness and projections carry feedback. Keep
// commands on the same FIFO postMessage channel as their frames. Record
// and document changes feed one projector, so separate channels could
// reorder the user's view without a type error.
//
// Require a production caller for each command. The worker starts the
// runtime after core installation and disposes it on shutdown. Detaching
// transport leaves the replica alive.
/** Renderer-confirmed results of this person's own writes, apart from the host stream's deltas. */
export type ConfirmedChatMutation =
  | { readonly kind: "upsert"; readonly record: CompatibleChatRecordSummary }
  | {
      readonly kind: "remote-archive";
      readonly record: CompatibleChatRecordSummary;
      readonly viewerListFailed?: true;
    }
  | {
      readonly kind: "remove";
      readonly ownerUserId: string;
      readonly originHostId: string;
      readonly chatId: string;
    };

/** One held chat row, by its full identity. */
export interface ChatRowIdentity {
  readonly ownerUserId: string;
  readonly originHostId: string;
  readonly chatId: string;
}

/**
 * A change to the rows held beside the task's chat list. A list answer that
 * leaves such a row out does not end it.
 */
export interface UnlistedChatRows {
  /** Rows reads by id brought. */
  readonly read: readonly CompatibleChatRecordSummary[];
  /** Rows held now that the next list answer leaves out. */
  readonly kept: readonly ChatRowIdentity[];
  /**
   * Rows the next list answer leaves out that the stream named after it was
   * asked. They stay through that answer. A row nothing else holds makes the
   * answer incomplete.
   */
  readonly streamed: readonly ChatRowIdentity[];
  /** Rows that go. That is no word on whether their chats still exist. */
  readonly ended: readonly ChatRowIdentity[];
}

export interface ArtifactPublishedSeqDemand {
  readonly docGuid: string;
  readonly minPublishedSeq: number;
}

/**
 * What makes a live artifact the one a write was made against: a row with
 * the same id and different identity is another artifact's.
 */
export interface LaneArtifactIdentity {
  readonly kind: string;
  readonly createdAt: number;
}

/** One artifact's row pin as the index lane answers it now. */
export interface LanePinObservation {
  readonly artifactId: string;
  /**
   * Main's order of this answer: when main first heard it. A resend keeps it,
   * so an answer heard before a request went out never reads as newer than
   * that request's {@link LaneDispatchMark}.
   */
  readonly seq: number;
  /**
   * The record mode main first heard this answer under, kept with `seq` on
   * a resend; `null` where none was current. Only an answer heard under the
   * mode its evidence is sent under can show an attempt.
   */
  readonly heardUnder: {
    readonly authorityEpoch: string;
    readonly cycle: number;
  } | null;
  readonly answer:
    | {
        readonly state: "live";
        readonly identity: LaneArtifactIdentity;
        readonly title: string;
        /** `null` for a kind that has no status. */
        readonly status: number | null;
        readonly parentId: string | null;
      }
    | { readonly state: "deleted" }
    | { readonly state: "unknownId" }
    /** No current answer: waiting, or its coverage was lost. */
    | { readonly state: "unanswered" };
}

/**
 * What main's pin showed of a lane write's artifact as the host's reply to
 * one attempt came back: what the client saw then, not which artifact the
 * host changed, since the request names only the id. Main's own checks read
 * this same sighting, so main and the queue judge the attempt alike.
 */
export interface LaneReplySighting {
  /** The attempt the reply answers. */
  readonly attempt: number;
  /** The record mode current then, `null` where none was. */
  readonly heardUnder: LanePinObservation["heardUnder"];
  /** The artifact's row pin as main held it then. */
  readonly answer: LanePinObservation["answer"];
}

export interface LanePinEvidence {
  /** The index lane authority the answers come from. */
  readonly authorityEpoch: string;
  /**
   * The worker's artifact-record cycle main held when it sent this: answers
   * sent under an earlier declaration of the same authority judge nothing.
   * Evidence sent under the declaration the worker held just before its
   * current one, still in transit when the worker left it, may show only
   * the attempts its answers show.
   */
  readonly cycle: number;
  /** Each named artifact's current answer, where it changed. */
  readonly pins: readonly LanePinObservation[];
  readonly dispatches: readonly LaneDispatchMark[];
}

/**
 * The transport took attempt `attempt` of a lane write to send it, past every
 * check that could stop it, when main had heard every answer up to
 * `observedThrough`. Only an answer with a greater
 * {@link LanePinObservation.seq} was heard after that request could run. An
 * attempt stopped wherever it waited before that has no mark.
 */
export interface LaneDispatchMark {
  readonly commandId: string;
  /** The worker's attempt, as `main/write-command` named it. */
  readonly attempt: number;
  readonly observedThrough: number;
}

export interface RuntimeCommandMap {
  "apply-chat-records": {
    readonly records: readonly CompatibleChatRecordSummary[];
    readonly issuedAtSeq: number | null;
  };
  /**
   * An unchanged list reports only quiet changes to updatedAt and revision.
   * Keep it separate from a rows answer, which can retract omitted rows.
   * Omitting rows here retracts nothing.
   */
  "apply-chat-record-touches": {
    readonly touched: readonly RecordListRecencyPatch[];
  };
  "apply-chat-record-deltas": { readonly deltas: readonly ChatRecordDelta[] };
  "apply-confirmed-chat-mutation": { readonly mutation: ConfirmedChatMutation };
  "apply-unlisted-chat-rows": { readonly change: UnlistedChatRows };
  "mark-chat-records-authoritative": Record<string, never>;
  /** Which status cycle the list answer applied just before it was asked under. */
  "note-chat-record-list-cycle": { readonly statusCycle: number };
  "mark-chat-records-not-authoritative": Record<string, never>;
  /**
   * The GUI owns PendingChatCreation. Narrow it in the composition root
   * to avoid copying a type that can drift.
   */
  "begin-pending-chat-creation": { readonly pending: unknown };
  /** Creations an outgoing session retained, each as `{ pending, ownerUserId, createdAt }`. */
  "carry-pending-chat-creations": { readonly creations: unknown };
  /**
   * The chat slice an outgoing session was showing, and which of those rows
   * were not records there.
   */
  "carry-provisional-records": {
    readonly chats: unknown;
    readonly standIns: unknown;
  };
  /** The list read failed: the provisional rows stand in for nothing. */
  "retire-provisional-records": Record<string, never>;
  "clear-pending-chat-creation": { readonly chatId: string };
  "expire-pending-chat-creation-for-cloud-row": {
    readonly chatId: string;
    readonly ownerHostId: string;
  };
  "republish-records-for-current-user": Record<string, never>;
  "reproject-for-viewer-change": Record<string, never>;
  "discard-unsynced-edits": {
    readonly previousBinding?: WriteBinding;
    readonly nextBinding?: WriteBinding;
  };
  "request-fresh-snapshot": { readonly hostChanged?: true };
  "retry-migration": Record<string, never>;
  "retry-chat-migration": Record<string, never>;
  "retry-artifact-body": {
    readonly artifactId: string;
    readonly refusal?: string;
  };
  "settle-body-carry-owners": BodyOwnerCoverage;
  "artifact-published-seq-demand": {
    readonly artifactId: string;
    readonly need: ArtifactPublishedSeqDemand | null;
  };
  "retry-write-command": { readonly commandId: string };
  "discard-write-command": { readonly commandId: string };
  /**
   * The row pins of the artifacts this device's index-lane writes name, as
   * the lane answers them now: the evidence the write queue judges those
   * writes' echo and supersession on. Raw answers only, never a drawn value,
   * and FIFO with the enqueues, so a write's evidence follows its admission.
   */
  "observe-lane-pins": LanePinEvidence;
  /**
   * Retained dirty replicas can outlive their transport when a window
   * changes targets. Detach closes the transport once. Repeated calls
   * and calls after disposal return silently. The UI gets the sync state
   * from the projection, so no reply is needed.
   */
  "detach-transport": Record<string, never>;
}

export type RuntimeCommandKind = keyof RuntimeCommandMap;
export type RuntimeCommandPayload<K extends RuntimeCommandKind> =
  RuntimeCommandMap[K];

/** One command, discriminated - what rides `runtime/command`. */
export type RuntimeCommand = {
  [K in RuntimeCommandKind]: {
    readonly kind: K;
    readonly payload: RuntimeCommandPayload<K>;
  };
}[RuntimeCommandKind];

const RUNTIME_COMMAND_COVERAGE: {
  readonly [K in RuntimeCommandKind]: true;
} = {
  "apply-chat-records": true,
  "apply-chat-record-touches": true,
  "apply-chat-record-deltas": true,
  "apply-confirmed-chat-mutation": true,
  "apply-unlisted-chat-rows": true,
  "mark-chat-records-authoritative": true,
  "note-chat-record-list-cycle": true,
  "mark-chat-records-not-authoritative": true,
  "begin-pending-chat-creation": true,
  "carry-pending-chat-creations": true,
  "carry-provisional-records": true,
  "retire-provisional-records": true,
  "clear-pending-chat-creation": true,
  "expire-pending-chat-creation-for-cloud-row": true,
  "republish-records-for-current-user": true,
  "reproject-for-viewer-change": true,
  "discard-unsynced-edits": true,
  "request-fresh-snapshot": true,
  "retry-migration": true,
  "retry-chat-migration": true,
  "retry-artifact-body": true,
  "settle-body-carry-owners": true,
  "artifact-published-seq-demand": true,
  "retry-write-command": true,
  "discard-write-command": true,
  "observe-lane-pins": true,
  "detach-transport": true,
};

export const RUNTIME_COMMAND_KINDS: readonly RuntimeCommandKind[] = Object.keys(
  RUNTIME_COMMAND_COVERAGE,
).filter((key): key is RuntimeCommandKind =>
  Object.hasOwn(RUNTIME_COMMAND_COVERAGE, key),
);

/**
 * Pair each mutation request with its response so the dispatch switch
 * checks each kind without widening the mutation/apply call.
 *
 * The worker's projector folds the optimistic overlay into its output.
 * Keep the overlay with that projector. Rendering needs no synchronous
 * access to its methods.
 */
export interface EpicMutationMap {
  "begin-rename": {
    request: { readonly nodeId: string; readonly title: string };
    /** `null` when nothing was stamped - the caller skips its retire. */
    response: { readonly requestId: string | null };
  };
  "begin-epic-title": {
    request: { readonly title: string };
    response: { readonly requestId: string | null };
  };
  "begin-reparent": {
    request: {
      readonly nodeId: string;
      readonly newParentId: string | null;
    };
    response: { readonly requestId: string | null };
  };
  "retire-pending": {
    request: {
      readonly requestId: string;
      readonly outcome: "landed" | "failed";
    };
    response: { readonly retired: boolean };
  };
  "is-latest-rename-stamp": {
    request: { readonly nodeId: string; readonly requestId: string };
    response: { readonly latest: boolean };
  };
}

export type EpicMutationKind = keyof EpicMutationMap;
export type EpicMutationRequest<K extends EpicMutationKind> =
  EpicMutationMap[K]["request"];
export type EpicMutationResponse<K extends EpicMutationKind> =
  EpicMutationMap[K]["response"];

/** One mutation, discriminated - what crosses as the call request. */
export type EpicMutation = {
  [K in EpicMutationKind]: {
    readonly kind: K;
    readonly request: EpicMutationRequest<K>;
  };
}[EpicMutationKind];

/**
 * Echo the kind so callers can narrow the answer without a cast.
 */
export type EpicMutationResult = {
  [K in EpicMutationKind]: {
    readonly kind: K;
    readonly value: EpicMutationResponse<K>;
  };
}[EpicMutationKind];

/**
 * Use the same fail-closed result before startup, after shutdown and in
 * body-only ports and stubs. An optimistic result could trigger a view
 * write for a mutation the replica never applied.
 */
export function inertMutationResult(
  mutation: EpicMutation,
): EpicMutationResult {
  switch (mutation.kind) {
    case "begin-rename":
    case "begin-epic-title":
    case "begin-reparent":
      return { kind: mutation.kind, value: { requestId: null } };
    case "retire-pending":
      return { kind: mutation.kind, value: { retired: false } };
    case "is-latest-rename-stamp":
      return { kind: mutation.kind, value: { latest: false } };
  }
}

const EPIC_MUTATION_KIND_COVERAGE: {
  readonly [K in EpicMutationKind]: true;
} = {
  "begin-rename": true,
  "begin-epic-title": true,
  "begin-reparent": true,
  "retire-pending": true,
  "is-latest-rename-stamp": true,
};

export const EPIC_MUTATION_KINDS: readonly EpicMutationKind[] = Object.keys(
  EPIC_MUTATION_KIND_COVERAGE,
).filter((key): key is EpicMutationKind =>
  Object.hasOwn(EPIC_MUTATION_KIND_COVERAGE, key),
);

/**
 * Mapped records require every event kind. Tests pin these lists to the
 * protocol version so stale workers cannot pass the handshake and then
 * silently ignore new traffic.
 */
const MAIN_TO_WORKER_EVENT_COVERAGE: {
  readonly [K in MainToWorkerEvent["kind"]]: true;
} = {
  bootstrap: true,
  "current-user": true,
  "stream/frame": true,
  "stream/session-version": true,
  "stream/status": true,
  "stream/state-declaration": true,
  "stream/manifest": true,
  "accounting/demote": true,
  "runtime/command": true,
  "body/awareness-out": true,
  shutdown: true,
};

const WORKER_TO_MAIN_EVENT_COVERAGE: {
  readonly [K in WorkerToMainEvent["kind"]]: true;
} = {
  ready: true,
  log: true,
  projection: true,
  "stream/open": true,
  "stream/params": true,
  "stream/send": true,
  "stream/reconnect": true,
  "stream/close": true,
  fatal: true,
  "accounting/books": true,
  "accounting/settle": true,
  "body/doc-in": true,
  "body/cuts-covered": true,
  "body/offered": true,
  "body/placed-refused": true,
  "body/awareness-in": true,
};

export const MAIN_TO_WORKER_EVENT_KINDS: readonly MainToWorkerEvent["kind"][] =
  Object.keys(MAIN_TO_WORKER_EVENT_COVERAGE).filter(
    (key): key is MainToWorkerEvent["kind"] =>
      Object.hasOwn(MAIN_TO_WORKER_EVENT_COVERAGE, key),
  );

export const WORKER_TO_MAIN_EVENT_KINDS: readonly WorkerToMainEvent["kind"][] =
  Object.keys(WORKER_TO_MAIN_EVENT_COVERAGE).filter(
    (key): key is WorkerToMainEvent["kind"] =>
      Object.hasOwn(WORKER_TO_MAIN_EVENT_COVERAGE, key),
  );

/**
 * Give the stream proxy and worker client the same event subset so neither
 * has to filter the full union independently.
 */
export type StreamProxyWorkerEvent = Extract<
  WorkerToMainEvent,
  { kind: `stream/${string}` }
>;

/**
 * Match the prefix used by StreamProxyWorkerEvent so new stream events
 * automatically reach the host's exhaustive switch. Separate membership
 * lists could silently diverge.
 */
export function isStreamProxyEvent(
  event: WorkerToMainEvent,
): event is StreamProxyWorkerEvent {
  return event.kind.startsWith("stream/");
}

export type RuntimeWriteAdoptionRequest =
  | { readonly phase: "prepare"; readonly commands: readonly unknown[] }
  | {
      readonly phase: "activate";
      /**
       * The ids of the prepared prefix's carried lane writes that main proved
       * as its wait ended. The worker abandons every other carried lane write
       * before it sends any.
       */
      readonly proven: readonly string[];
    }
  | { readonly phase: "cancel" };

export interface RuntimeWorkerCallMap {
  /**
   * Read open creations for a session swap after earlier worker commands.
   * The projection on main may still lack a retirement or retraction.
   * The carry command narrows each GUI-owned creation.
   */
  "chat-creations/read": {
    request: Record<string, never>;
    response: { readonly creations: readonly unknown[] };
  };
  /** The whole list is ready only after the replacement snapshot is applied. */
  "artifact-membership/refresh": {
    request: Record<string, never>;
    response: { readonly applied: boolean };
  };

  /**
   * The worker queue mints the id and can refuse a command. An id minted
   * on main could leave waitForWriteCommand watching for a record that
   * never arrives. Host writes use the queue, metadata mutations the
   * records doc. The worker carries the caller's clonable intent opaquely.
   */
  "command/enqueue": {
    request: { readonly intent: unknown };
    /**
     * Distinguish queue refusal from a failed call so the caller knows
     * when to stop waiting.
     */
    response:
      | { readonly outcome: "enqueued"; readonly commandId: string }
      | { readonly outcome: "refused" };
  };

  "command/adopt-replacement": {
    request: RuntimeWriteAdoptionRequest;
    response: { readonly accepted: boolean };
  };

  /**
   * One call covers metadata mutations. EpicMutationMap preserves the
   * per-kind response types so callers can narrow on the returned kind.
   */
  "mutation/apply": {
    request: EpicMutation;
    response: EpicMutationResult;
  };

  /**
   * Tiptap binds a Y.XmlFragment synchronously by reference, so main must
   * build the live Y.Doc from the worker's encoded history.
   *
   * The worker supplies the room id on @1 or the artifact id on the lane
   * arm. A null docKey means unavailable. A key with a null update means
   * the worker retained demand while awaiting a seed. Keep a release handle.
   */
  readonly "body/materialize": {
    readonly request: {
      readonly artifactId: string;
      readonly sourceDocGuid: string | null;
      readonly binding?: WriteBinding;
      readonly previousHold?: HoldId;
      readonly pendingCompletionIds?: readonly CompletionId[];
    };
    readonly response: {
      readonly docKey: string | null;
      readonly update: Uint8Array | null;
      /**
       * A seed without a guid is forward-only. For named seeds, guard
       * demotion by guid and ignore stale replies after a generation change.
       * A recreated artifact can have unrelated history under the same id.
       */
      readonly docGuid: string | null;
      readonly seedMode: ArtifactBodySeedMode;
      /**
       * Base64 host watermark at encoding. Null means not established
       * and must never default to an empty string.
       */
      readonly hostStateVector: string | null;
      /** The position the server named for the copy these bytes are. */
      readonly publishedSeq?: number;
      /**
       * Install known remote presence with the doc. Awareness reports
       * changes, so existing peers could otherwise be invisible until
       * their next heartbeat. A push from this handler could arrive before
       * main installs Awareness and be discarded as an unknown docKey.
       *
       * No hold or no peers means nothing to replay.
       */
      readonly awarenessFrames: readonly Uint8Array[];
      readonly replay?: ArtifactBodyReplaySource;
      readonly hold?: HoldId;
      readonly attachment?: AttachmentId;
      readonly sources?: readonly OwedSource[];
      readonly settledCompletions?: readonly SettledBodyCompletion[];
      readonly workerOwesBodyWork?: true;
      readonly authoritySnapshot?: Uint8Array;
    };
  };
  /**
   * Release retained demand separately from settling bytes. This includes
   * holds awaiting a seed and forward-only bodies without a guid. Local
   * divergence or remote presence can pin the room, so release must
   * return a verdict using the same reasons as demotion.
   *
   * FIFO orders invocation but async handlers can interleave. Main releases
   * a hold only after body/materialize resolves with the grant, so release
   * cannot overtake its creation. The worker releases synchronously.
   */
  readonly "body/release": {
    readonly request: {
      readonly docKey: string;
      readonly binding?: WriteBinding;
      readonly hold?: HoldId;
    };
    readonly response: {
      readonly released: boolean;
      readonly reason: "not-held" | "newer-generation" | "pinned" | null;
    };
  };
  readonly "body/demote": {
    readonly request: {
      readonly docKey: string;
      readonly generation: number;
      /** The identity the caller materialized at - see `body/materialize`. */
      readonly docGuid: string;
      readonly update: Uint8Array;
      readonly binding?: WriteBinding;
      readonly hold?: HoldId;
    };
    readonly response: {
      readonly accepted: boolean;
      readonly settledBytes: number;
      /**
       * Main must retain the live doc until the worker accepts the bytes.
       * Null means accepted. A pinned room is still in use, so keep following
       * its proof. A newer generation can mean replacement or reacquisition.
       * With no hold the worker has nowhere to settle the bytes.
       */
      readonly reason: "not-held" | "newer-generation" | "pinned" | null;
    };
  };
  /** Place or prove a carry on the named body lane's current seed. */
  readonly "body/accept-carry": {
    readonly request: {
      readonly artifactId: string;
      readonly binding: WriteBinding;
      readonly target: BodyTarget;
      readonly docGuid: string;
      readonly generation: number;
      readonly update: Uint8Array | null;
      /**
       * `update` as the edits it was joined from, in their order. The body's
       * queue sends them apart where one write would be too large.
       */
      readonly parts?: readonly Uint8Array[];
      readonly seedSnapshot: Uint8Array;
      /** What `update` places of earlier documents, when that can be said. */
      readonly placed?: ArtifactPlacing;
      /**
       * What the parts up to and including `part` place of earlier documents:
       * stated with a write that ends there while later parts still wait.
       */
      readonly placedThrough?: readonly {
        readonly part: number;
        readonly placed: ArtifactPlacing;
      }[];
    } & (
      | { readonly admission?: undefined; readonly attemptId?: undefined }
      | {
          /** Apply an unheld proposal, or await authority coverage of an applied update. */
          readonly admission: "apply" | "coverage";
          readonly attemptId?: undefined;
          readonly update: Uint8Array;
        }
      | {
          readonly admission: "prepare" | "commit" | "cancel";
          readonly attemptId: CompletionId;
        }
      /**
       * A read check, with no write admission: whether the named lane's
       * covered copy, as served at this generation and document, is still
       * `seedSnapshot`. It answers on a read-only lane and before a writable
       * role alike, and nothing is placed, reserved or sent. For acknowledged
       * words already proved against that seed.
       */
      | {
          readonly admission: "read";
          readonly attemptId?: undefined;
          readonly update: null;
        }
    );
    readonly response: {
      readonly covered: boolean;
      /** The worker reserved a prepared handoff or integrated an unheld proposal. */
      readonly admitted?: true;
    };
  };
  /** Observe only an artifact whose outgoing body is held across takeover. */
  readonly "body/takeover-seed": {
    readonly request: {
      readonly artifactId: string;
      readonly cursor: number | null | "release";
    };
    readonly response: { readonly seed: ArtifactBodyTakeoverSeed | null };
  };
  /**
   * What the server holds of the documents held edits were made in, as said of
   * the document `docGuid` it serves now. Only what it states: an empty answer
   * proves nothing. `heldSince` is a saved version from before all held edits.
   */
  readonly "body/session-records": {
    readonly request: {
      readonly artifactId: string;
      readonly docGuid: string;
      readonly sessions: readonly string[];
      readonly heldSince?: number;
    };
    readonly response: {
      readonly records: readonly ArtifactArrivalRecord[];
      /** Only the live opening on which the server said nothing arrived. */
      readonly opening?: BodyRecordsOpening;
      /** Set when at least one asked document came back `unread` with `askAgain: true`. */
      readonly askAgain?: true;
      /** Set when the answer contained an entry this app could not read. */
      readonly unreadableEntry?: true;
      /** Set when a `@1.10` server answered without naming an asked document. */
      readonly missingAsked?: true;
    };
  };
  readonly "body/read-carry": {
    readonly request: {
      readonly artifactId?: string;
    };
    readonly response: ArtifactBodyCarryManifest;
  };
  /**
   * Whether document batches may start. Answered once it is in force, so every
   * batch that started before the reply was reported before it, on this port.
   */
  readonly "body/pause-sending": {
    readonly request: { readonly paused: boolean };
    readonly response: Readonly<Record<string, never>>;
  };
  /**
   * Forward the editor's local update to the worker lane without blocking
   * the editor. A call correlates the lane's SendOutcome with this edit.
   * Surface dropped updates. Never retry queued ones because that would
   * duplicate the update.
   */
  readonly "body/update": {
    readonly request: {
      readonly docKey: string;
      readonly docGuid: string | null;
      readonly localSequence: number;
      readonly update: Uint8Array;
      readonly replay?: ArtifactBodyReplayCompletion;
      readonly binding?: WriteBinding;
      readonly attachment?: AttachmentId;
      /** The renderer retained this exact authored edit under binding and localSequence. */
      readonly rendererOwned?: true;
      readonly completion?: ReplayCompletion;
    };
    readonly response: {
      readonly outcome: SendOutcome;
      readonly admission?: Admission;
    };
  };
}

/**
 * Merge a delta into the offered replica. Install a full seed with the same
 * guid but replace the body on a guid change to avoid joining unrelated
 * histories under one artifact id.
 */
export type ArtifactBodySeedMode = "full" | "delta-against-offer";

/** The life of an answer on the worker lane that received it. */
export interface BodyRecordsOpening {
  readonly stamp: string;
  readonly docGuid: string;
  readonly expires: number;
}
/** What a server says of held edits of one document: what it has, or nothing. */
export type ArtifactArrivalRecord =
  | ArtifactSeedCoverage
  | Extract<ArtifactSessionRecordV18, { readonly result: "nothing" }>;

/** Same cut of the retired document, before and after its uncovered local edits. */
export interface ArtifactBodyReplaySource {
  /** The individual authored frame, when this source represents a single edit. */
  readonly workerUpdate?: Uint8Array;
  readonly sourceDocGuid: string;
  readonly baseUpdate: Uint8Array;
  readonly localUpdate: Uint8Array;
  readonly includedLocalSequence: number;
  /**
   * Read back from the device: the app closed since the edit was typed, and no
   * longer knows whether it had placed it in a later document already.
   */
  readonly restored?: true | undefined;
  /**
   * A saved version of the artifact whose text the window showed before the
   * edit was typed, so one that cannot hold it. Absent when it knew none.
   */
  readonly knownSeq?: number | undefined;
}

export interface ArtifactBodyTakeoverSeed {
  readonly generation: number;
  readonly docGuid: string;
  readonly update: Uint8Array;
  readonly receipt: ArtifactSeedCoverage | undefined;
  /**
   * The chain position this seed derives from, raised by a refresh on the
   * same document, attachment and generation. Absent when the server stated
   * none.
   */
  readonly publishedSeq?: number;
}

/** Private renderer/worker evidence. These identities never cross the host wire. */
export type WriteBinding = string;
export type AttachmentId = string;
export type HoldId = string;
export type CutId = string;
export type CompletionId = string;

export type BodyTarget = Readonly<{
  attachment: AttachmentId;
  docGuid: string;
  hold: HoldId;
}>;

export type OwedSource = ArtifactBodyReplaySource &
  Readonly<{
    readonly archiveId?: CutId;
    cutId: CutId;
    sourceAttachment?: AttachmentId;
  }>;

export type CutUse = Readonly<{
  cutId: CutId;
  throughLocalSequence: number;
}>;

export type ReplayCompletion = Readonly<{
  id: CompletionId;
  target: BodyTarget;
  /** What is stated of the edits placed here, for the server. */
  placed?: ArtifactPlacing;
  sources: readonly CutUse[];
  rendererSequences: readonly number[];
  rendererUpdates?: readonly Readonly<{
    cutId: CutId;
    sequences: readonly number[];
    update: Uint8Array;
    basisUpdate?: Uint8Array;
  }>[];
  placement:
    | Readonly<{ kind: "write"; carriedUpdate?: Uint8Array | null }>
    | Readonly<{ kind: "equal"; comparedViewSnapshot: Uint8Array }>;
}>;

export const SUPERSEDED_BODY_GRANT = "artifact body grant was superseded";

export type Admission =
  | Readonly<{ kind: "refused" }>
  | Readonly<{ kind: "worker-owned"; dirtyRevision: number }>
  | Readonly<{ kind: "authority-covered" }>;

export type SettledBodyCompletion = Readonly<{
  id: CompletionId;
  admission: Exclude<Admission, { kind: "refused" }>;
}>;

/** Local custody cleared by the successor, without claiming anything about the source host. */
export interface BodyOwnerCoverage {
  readonly artifactId: string;
  readonly binding: WriteBinding;
  readonly rendererSequences: readonly number[];
  readonly workerCuts: readonly CutUse[];
}

export interface BodyCarryAdmissionGroup {
  readonly artifactId: string;
  readonly binding: WriteBinding;
  readonly sequences: readonly number[];
}

export interface ArtifactBodyCarryManifest {
  readonly bodies: readonly {
    readonly artifactId: string;
    readonly cutId?: CutId;
    readonly source: ArtifactBodyReplaySource;
  }[];
  /** Transport copies whose original renderer ref still owns delivery. */
  readonly admittedCuts?: readonly BodyCarryAdmissionGroup[];
  readonly complete: boolean;
  readonly bodyComplete?: boolean;
}

export interface ArtifactBodyReplayCompletion {
  readonly sourceDocGuid: string;
  readonly throughLocalSequence: number;
}

/**
 * Worker calls use main's unary requester because it shares the transport's
 * process-wide RemoteSession cache. Main reduces errors to cloneable data
 * so the worker need not reconstruct exception types.
 *
 * Document the main-only dependency and the need for an answer for every
 * new call. The MAIN_CALL_KINDS test pins both current kinds.
 */
export interface MainCallMap {
  /**
   * The queue needs the host receipt or a classified failure. Main sends
   * through the shared requester and classifies errors before crossing the
   * bridge. The worker throws a carrier and unwraps it in classifyFailure
   * to preserve the shared queue contract.
   */
  readonly "main/write-command": {
    readonly request: {
      readonly commandId: string;
      /** The intent, already reduced to its clonable wire form by the caller. */
      readonly intent: unknown;
      /** The queue's attempt this request is, which a lane write's mark names. */
      readonly attempt: number;
      /**
       * Every value a lane write's field may show with no peer's edit: the one
       * the person started from, and those this device's earlier writes of the
       * field may have set. `null` where the queue does not know what the
       * person started from, and for any other write. The queue judges nothing
       * on them: it can be behind the pin, and main holds the pin's answer.
       */
      readonly fieldValues: readonly (string | number | null)[] | null;
      /** The records view of the original Delete press, when known. */
      readonly deleteViewId?: string | undefined;
    };
    readonly response: WriteCommandOutcome;
  };
  /**
   * Use main's requester for these unary calls so they share the remote
   * session with the stream. The worker refreshes workspace context for
   * snapshotMeta. A migration retry needs a reply to confirm acceptance.
   *
   * Workspace context and epic.retryMigration@1.0 share the lane support
   * floor and degrade together on unsupported hosts. Check support for
   * epic.retryChatMigration@1.0 separately before offering Try again.
   */
  readonly "main/lane-unary": {
    readonly request: LaneUnaryRequest;
    readonly response: LaneUnaryOutcome;
  };
}

/**
 * Main supplies the session's epicId for lane calls and writes. Never trust
 * a worker to select the epic across this boundary.
 */
export type LaneUnaryRequest =
  | { readonly kind: "workspace-context" }
  | { readonly kind: "retry-migration" }
  | { readonly kind: "retry-chat-migration" };

/**
 * Lane failures need only a reason string because no command queue
 * chooses a retry policy. Context reads retry on refresh. Tag successes
 * by kind because all lane calls share one reply parser.
 */
export type LaneUnaryOutcome =
  | {
      readonly ok: true;
      readonly kind: "workspace-context";
      readonly context: EarlyMetaEpic;
    }
  | { readonly ok: true; readonly kind: "retry-migration" }
  | {
      readonly ok: true;
      readonly kind: "retry-chat-migration";
      readonly response: RetryChatMigrationResponse;
    }
  | { readonly ok: false; readonly reason: string };

/** Time left on an unanswered computer Delete after its first handoff. */
export interface ArtifactDeleteReplyExpiry {
  readonly wallDeadlineMs: number;
  readonly remainingMs: number;
}

/**
 * Preserve the queue's CommandSendFailure contract. Queued writes need their
 * retry policy and unknown outcomes must not be retried blindly. Preserve
 * the full resolution, including code and reason for authority rejections.
 */
export type WriteCommandOutcome =
  | {
      readonly ok: true;
      readonly hostId: string;
      readonly deleted?: boolean;
      /** For a lane write main marked, `null` for any other. */
      readonly lane: LaneReplySighting | null;
    }
  | {
      readonly ok: false;
      readonly failure: CommandSendFailure;
      readonly deleteExpiry?: ArtifactDeleteReplyExpiry;
      /**
       * Whether this attempt may have run at the host, or for a lane write
       * any attempt of it. A `queued` failure says only that the write waits
       * to go again.
       */
      readonly mayHaveRun?: boolean;
      /**
       * For a lane write, whether it waits to go again and this attempt is
       * known not to have run: it never left, or the host answered so.
       * `mayHaveRun` cannot say so where an earlier attempt may have run.
       */
      readonly attemptDidNotRun?: boolean;
    };

export type MainCallKind = keyof MainCallMap;

export type MainCallRequest<K extends MainCallKind> = MainCallMap[K]["request"];

export type WriteCommandSendContext = Pick<
  MainCallRequest<"main/write-command">,
  "fieldValues" | "deleteViewId"
>;
export type MainCallResponse<K extends MainCallKind> =
  MainCallMap[K]["response"];

export const MAIN_CALL_KIND_COVERAGE: {
  readonly [K in MainCallKind]: true;
} = { "main/write-command": true, "main/lane-unary": true };

/**
 * Derive the kinds from the exhaustive record. A separate array can omit
 * a new kind and leave the membership test passing.
 */
export const MAIN_CALL_KINDS: readonly MainCallKind[] = Object.keys(
  MAIN_CALL_KIND_COVERAGE,
).filter((key): key is MainCallKind =>
  Object.hasOwn(MAIN_CALL_KIND_COVERAGE, key),
);

export type MainCall = {
  [K in MainCallKind]: {
    readonly kind: K;
    readonly request: MainCallRequest<K>;
  };
}[MainCallKind];

const MAIN_CALL_BUILDERS: {
  readonly [K in MainCallKind]: (request: MainCallRequest<K>) => MainCall;
} = {
  "main/write-command": (request) => ({ kind: "main/write-command", request }),
  "main/lane-unary": (request) => ({ kind: "main/lane-unary", request }),
};

export function buildMainCall<K extends MainCallKind>(
  kind: K,
  request: MainCallRequest<K>,
): MainCall {
  return MAIN_CALL_BUILDERS[kind](request);
}

/**
 * Response parsers for the worker->main direction, for the same reason the
 * other direction has them: the pending table is keyed by call id and cannot
 * carry each entry's response type.
 */
export const MAIN_CALL_RESPONSE_PARSERS: {
  readonly [K in MainCallKind]: (value: unknown) => MainCallResponse<K> | null;
} = {
  "main/write-command": (value) => {
    if (!isRecord(value)) return null;
    if (value.ok === true) {
      const lane =
        value.lane === null ? null : parseLaneReplySighting(value.lane);
      return typeof value.hostId === "string" &&
        (value.lane === null || lane !== null)
        ? {
            ok: true,
            hostId: value.hostId,
            lane,
            ...(typeof value.deleted === "boolean"
              ? { deleted: value.deleted }
              : {}),
          }
        : null;
    }
    if (value.ok !== false) return null;
    const failure = parseCommandSendFailure(value.failure);
    const { deleteExpiry } = value;
    return failure === null
      ? null
      : {
          ok: false,
          failure,
          ...(isRecord(deleteExpiry) &&
          typeof deleteExpiry.wallDeadlineMs === "number" &&
          Number.isFinite(deleteExpiry.wallDeadlineMs) &&
          typeof deleteExpiry.remainingMs === "number" &&
          Number.isFinite(deleteExpiry.remainingMs) &&
          deleteExpiry.remainingMs >= 0
            ? {
                deleteExpiry: {
                  wallDeadlineMs: deleteExpiry.wallDeadlineMs,
                  remainingMs: deleteExpiry.remainingMs,
                },
              }
            : {}),
          ...(typeof value.mayHaveRun === "boolean"
            ? { mayHaveRun: value.mayHaveRun }
            : {}),
          ...(typeof value.attemptDidNotRun === "boolean"
            ? { attemptDidNotRun: value.attemptDidNotRun }
            : {}),
        };
  },
  "main/lane-unary": (value) => {
    if (!isRecord(value)) return null;
    if (value.ok === false) {
      return typeof value.reason === "string"
        ? { ok: false, reason: value.reason }
        : null;
    }
    if (value.ok !== true) return null;
    if (value.kind === "retry-migration") return { ok: true, kind: value.kind };
    if (value.kind === "retry-chat-migration") {
      const response = retryChatMigrationResponseSchema.safeParse(
        value.response,
      );
      return response.success
        ? { ok: true, kind: value.kind, response: response.data }
        : null;
    }
    if (value.kind !== "workspace-context") return null;
    // Use the legacy earlyMeta frame schema so nested context validation
    // cannot drift from the protocol.
    const parsed = earlyMetaEpicSchema.safeParse(value.context);
    return parsed.success
      ? { ok: true, kind: "workspace-context", context: parsed.data }
      : null;
  },
};

function parseLaneReplySighting(value: unknown): LaneReplySighting | null {
  if (!isRecord(value) || typeof value.attempt !== "number") return null;
  const heardUnder = parseRecordScope(value.heardUnder);
  const answer = parseLanePinAnswer(value.answer);
  return heardUnder === undefined || answer === null
    ? null
    : { attempt: value.attempt, heardUnder, answer };
}

/** A record mode's scope, `null` for none, `undefined` where malformed. */
function parseRecordScope(
  value: unknown,
): LanePinObservation["heardUnder"] | undefined {
  if (value === null) return null;
  return isRecord(value) &&
    typeof value.authorityEpoch === "string" &&
    typeof value.cycle === "number"
    ? { authorityEpoch: value.authorityEpoch, cycle: value.cycle }
    : undefined;
}

function parseLanePinAnswer(
  value: unknown,
): LanePinObservation["answer"] | null {
  if (!isRecord(value)) return null;
  switch (value.state) {
    case "deleted":
      return { state: "deleted" };
    case "unknownId":
      return { state: "unknownId" };
    case "unanswered":
      return { state: "unanswered" };
    case "live":
      return parseLiveLaneAnswer(value);
    default:
      return null;
  }
}

function parseLiveLaneAnswer(
  value: Record<string, unknown>,
): LanePinObservation["answer"] | null {
  const { identity, title, status, parentId } = value;
  return isRecord(identity) &&
    typeof identity.kind === "string" &&
    typeof identity.createdAt === "number" &&
    typeof title === "string" &&
    (status === null || typeof status === "number") &&
    (parentId === null || typeof parentId === "string")
    ? {
        state: "live",
        identity: { kind: identity.kind, createdAt: identity.createdAt },
        title,
        status,
        parentId,
      }
    : null;
}

/**
 * Check every verdict field. Without boundedRetry the queue cannot decide
 * whether the command can wait offline without a deadline.
 */
function parseCommandSendFailure(value: unknown): CommandSendFailure | null {
  if (!isRecord(value)) return null;
  if (value.kind === "queued") {
    // A missing retryAfterMs could strand a command with no wakeup.
    // An explicit null waits for an external drain.
    const retryAfterMs: unknown = value.retryAfterMs;
    return typeof value.reason === "string" &&
      typeof value.boundedRetry === "boolean" &&
      (retryAfterMs === null || typeof retryAfterMs === "number")
      ? {
          kind: "queued",
          reason: value.reason,
          boundedRetry: value.boundedRetry,
          retryAfterMs,
        }
      : null;
  }
  if (value.kind === "unknown-outcome") {
    return typeof value.reason === "string"
      ? { kind: "unknown-outcome", reason: value.reason }
      : null;
  }
  if (value.kind !== "rejected") return null;
  const resolution = parseCommandResolution(value.resolution);
  return resolution === null ? null : { kind: "rejected", resolution };
}

/**
 * Rebuild plain data even for authority rejections. Abandoned means main
 * refused a lane write at its last check.
 */
function parseCommandResolution(value: unknown): CommandResolution | null {
  if (!isRecord(value)) return null;
  if (value.kind === "abandoned") return { kind: "abandoned" };
  if (value.kind === "committed") {
    const { hostId, entityVersion } = value;
    if (typeof hostId !== "string") return null;
    if (entityVersion !== null && typeof entityVersion !== "number")
      return null;
    return { kind: "committed", hostId, entityVersion };
  }
  if (value.kind === "rejected") {
    const { code, reason, retryable } = value;
    return typeof code === "string" &&
      typeof reason === "string" &&
      typeof retryable === "boolean"
      ? { kind: "rejected", code, reason, retryable }
      : null;
  }
  if (value.kind !== "superseded") return null;
  const { observedAtMs, via } = value;
  return typeof observedAtMs === "number" && typeof via === "string"
    ? { kind: "superseded", observedAtMs, via }
    : null;
}

export type RuntimeWorkerCallKind = keyof RuntimeWorkerCallMap;

/**
 * Pin calls to the protocol version too. A stale worker could otherwise
 * answer ready and then leave every mutation unserved.
 */
const RUNTIME_WORKER_CALL_COVERAGE: {
  readonly [K in RuntimeWorkerCallKind]: true;
} = {
  "body/materialize": true,
  "body/release": true,
  "body/demote": true,
  "body/accept-carry": true,
  "body/takeover-seed": true,
  "body/session-records": true,
  "body/read-carry": true,
  "body/pause-sending": true,
  "body/update": true,
  "mutation/apply": true,
  "artifact-membership/refresh": true,
  "command/enqueue": true,
  "command/adopt-replacement": true,
  "chat-creations/read": true,
};

export const RUNTIME_WORKER_CALL_KINDS: readonly RuntimeWorkerCallKind[] =
  Object.keys(RUNTIME_WORKER_CALL_COVERAGE).filter(
    (key): key is RuntimeWorkerCallKind =>
      Object.hasOwn(RUNTIME_WORKER_CALL_COVERAGE, key),
  );

export type RuntimeWorkerCallRequest<K extends RuntimeWorkerCallKind> =
  RuntimeWorkerCallMap[K]["request"];

export type RuntimeWorkerCallResponse<K extends RuntimeWorkerCallKind> =
  RuntimeWorkerCallMap[K]["response"];

/**
 * Index the map by K so a generic caller can construct a member assignable
 * to the union. TypeScript cannot relate a generic literal directly to the
 * distributed union (TS2322).
 */
export type RuntimeWorkerCallByKind = {
  readonly [K in RuntimeWorkerCallKind]: {
    readonly kind: K;
    readonly request: RuntimeWorkerCallRequest<K>;
  };
};

/**
 * Index by kind to preserve the link between each kind and its request.
 */
export type RuntimeWorkerCall = RuntimeWorkerCallByKind[RuntimeWorkerCallKind];

/**
 * Use literal kinds in each builder so TypeScript checks the request
 * against that exact envelope. A cast in a generic builder would bypass
 * the check where the request first binds to its kind.
 */
const CALL_BUILDERS: {
  readonly [K in RuntimeWorkerCallKind]: (
    request: RuntimeWorkerCallRequest<K>,
  ) => RuntimeWorkerCallByKind[K];
} = {
  "body/materialize": (request) => ({ kind: "body/materialize", request }),
  "body/release": (request) => ({ kind: "body/release", request }),
  "body/demote": (request) => ({ kind: "body/demote", request }),
  "body/accept-carry": (request) => ({ kind: "body/accept-carry", request }),
  "body/takeover-seed": (request) => ({ kind: "body/takeover-seed", request }),
  "body/session-records": (request) => ({
    kind: "body/session-records",
    request,
  }),
  "body/read-carry": (request) => ({ kind: "body/read-carry", request }),
  "body/pause-sending": (request) => ({ kind: "body/pause-sending", request }),
  "body/update": (request) => ({ kind: "body/update", request }),
  "mutation/apply": (request) => ({ kind: "mutation/apply", request }),
  "artifact-membership/refresh": (request) => ({
    kind: "artifact-membership/refresh",
    request,
  }),
  "command/enqueue": (request) => ({ kind: "command/enqueue", request }),
  "command/adopt-replacement": (request) => ({
    kind: "command/adopt-replacement",
    request,
  }),
  "chat-creations/read": (request) => ({
    kind: "chat-creations/read",
    request,
  }),
};

/** Builds the envelope for one call, with its kind and request correlated. */
export function buildRuntimeWorkerCall<K extends RuntimeWorkerCallKind>(
  kind: K,
  request: RuntimeWorkerCallRequest<K>,
): RuntimeWorkerCall {
  return CALL_BUILDERS[kind](request);
}

/**
 * Send error names and messages because structured clone cannot preserve
 * custom exception prototypes reliably. Main must not depend on worker
 * error subclasses.
 */
export type BridgeCallResult<TResponse> =
  | { readonly outcome: "ok"; readonly value: TResponse }
  | {
      readonly outcome: "error";
      readonly name: string;
      readonly message: string;
    };

export type MainToWorkerFrame =
  | { readonly frame: "event"; readonly event: MainToWorkerEvent }
  | {
      readonly frame: "call";
      readonly callId: number;
      readonly call: RuntimeWorkerCall;
    }
  | {
      readonly frame: "main-result";
      readonly callId: number;
      readonly result: BridgeCallResult<MainCallResponse<MainCallKind>>;
    };

export type WorkerToMainFrame =
  | { readonly frame: "event"; readonly event: WorkerToMainEvent }
  | {
      readonly frame: "result";
      readonly callId: number;
      readonly result: BridgeCallResult<
        RuntimeWorkerCallResponse<RuntimeWorkerCallKind>
      >;
    }
  | {
      /**
       * A distinct tag identifies calls to main without inferring direction.
       */
      readonly frame: "main-call";
      readonly callId: number;
      readonly call: MainCall;
    };

/**
 * Both ends ship together. Check frame tags and envelope shape for stale
 * chunks or stray messages without validating every nested field. Drop
 * unrecognized frames because throwing in a message listener leaves an
 * unhandled error with no route to the waiting caller.
 */
export function isMainToWorkerFrame(
  value: unknown,
): value is MainToWorkerFrame {
  if (!isRecord(value)) return false;
  if (value.frame === "event") return isRecord(value.event);
  if (value.frame === "main-result") {
    return typeof value.callId === "number" && isRecord(value.result);
  }
  return (
    value.frame === "call" &&
    typeof value.callId === "number" &&
    isRecord(value.call) &&
    typeof value.call.kind === "string"
  );
}

export function isWorkerToMainFrame(
  value: unknown,
): value is WorkerToMainFrame {
  if (!isRecord(value)) return false;
  if (value.frame === "event") {
    if (!isRecord(value.event)) return false;
    const { kind, docGuid, attachment } = value.event;
    if (kind === "body/cuts-covered") {
      const { docKey, binding, sequences, acknowledgement, archives } =
        value.event;
      if (
        archives !== undefined &&
        (!Array.isArray(archives) ||
          !archives.every(
            (use: unknown) =>
              isRecord(use) &&
              isBodyIdentity(use.cutId) &&
              Number.isSafeInteger(use.throughLocalSequence) &&
              typeof use.throughLocalSequence === "number" &&
              use.throughLocalSequence >= 0,
          ))
      )
        return false;
      return (
        isBodyIdentity(docKey) &&
        isBodyIdentity(binding) &&
        Array.isArray(sequences) &&
        sequences.every(isBodySequence) &&
        (acknowledgement === undefined
          ? sequences.length > 0 ||
            (Array.isArray(archives) && archives.length > 0)
          : isBodyCutAcknowledgement(acknowledgement) &&
            (sequences.length > 0 || statesPosition(acknowledgement)))
      );
    }
    if (kind === "body/offered")
      return (
        isBodyIdentity(value.event.docKey) &&
        typeof value.event.offered === "boolean"
      );
    if (kind === "body/placed-refused")
      return isBodyIdentity(value.event.docKey) && isBodyIdentity(docGuid);
    if (
      (kind === "body/doc-in" || kind === "body/awareness-in") &&
      attachment !== undefined
    ) {
      return isBodyIdentity(docGuid) && isBodyIdentity(attachment);
    }
    return true;
  }
  if (value.frame === "main-call") {
    return (
      typeof value.callId === "number" &&
      isRecord(value.call) &&
      typeof value.call.kind === "string"
    );
  }
  return (
    value.frame === "result" &&
    typeof value.callId === "number" &&
    isRecord(value.result)
  );
}

/**
 * The pending table indexes replies by call id. Parse each reply with
 * the expected kind's parser to recover the type without a cast. A stale
 * handler can answer with another call's payload. Return null on mismatch
 * so the endpoint rejects it at the boundary and names the kind.
 */
export const CALL_RESPONSE_PARSERS: {
  readonly [K in RuntimeWorkerCallKind]: (
    value: unknown,
  ) => RuntimeWorkerCallResponse<K> | null;
} = {
  "chat-creations/read": (value) => {
    if (!isRecord(value)) return null;
    const creations: unknown = value.creations;
    return Array.isArray(creations) ? { creations } : null;
  },
  "command/adopt-replacement": (value) => {
    if (!isRecord(value)) return null;
    return typeof value.accepted === "boolean"
      ? { accepted: value.accepted }
      : null;
  },
  "artifact-membership/refresh": (value) =>
    isRecord(value) && typeof value.applied === "boolean"
      ? { applied: value.applied }
      : null,
  "command/enqueue": (value) => {
    if (!isRecord(value)) return null;
    if (value.outcome === "refused") return { outcome: "refused" };
    if (value.outcome !== "enqueued") return null;
    return typeof value.commandId === "string"
      ? { outcome: "enqueued", commandId: value.commandId }
      : null;
  },
  "mutation/apply": (value) => {
    if (!isRecord(value)) return null;
    const { kind, value: answer } = value;
    if (typeof kind !== "string" || !isRecord(answer)) return null;
    if (
      kind === "begin-rename" ||
      kind === "begin-epic-title" ||
      kind === "begin-reparent"
    ) {
      const requestId = answer.requestId;
      if (requestId !== null && typeof requestId !== "string") return null;
      return { kind, value: { requestId } };
    }
    if (kind === "retire-pending") {
      return typeof answer.retired === "boolean"
        ? { kind, value: { retired: answer.retired } }
        : null;
    }
    if (kind === "is-latest-rename-stamp") {
      return typeof answer.latest === "boolean"
        ? { kind, value: { latest: answer.latest } }
        : null;
    }
    return null;
  },
  "body/materialize": (value) => {
    if (!isRecord(value)) return null;
    const {
      docKey,
      update,
      docGuid,
      seedMode,
      hostStateVector,
      publishedSeq,
      awarenessFrames,
      replay,
      hold,
      attachment,
      sources,
      settledCompletions,
      workerOwesBodyWork,
      authoritySnapshot,
    } = value;
    if (
      authoritySnapshot !== undefined &&
      (!isUint8Array(authoritySnapshot) || attachment === undefined)
    )
      return null;
    if (publishedSeq !== undefined && !isBodySequence(publishedSeq))
      return null;
    if (docKey !== null && typeof docKey !== "string") return null;
    if (update !== null && !isUint8Array(update)) return null;
    if (docGuid !== null && typeof docGuid !== "string") return null;
    if (seedMode !== "full" && seedMode !== "delta-against-offer") return null;
    if (hostStateVector !== null && typeof hostStateVector !== "string") {
      return null;
    }
    // Narrowed element-wise: a frame array whose members are not bytes would
    // reach `applyAwarenessUpdate` and throw inside a decoder, far from here.
    if (!Array.isArray(awarenessFrames)) return null;
    const frames: Uint8Array[] = [];
    for (const frame of awarenessFrames) {
      if (!isUint8Array(frame)) return null;
      frames.push(frame);
    }
    if (hold !== undefined && (!isBodyIdentity(hold) || docKey === null)) {
      return null;
    }
    if (
      attachment !== undefined &&
      (!isBodyIdentity(attachment) ||
        hold === undefined ||
        docGuid === null ||
        update === null)
    ) {
      return null;
    }
    if (
      workerOwesBodyWork !== undefined &&
      (workerOwesBodyWork !== true || attachment === undefined)
    ) {
      return null;
    }
    let owedSources: OwedSource[] | undefined;
    if (sources !== undefined) {
      if (attachment === undefined || !Array.isArray(sources)) return null;
      owedSources = [];
      const seen = new Set<CutId>();
      for (const item of sources) {
        if (
          !isRecord(item) ||
          !isBodyIdentity(item.cutId) ||
          seen.has(item.cutId)
        ) {
          return null;
        }
        const source = readBodyReplaySource(item);
        if (source === null) return null;
        seen.add(item.cutId);
        const { sourceAttachment, archiveId } = item;
        if (archiveId !== undefined && !isBodyIdentity(archiveId)) return null;
        if (sourceAttachment !== undefined && !isBodyIdentity(sourceAttachment))
          return null;
        owedSources.push({
          ...source,
          cutId: item.cutId,
          ...(archiveId === undefined ? {} : { archiveId }),
          ...(sourceAttachment === undefined ? {} : { sourceAttachment }),
        });
      }
    }
    const settled =
      settledCompletions === undefined
        ? undefined
        : readSettledBodyCompletions(settledCompletions);
    if (settled === null || (settled !== undefined && hold === undefined))
      return null;
    const materialized: RuntimeWorkerCallResponse<"body/materialize"> = {
      docKey,
      update,
      docGuid,
      seedMode,
      hostStateVector,
      ...(publishedSeq === undefined ? {} : { publishedSeq }),
      awarenessFrames: frames,
      ...(hold === undefined ? {} : { hold }),
      ...(attachment === undefined ? {} : { attachment }),
      ...(owedSources === undefined ? {} : { sources: owedSources }),
      ...(workerOwesBodyWork === undefined ? {} : { workerOwesBodyWork }),
      ...(authoritySnapshot === undefined ? {} : { authoritySnapshot }),
      ...(settled === undefined ? {} : { settledCompletions: settled }),
    };
    if (replay === undefined) return materialized;
    if (docGuid === null || update === null) return null;
    const source = readBodyReplaySource(replay);
    if (source === null || source.sourceDocGuid === docGuid) return null;
    return { ...materialized, replay: source };
  },
  "body/release": (value) => {
    if (!isRecord(value)) return null;
    const { released, reason } = value;
    if (typeof released !== "boolean") return null;
    // Same closed set as the demote's, narrowed the same way and for the same
    // reason: a verdict this side cannot read is not one to act on.
    if (
      reason !== null &&
      reason !== "not-held" &&
      reason !== "newer-generation" &&
      reason !== "pinned"
    ) {
      return null;
    }
    return { released, reason };
  },
  "body/demote": (value) => {
    if (!isRecord(value)) return null;
    const { accepted, settledBytes, reason } = value;
    if (typeof accepted !== "boolean") return null;
    if (typeof settledBytes !== "number") return null;
    // Reject unknown reasons here so readers cannot silently default on
    // a verdict they do not understand.
    if (
      reason !== null &&
      reason !== "not-held" &&
      reason !== "newer-generation" &&
      reason !== "pinned"
    ) {
      return null;
    }
    return { accepted, settledBytes, reason };
  },
  "body/accept-carry": (value) =>
    isRecord(value) &&
    typeof value.covered === "boolean" &&
    (value.admitted === undefined || value.admitted === true)
      ? {
          covered: value.covered,
          ...(value.admitted === true ? { admitted: true } : {}),
        }
      : null,
  "body/takeover-seed": (value) => {
    if (!isRecord(value)) return null;
    if (value.seed === null) return { seed: null };
    if (!isRecord(value.seed)) return null;
    const { generation, docGuid, update } = value.seed;
    if (
      typeof generation !== "number" ||
      !Number.isSafeInteger(generation) ||
      typeof docGuid !== "string" ||
      !isUint8Array(update)
    ) {
      return null;
    }
    const receipt = artifactSeedCoverageSchema.safeParse(value.seed.receipt);
    const { publishedSeq } = value.seed;
    // A malformed position reads as absent, as on the wire: the seed stays
    // usable and is proved as if the server stated none.
    const positioned =
      isBodySequence(publishedSeq) && publishedSeq > 0 ? publishedSeq : null;
    return {
      seed: {
        generation,
        docGuid,
        update,
        receipt: receipt.success ? receipt.data : undefined,
        ...(positioned === null ? {} : { publishedSeq: positioned }),
      },
    };
  },
  "body/session-records": (value) => {
    if (!isRecord(value) || !Array.isArray(value.records)) return null;
    const records = value.records.flatMap(
      (entry: unknown): ArtifactArrivalRecord[] => {
        const record = artifactSeedCoverageSchema.safeParse(entry);
        if (record.success) return [record.data];
        const stated = artifactSessionRecordSchemaV18.safeParse(entry);
        return stated.success && stated.data.result === "nothing"
          ? [stated.data]
          : [];
      },
    );
    return {
      records,
      ...(isRecord(value.opening) &&
      typeof value.opening.stamp === "string" &&
      typeof value.opening.docGuid === "string" &&
      typeof value.opening.expires === "number" &&
      Number.isFinite(value.opening.expires)
        ? {
            opening: {
              stamp: value.opening.stamp,
              docGuid: value.opening.docGuid,
              expires: value.opening.expires,
            },
          }
        : {}),
      ...(value.askAgain === true ? { askAgain: true as const } : {}),
      ...(value.unreadableEntry === true
        ? { unreadableEntry: true as const }
        : {}),
      ...(value.missingAsked === true ? { missingAsked: true as const } : {}),
    };
  },
  "body/pause-sending": (value) => (isRecord(value) ? {} : null),
  "body/read-carry": (value) => {
    if (!isRecord(value) || typeof value.complete !== "boolean") return null;
    if (!Array.isArray(value.bodies)) return null;
    const bodies: ArtifactBodyCarryManifest["bodies"][number][] = [];
    for (const body of value.bodies) {
      if (!isRecord(body) || typeof body.artifactId !== "string") return null;
      const source = readBodyReplaySource(body.source);
      if (source === null) return null;
      if (body.cutId !== undefined && !isBodyIdentity(body.cutId)) return null;
      bodies.push({
        artifactId: body.artifactId,
        source,
        ...(body.cutId === undefined ? {} : { cutId: body.cutId }),
      });
    }
    const admittedCuts = value.admittedCuts;
    if (admittedCuts !== undefined && !areBodyCarryAdmissions(admittedCuts))
      return null;
    return {
      bodies,
      ...(admittedCuts === undefined ? {} : { admittedCuts }),
      complete: value.complete,
      ...(typeof value.bodyComplete === "boolean"
        ? { bodyComplete: value.bodyComplete }
        : {}),
    };
  },
  "body/update": (value) => {
    if (!isRecord(value)) return null;
    const outcome = readBodySendOutcome(value.outcome);
    if (outcome === null) return null;
    if (value.admission === undefined) return { outcome };
    const admission = readBodyAdmission(value.admission);
    if (
      admission === null ||
      (admission.kind === "refused") !== (outcome.kind === "dropped")
    ) {
      return null;
    }
    return { outcome, admission };
  },
};

/**
 * Under jsdom the cloned bytes can come from Node's realm. instanceof
 * would reject them against jsdom's constructor. Check the view and type
 * tag across realms to exclude DataView and Int16Array.
 */
function isUint8Array(value: unknown): value is Uint8Array {
  return (
    ArrayBuffer.isView(value) &&
    Object.prototype.toString.call(value) === "[object Uint8Array]"
  );
}

function isBodyIdentity(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isBodySequence(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isBodyCutAcknowledgement(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { docGuid, attachment, publishedSeq } = value;
  return (
    (docGuid === null || isBodyIdentity(docGuid)) &&
    isBodyIdentity(attachment) &&
    (publishedSeq === undefined ||
      (isBodySequence(publishedSeq) && publishedSeq > 0))
  );
}

function statesPosition(acknowledgement: unknown): boolean {
  return (
    isRecord(acknowledgement) && acknowledgement.publishedSeq !== undefined
  );
}

/** Check the body evidence before a worker handler can consume a grant or cut. */
export function hasValidBodyCallRequest(call: RuntimeWorkerCall): boolean {
  const request: unknown = call.request;
  switch (call.kind) {
    case "body/materialize":
      return isRecord(request) && hasValidBodyMaterializeRequest(request);
    case "body/release":
      return (
        isRecord(request) &&
        typeof request.docKey === "string" &&
        hasValidEndScope(request)
      );
    case "body/demote":
      return (
        isRecord(request) &&
        typeof request.docKey === "string" &&
        typeof request.docGuid === "string" &&
        isBodySequence(request.generation) &&
        isUint8Array(request.update) &&
        hasValidEndScope(request)
      );
    case "body/update":
      return isRecord(request) && hasValidBodyUpdateRequest(request);
    default:
      return true;
  }
}

function hasValidBodyMaterializeRequest(
  request: Record<string, unknown>,
): boolean {
  const {
    artifactId,
    sourceDocGuid,
    binding,
    previousHold,
    pendingCompletionIds,
  } = request;
  if (
    typeof artifactId !== "string" ||
    (sourceDocGuid !== null && typeof sourceDocGuid !== "string")
  )
    return false;
  if (binding === undefined) {
    return previousHold === undefined && pendingCompletionIds === undefined;
  }
  return (
    isBodyIdentity(binding) &&
    (previousHold === undefined || isBodyIdentity(previousHold)) &&
    (pendingCompletionIds === undefined ||
      hasDistinctCompletionIds(pendingCompletionIds))
  );
}

function hasDistinctCompletionIds(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  const seen = new Set<CompletionId>();
  for (const id of value) {
    if (!isBodyIdentity(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

function readSettledBodyCompletions(
  value: unknown,
): SettledBodyCompletion[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<CompletionId>();
  const completions: SettledBodyCompletion[] = [];
  for (const item of value) {
    if (!isRecord(item) || !isBodyIdentity(item.id) || seen.has(item.id))
      return null;
    const admission = readBodyAdmission(item.admission);
    if (admission === null || admission.kind === "refused") return null;
    seen.add(item.id);
    completions.push({ id: item.id, admission });
  }
  return completions;
}

function hasValidEndScope(request: Record<string, unknown>): boolean {
  return (
    (request.binding === undefined && request.hold === undefined) ||
    (isBodyIdentity(request.binding) && isBodyIdentity(request.hold))
  );
}

function hasValidBodyUpdateRequest(request: Record<string, unknown>): boolean {
  const {
    docKey,
    docGuid,
    localSequence,
    update,
    binding,
    attachment,
    completion,
  } = request;
  if (
    (request.rendererOwned !== undefined &&
      (request.rendererOwned !== true ||
        !isBodyIdentity(binding) ||
        completion !== undefined)) ||
    typeof docKey !== "string" ||
    (docGuid !== null && typeof docGuid !== "string") ||
    !isBodySequence(localSequence) ||
    !isUint8Array(update)
  ) {
    return false;
  }
  if (binding === undefined)
    return attachment === undefined && completion === undefined;
  if (
    !isBodyIdentity(binding) ||
    !isBodyIdentity(docGuid) ||
    request.replay !== undefined
  ) {
    return false;
  }
  if (completion === undefined) return isBodyIdentity(attachment);
  return hasValidReplayCompletion(
    completion,
    docGuid,
    attachment,
    update.byteLength,
  );
}

function hasValidReplayCompletion(
  value: unknown,
  docGuid: string,
  attachment: unknown,
  updateLength: number,
): boolean {
  if (!isRecord(value) || !isBodyIdentity(value.id)) return false;
  const { target, sources, rendererSequences, placement } = value;
  if (
    !isRecord(target) ||
    target.docGuid !== docGuid ||
    !isBodyIdentity(target.hold) ||
    !isBodyIdentity(target.attachment) ||
    (attachment !== undefined && attachment !== target.attachment) ||
    !Array.isArray(sources) ||
    !Array.isArray(rendererSequences) ||
    !isRecord(placement)
  ) {
    return false;
  }
  const seen = new Set<CutId>();
  for (const use of sources) {
    if (
      !isRecord(use) ||
      !isBodyIdentity(use.cutId) ||
      !isBodySequence(use.throughLocalSequence) ||
      seen.has(use.cutId)
    ) {
      return false;
    }
    seen.add(use.cutId);
  }
  if (!hasExactBodySequences(rendererSequences)) return false;
  if (!hasValidRendererUpdates(value.rendererUpdates, seen, rendererSequences))
    return false;
  if (placement.kind === "write") {
    const { carriedUpdate } = placement;
    return (
      updateLength > 0 &&
      (carriedUpdate === undefined ||
        carriedUpdate === null ||
        (isUint8Array(carriedUpdate) && carriedUpdate.byteLength > 0))
    );
  }
  return (
    placement.kind === "equal" &&
    updateLength === 0 &&
    isUint8Array(placement.comparedViewSnapshot)
  );
}

function areBodyCarryAdmissions(
  value: unknown,
): value is readonly BodyCarryAdmissionGroup[] {
  if (!Array.isArray(value)) return false;
  const seen = new Map<string, Set<number>>();
  for (const group of value) {
    if (
      !isRecord(group) ||
      !isBodyIdentity(group.artifactId) ||
      !isBodyIdentity(group.binding) ||
      !Array.isArray(group.sequences) ||
      group.sequences.length === 0
    )
      return false;
    const key = JSON.stringify([group.artifactId, group.binding]);
    const sequences = seen.get(key) ?? new Set<number>();
    for (const sequence of group.sequences) {
      if (!isBodySequence(sequence) || sequences.has(sequence)) return false;
      sequences.add(sequence);
    }
    seen.set(key, sequences);
  }
  return true;
}

function hasExactBodySequences(
  sequences: readonly unknown[],
): sequences is readonly number[] {
  const seen = new Set<number>();
  for (const sequence of sequences) {
    if (!isBodySequence(sequence) || seen.has(sequence)) return false;
    seen.add(sequence);
  }
  return true;
}

function hasValidRendererUpdates(
  value: unknown,
  cutIds: ReadonlySet<CutId>,
  rendererSequences: readonly number[],
): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  const remainingSequences = new Set(rendererSequences);
  for (const tail of value) {
    if (
      !isRecord(tail) ||
      !isBodyIdentity(tail.cutId) ||
      !cutIds.has(tail.cutId) ||
      !Array.isArray(tail.sequences) ||
      tail.sequences.length === 0 ||
      !isUint8Array(tail.update) ||
      tail.update.byteLength === 0 ||
      (tail.basisUpdate !== undefined && !isUint8Array(tail.basisUpdate))
    ) {
      return false;
    }
    for (const seq of tail.sequences) {
      if (!isBodySequence(seq) || !remainingSequences.delete(seq)) return false;
    }
  }
  return true;
}

function readBodySendOutcome(value: unknown): SendOutcome | null {
  if (!isRecord(value)) return null;
  if (value.kind === "sent") return { kind: "sent" };
  if (value.kind !== "queued" && value.kind !== "dropped") return null;
  return typeof value.reason === "string"
    ? { kind: value.kind, reason: value.reason }
    : null;
}

function readBodyAdmission(value: unknown): Admission | null {
  if (!isRecord(value)) return null;
  if (value.kind === "refused" || value.kind === "authority-covered") {
    return { kind: value.kind };
  }
  if (
    value.kind === "worker-owned" &&
    isBodySequence(value.dirtyRevision) &&
    value.dirtyRevision > 0
  ) {
    return { kind: value.kind, dirtyRevision: value.dirtyRevision };
  }
  return null;
}

function readBodyReplaySource(value: unknown): ArtifactBodyReplaySource | null {
  if (!isRecord(value)) return null;
  const {
    sourceDocGuid,
    baseUpdate,
    localUpdate,
    workerUpdate,
    includedLocalSequence,
  } = value;
  if (
    typeof sourceDocGuid !== "string" ||
    !isUint8Array(baseUpdate) ||
    !isUint8Array(localUpdate) ||
    (workerUpdate !== undefined && !isUint8Array(workerUpdate)) ||
    typeof includedLocalSequence !== "number" ||
    !Number.isSafeInteger(includedLocalSequence) ||
    includedLocalSequence < 0
  ) {
    return null;
  }
  return {
    sourceDocGuid,
    baseUpdate,
    localUpdate,
    includedLocalSequence,
    ...(workerUpdate === undefined ? {} : { workerUpdate }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
