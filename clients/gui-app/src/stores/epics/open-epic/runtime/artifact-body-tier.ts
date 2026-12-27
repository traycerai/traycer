import {
  MAX_ARTIFACT_SESSION_RECORDS,
  type ArtifactPlacing,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  captureRendererBodyCut,
  type RendererBodyBasis,
} from "./worker/renderer-body-cut";
import {
  bodyBatchContainsProof,
  bodyProofsOverlap,
  readBodyBatchProof,
  snapshotContainsBodyProof,
  type BodyBatchProof,
  snapshotContainsBodyUpdate,
  snapshotContainsSnapshot,
  sharesHistory,
} from "./body-update-coverage";
import { joinedRequirements, type CheckedPlacing } from "./held-deletion";
import { completeSnapshot } from "./worker/owed-body-work";
import { bodyOwesWork } from "./body-work-custody";
import type {
  Admission,
  ArtifactBodyCarryManifest,
  ArtifactBodyReplaySource,
  AttachmentId,
  BodyTarget,
  BodyOwnerCoverage,
  CompletionId,
  CutId,
  CutUse,
  OwedSource,
  ReplayCompletion,
  BodyCutAcknowledgement,
  BodyCutCoverage,
  BodyOffered,
  BodyPlacedRefused,
  RuntimeWorkerCallRequest,
  WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
/**
 * The artifact-body hot/cold tier: which rooms are live `Y.Doc`s, which are
 * encoded bytes, and what pins one against being demoted.
 *
 * Re-homed from the open-epic closure - two maps, three side tables, a counter,
 * eight constants and twenty-two closures, `store.ts:1204-1917`. **Moved, not
 * rewritten.** The tuning here is load-bearing and has history: the hot cap was
 * 8 and evicted on ordinary scrolling, the collapse triggers latch on
 * bytes-since-collapse rather than total bytes for a reason that is written
 * down at each of them, and the pin predicate has three arms that each cost
 * correctness rather than memory if dropped. Every one of those comments came
 * with the code.
 *
 * What DID change: `window.setTimeout` became the injected scheduler, and the
 * LRU counter became the shared `MonotonicSequence`. Both are worker-portability
 * requirements, and the second is the same counter with the same reason - a
 * counter rather than a clock so eviction order is deterministic under fake
 * timers.
 *
 * ## The lease surface, and the one signature that is still local
 *
 * This IS the shared `LeaseRegistry`, and its demand book is the only one -
 * `leaseCount` is what the seeding path below asks to decide whether an
 * arriving snapshot materialises hot or is filed cold, rather than any counter
 * of its own.
 *
 * The `"awaiting-seed"` grant is the arm that matters here and it carries a
 * lease. A room reports `ready` on first observation independently of any
 * snapshot, so an editor can mount on a room with no bytes anywhere; the demand
 * it registers is what makes the NEXT `artifactRoomSnapshot` materialise the
 * room instead of filing it cold. A grant that withheld the lease until bytes
 * existed would strand that editor.
 *
 * `acquireSync` exists beside the contract's async `acquire` for exactly one
 * reason: today's call site - the store's `acquireArtifactBodyLease` - is
 * synchronous, and the shared interface is async because materialising will
 * mean transferring bytes across a thread boundary once the cold tier moves
 * into a worker. There is still ONE implementation; `acquire` awaits nothing
 * and only wraps it, so the two cannot drift. The worker relocation deletes the
 * sync one and makes its caller async.
 */
import type { ArtifactBodySeedMode } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import type {
  DocSeedMode,
  LeaseGrant,
  LeaseHandle,
  LeasePolicy,
  MonotonicSequence,
  RuntimeEnvironment,
  RuntimeTimer,
  SendOutcome,
} from "@traycer-clients/shared/replica-runtime";
import type { HotDocBudgetSink } from "@/stores/replica-memory/hot-doc-budget";
import { HOT_DOCS_MAX_MATERIALIZED } from "@/stores/replica-memory/budget-limits";
import { createMonotonicSequence } from "@traycer-clients/shared/replica-runtime";
import type { EpicOutboundRequest } from "./epic-runtime-events";
import type { EpicSessionFacts } from "./session-facts";
import { isWritablePermissionRole } from "./session-facts";
import {
  decodeBase64,
  encodeDocStateVectorBase64,
  isNonTrivialYUpdate,
  latestHostCoversDirtyWatermark,
} from "./dirty-watermark";
import type { HotDocEvictionOutcome } from "./epic-runtime-accounting-port";
import { canApplyCompleteBodyUpdate } from "./body-update-preflight";

interface BodyCarryAdmission {
  readonly attemptId: CompletionId;
  readonly binding: WriteBinding;
  readonly target: BodyTarget;
  readonly generation: number;
  readonly frozenSeed?: Y.Snapshot;
}

/**
 * Per-artifact-room Y.Doc replicas mirroring the host-side artifact-rooms. The
 * runtime treats these as the GUI-side authority for artifact body fragments;
 * editors bind to `artifactRoom.doc.getXmlFragment(artifact-body:{id})` rather
 * than to anything inside the root Epic doc.
 * Kept outside any projection because `Y.Doc` mutates in place and cannot
 * cross a structured clone - the rooms plane publishes its own
 * availability slice and binding epoch for reactivity instead, and callers reach
 * the live fragment through the runtime's escape hatches.
 */
export interface ArtifactBodyReplicaEntry {
  doc: Y.Doc;
  awareness: Awareness;
  /**
   * The `clientID` of the main-thread `Awareness` whose presence is RELAYED
   * into this room, or `null` before any local presence has been relayed.
   *
   * After the worker relocation the editor binds to a main-thread `Awareness`
   * with its own `clientID`, and its frames reach this room through
   * {@link ArtifactBodyTier.relayLocalAwareness}. That makes this room's local
   * presence arrive under an id that is NOT `awareness.clientID` - so every
   * predicate that means "someone other than us" has to know it, or it reads
   * this client as a stranger.
   *
   * Two of them do, and both cost correctness rather than tidiness:
   * {@link hasRemoteEditor}, which is a materialisation PIN and would hold the
   * room hot forever; and {@link encodePeerAwareness}, which would replay the
   * editor its own cursor as a peer.
   *
   * Recorded rather than inferred from the frame, because the frame is opaque
   * bytes here and the caller already knows the id it is relaying for.
   */
  relayedLocalClientId: number | null;
  beforeDocTransaction: (transaction: Y.Transaction) => void;
  docUpdateHandler: (
    update: Uint8Array,
    origin: unknown,
    doc: Y.Doc,
    transaction: Y.Transaction,
  ) => void;
  awarenessUpdateHandler: (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => void;
  /**
   * Local artifact-room-body updates produced while the stream is not ready to
   * send are queued here and replayed once the fresh root snapshot confirms
   * write permission. This mirrors the root-doc unsynced queue so reconnect
   * windows do not silently discard user edits: artifact-room-doc awareness
   * and reconnect-safe body edits.
   *
   * On access loss the queue is cleared (fail-closed). When a
   * `artifactRoomSnapshot` arrives, the queue is collapsed into a single
   * merged-replica reconcile - sent immediately only after the current open
   * cycle has received a fresh root snapshot/permission role, or stashed in
   * `pendingReconcileUpdate` until that root snapshot confirms owner/editor
   * permission.
   */
  pendingUpdates: Uint8Array[];
  /** Byte size of `pendingUpdates`, so the queue can be collapsed with
   * `Y.mergeUpdates` before a long offline stretch turns it into O(edits)
   * of retained buffers. Kept alongside rather than recomputed because the
   * push path runs on every keystroke-level edit. */
  pendingBytes: number;
  /** Bytes appended since the last collapse - the collapse trigger. Using
   * `pendingBytes` instead would never latch: a merged buffer routinely
   * exceeds the threshold on its own, so every later keystroke would see an
   * over-threshold two-element queue and re-merge everything. */
  pendingBytesSinceCollapse: number;
  /**
   * Reconcile bytes computed at `artifactRoomSnapshot` time when the stream was
   * not ready to send (the stream is not `open`, or the current open cycle has
   * not received a fresh root snapshot/permission role). The next owner/editor
   * root snapshot flushes this single update before draining `pendingUpdates`.
   * The reconcile is derived from the merged local replica's state-as-update
   * against the host's state vector at snapshot time, so it subsumes every local
   * artifact-room-body edit produced during the reconnect window.
   *
   * Cleared on access loss (fail-closed), on a successful send, and on
   * artifactRoom destruction.
   */
  pendingReconcileUpdate: Uint8Array | null;
  /** The one named-lane batch waiting for its own docAck. */
  inFlightUpdate: SentBodyBatch | null;
  /** Placed here and not yet sent. The next batch holds it. */
  placing: BodyPlacing | null;
  /** Offered before attachment loss and still awaiting authority proof. */
  offeredUpdate: Uint8Array | null;
  /** Covered content at the same document lineage as outstanding local work. */
  coveredDoc: Y.Doc | null;
  lastLocalSequence: number;
  localWriteRevision: number;
  /** Authority observed by the most recent outstanding edit. Materialize the
   * snapshot only when that authority is about to advance. */
  outgoingBasis: Y.Doc | Y.Snapshot | null;
  readonly lineageId: string;
  sourceAttachment: AttachmentId | null;
  /** A refused ordinary update still belongs to this offered attachment. */
  needsReadOnlyEditBasis: boolean;
  readonly rendererCutCoverage: Map<number, RendererCutCoverage>;
  readonly carryWaiters: Map<(covered: boolean) => void, Uint8Array>;
  pendingCarrySeed: PendingCarrySeed | null;
  carryAdmission: BodyCarryAdmission | null;
  /** Covered authority content plus replays whose original source still owns them. */
  carryBaseline: Y.Doc | null;
  /**
   * Local dirty watermark for the artifactRoom replica (base64 state vector at
   * the time of the most recent local edit). `null` when there is no
   * outstanding local divergence.
   */
  dirtyWatermarkStateVectorBase64: string | null;
  /**
   * Latest host-side artifactRoom state vector observed via `artifactRoomSnapshot`
   * or `artifactRoomUpdate` - base64. Compared against the watermark to clear
   * dirty state once the host catches up.
   */
  latestHostStateVectorBase64: string | null;
  /**
   * Inbound/local update bytes since the last `notifyHot` encode. The
   * collapse-latching pattern: a total-size trigger would re-encode on every
   * keystroke once the body itself exceeded the threshold.
   */
  hotBytesSinceSettle: number;
}

type AcceptCarryRequest = RuntimeWorkerCallRequest<"body/accept-carry">;

interface PendingCarrySeed {
  readonly request: AcceptCarryRequest;
  readonly frozenSeed: Y.Snapshot;
  batch: Uint8Array;
  readonly isCurrent: () => boolean;
  readonly resolve: (covered: boolean) => void;
}

type BodyOwnership = Admission["kind"];

type ReplayCoverage =
  | { readonly kind: "update"; readonly update: Uint8Array }
  | { readonly kind: "snapshot"; readonly snapshot: Y.Snapshot };

type RendererCutProof =
  | { readonly kind: "ordinary"; readonly offered: BodyBatchProof }
  | { readonly kind: "replay"; readonly coverage: ReplayCoverage };

/**
 * The edits of `pending` from `from` on that go out as one write: as many as
 * join under the limit, and always the first. Joining can add a few bytes, so
 * the joined bytes are measured, not summed.
 */
export function joinedWrite(
  pending: readonly Uint8Array[],
  from: number,
): { readonly count: number; readonly bytes: Uint8Array } {
  let count = 1;
  let sum = pending[from].byteLength;
  while (
    from + count < pending.length &&
    sum + pending[from + count].byteLength <= ROOM_JOINED_WRITE_LIMIT_BYTES
  ) {
    sum += pending[from + count].byteLength;
    count += 1;
  }
  while (count > 1) {
    const bytes = Y.mergeUpdates(pending.slice(from, from + count));
    if (bytes.byteLength <= ROOM_JOINED_WRITE_LIMIT_BYTES)
      return { count, bytes };
    count -= 1;
  }
  return { count: 1, bytes: pending[from] };
}

/** `update` as the edits it was joined from when `parts` are those, else itself. */
function carriedEdits(
  update: Uint8Array,
  parts: readonly Uint8Array[] | undefined,
): readonly Uint8Array[] {
  if (parts === undefined || parts.length < 2) return [update];
  const joined = Y.mergeUpdates([...parts]);
  return joined.byteLength === update.byteLength &&
    joined.every((byte, index) => byte === update[index])
    ? parts
    : [update];
}

/** Whether any of `edits` is one of those the placed `update` is made of. */
function holdPartOf(edits: readonly Uint8Array[], update: Uint8Array): boolean {
  if (edits.length === 0) return false;
  const placed = readBodyBatchProof(update);
  return edits.some((edit) =>
    bodyProofsOverlap(readBodyBatchProof(edit), placed),
  );
}

/** Edits placed again, and what is stated of them with the batch they go in. */
interface BodyPlacing {
  readonly placed: CheckedPlacing;
  readonly update: Uint8Array;
  /**
   * What is stated while part of `update` still waits: each `placed` once
   * its `update`, the leading edits of the carry, has all gone.
   */
  readonly steps?: readonly PlacingStep[];
}

interface PlacingStep {
  readonly placed: ArtifactPlacing;
  readonly update: Uint8Array;
}

/** The statements for the leading edits of a carry, with the edits each is for. */
function placingSteps(
  edits: readonly Uint8Array[],
  stated: AcceptCarryRequest["placedThrough"],
): readonly PlacingStep[] {
  return (stated ?? [])
    .filter(({ part }) => part >= 0 && part < edits.length - 1)
    .map(({ part, placed }) => ({
      placed,
      update: Y.mergeUpdates(edits.slice(0, part + 1)),
    }));
}

/** The last step of `stated` whose edits have all gone when `rest` still waits. */
function stepGoneBefore(
  stated: BodyPlacing,
  rest: readonly Uint8Array[],
): PlacingStep | null {
  return (
    stated.steps?.findLast(({ update }) => !holdPartOf(rest, update)) ?? null
  );
}

/**
 * What is still to state after a write that went with `step` in place of
 * `stated`: `stated`, joined with what the send noted beside it.
 */
function placingAfterStep(
  stated: BodyPlacing,
  step: PlacingStep | null,
  left: BodyPlacing | null,
): BodyPlacing | null {
  return left === null || left === step ? stated : joinPlacings(stated, left);
}

/**
 * Two placings that go out in one batch. The later statement of a document
 * replaces the earlier one and counts as the newer of the two, so the limit
 * drops the oldest. The position is that of the older copy.
 */
function joinPlacings(
  earlier: BodyPlacing | null,
  later: BodyPlacing | null,
): BodyPlacing | null {
  if (earlier === null || later === null) return later ?? earlier;
  const required = joinedRequirements(earlier.placed, later.placed);
  const restated = new Set(later.placed.sessions.map(({ docGuid }) => docGuid));
  const sessions = [
    ...earlier.placed.sessions.filter(({ docGuid }) => !restated.has(docGuid)),
    ...later.placed.sessions,
  ];
  // The later one's steps still hold where it restates all of the earlier.
  const steps =
    sessions.length === later.placed.sessions.length ? later.steps : undefined;
  return {
    ...(steps === undefined ? {} : { steps }),
    placed: {
      ...(required ? { required } : {}),
      placedId: later.placed.placedId,
      onPublishedSeq: Math.min(
        earlier.placed.onPublishedSeq,
        later.placed.onPublishedSeq,
      ),
      sessions: sessions.slice(-MAX_ARTIFACT_SESSION_RECORDS),
    },
    update: Y.mergeUpdates([earlier.update, later.update]),
  };
}

interface SentBodyBatch {
  readonly bytes: Uint8Array;
  readonly placing: BodyPlacing | null;
  readonly cuts: Map<number, RendererCutCoverage>;
}

interface WorkerBodyEdit {
  readonly cutId: CutId;
  readonly docGuid: string;
  readonly attachment: AttachmentId | null;
  readonly sequence: number;
  readonly before: RendererBodyBasis;
  readonly after: RendererBodyBasis;
  readonly snapshot: Y.Snapshot | null;
}

function workerEditSource(edit: WorkerBodyEdit): OwedSource {
  const { rawUpdate: workerUpdate, ...source } = captureRendererBodyCut(
    edit.docGuid,
    edit.sequence,
    edit.before,
    edit.after.update,
  );
  return {
    ...source,
    workerUpdate,
    cutId: edit.cutId,
    ...(edit.attachment === null ? {} : { sourceAttachment: edit.attachment }),
  };
}

interface RendererCutCoverage {
  readonly binding: WriteBinding | undefined;
  /** A worker-only operation keeps its own displayed basis until coverage. */
  readonly workerSource?: WorkerBodyEdit;
  readonly proof: RendererCutProof;
}

/** An edit the server acknowledged without naming a version that holds it. */
interface UnsavedCut {
  readonly docGuid: string;
  readonly binding: WriteBinding;
  readonly offered: BodyBatchProof;
}

interface PendingBodyReplay {
  readonly binding?: WriteBinding | undefined;
  readonly docGuid: string;
  readonly lineage: string;
  readonly uses: readonly CutUse[];
  readonly coverage: ReplayCoverage;
}

interface ArchivedBody {
  readonly cutId: CutId;
  readonly docGuid: string;
  readonly entry: ArtifactBodyReplicaEntry;
  readonly throughLocalSequence: number;
}

function hasReplayCoverage(
  snapshot: Y.Snapshot,
  coverage: ReplayCoverage,
): boolean {
  return coverage.kind === "update"
    ? snapshotContainsBodyUpdate(snapshot, coverage.update)
    : snapshotContainsSnapshot(snapshot, coverage.snapshot);
}

/** The edit's own bytes, or null when only the document they made is known. */
function offeredBytes(proof: RendererCutProof): BodyBatchProof | null {
  if (proof.kind === "ordinary") return proof.offered;
  return proof.coverage.kind === "update"
    ? readBodyBatchProof(proof.coverage.update)
    : null;
}

export interface ArtifactBodyReplaySettlement {
  readonly sourceDocGuid: string;
  readonly targetDocGuid: string;
  readonly throughLocalSequence: number;
  readonly update: Uint8Array | null;
}

/**
 * A room the host has sent us, held as encoded update bytes with no live
 * `Y.Doc` behind it.
 *
 * This is the memory-shaped half of the artifact-room cache. Yjs retains one
 * `Item` struct per edit for the lifetime of a doc - garbage collection only
 * collapses deleted *content*, never the structs - so a room an agent has
 * rewritten a few hundred times costs O(edits) live objects while it is
 * materialized, but only O(body) bytes once it is encoded back down. A renderer
 * that materialized every room the host opened was paying the former for rooms
 * nothing was looking at.
 *
 * Cold rooms are read-only by construction: the only writer of a room doc is a
 * bound editor, and a bound editor holds a lease that keeps its room hot.
 */
interface ColdArtifactRoomEntry {
  /** Host update bytes, collapsed with `Y.mergeUpdates` past the thresholds
   * below so a chatty room does not accumulate one buffer per frame. */
  updates: Uint8Array[];
  bytes: number;
  /** Bytes appended since the last compaction - the compaction trigger.
   * See `pushColdArtifactRoomUpdate` for why the total must not be used. */
  bytesSinceCollapse: number;
  latestHostStateVectorBase64: string | null;
  /**
   * Recent remote awareness frames, replayed when the room materializes.
   *
   * A cold room has no `Awareness` instance, so inbound presence frames would
   * otherwise be dropped and a collaborator already sitting in the body would
   * be invisible when the local user finally opens it. Bounded because these
   * arrive continuously: y-protocols renews each client's state every
   * `outdatedTimeout / 2` (15s), so the newest few frames always cover every
   * currently-present peer, and anything staler than `outdatedTimeout` is culled
   * by Awareness itself after replay.
   */
  awarenessFrames: Uint8Array[];
}

const BIN_STREAM_ORIGIN = Symbol("open-epic/artifact-room-stream");
const BIN_AWARENESS_REMOTE_ORIGIN = "artifact-room-stream-remote";
/**
 * Origin for presence relayed IN from the main-thread editor.
 *
 * Its whole job is to be distinguishable from
 * {@link BIN_AWARENESS_REMOTE_ORIGIN}: the room's update handler forwards
 * anything that is not that one, so a local frame stamped with this reaches
 * the wire and a remote frame does not bounce back out. Named rather than
 * left as an undefined origin so the emitted-vs-skipped decision is readable
 * at both ends.
 */
const BIN_AWARENESS_RELAYED_LOCAL_ORIGIN = "artifact-room-relayed-local";
const ROOM_PENDING_COLLAPSE_BYTES = 2 * 1024 * 1024;
/** Re-encode a hot room for the byte budget after this much unmeasured growth. */
const HOT_DOC_RESETTLE_BYTES = 256 * 1024;
const ROOM_PENDING_COLLAPSE_ENTRIES = 32;
/**
 * The most bytes a write made by joining waiting edits may have as it is
 * sent. The server takes a write of this size into a document of any size it
 * serves for editing. An edit that is larger by itself goes alone.
 */
export const ROOM_JOINED_WRITE_LIMIT_BYTES = 1024 * 1024;
/** Frames retained per cold room; see `ColdArtifactRoomEntry.awarenessFrames`.
 * One renewal cycle across a realistic number of collaborators. */
const COLD_ROOM_AWARENESS_FRAMES = 32;
const COLD_ROOM_COLLAPSE_BYTES = 1024 * 1024;
const COLD_ROOM_COLLAPSE_ENTRIES = 32;

/**
 * The tier's lease policy, in the shared vocabulary.
 *
 * `cooldownMs` - how long a room stays materialized after its last editor
 * unmounts. Tile remounts (tab switches, canvas virtualization, a re-render that
 * swaps the editor) are common and re-materializing costs a full
 * `Y.applyUpdate` of the body, so an immediate demote would trade memory for
 * visible latency.
 *
 * `maxMaterialized` - a backstop ceiling, NOT the reclaim mechanism; the linger
 * timer is. The cap only exists so a pathological epic cannot hold an unbounded
 * number of rooms hot inside the linger window. It is set well above a realistic
 * canvas viewport on purpose: at 8 it evicted on ordinary scrolling of a large
 * epic, so every scroll-in paid a full `Y.encodeStateAsUpdate` of the evicted
 * body and every scroll-back paid a compaction plus `Y.applyUpdate` of its own -
 * churn that cost more than the memory it reclaimed. A pinned room is never
 * evicted, so the cap can still be exceeded by editors genuinely in use. Treat a
 * lower value here as a regression, not a tightening.
 */
export const ARTIFACT_BODY_LEASE_POLICY: LeasePolicy = {
  cooldownMs: 60_000,
  maxMaterialized: HOT_DOCS_MAX_MATERIALIZED,
};

/**
 * What a room snapshot did, and therefore what the plane above owes.
 *
 * Three outcomes rather than a boolean, because the three differ in more than
 * degree and the differences are exactly the ones a boolean loses:
 *
 * - `"filed-cold"` — nothing is watching this room, so the bytes were cached
 *   and no `Y.Doc` was built. Availability still flips to `ready` so the tile
 *   can render, but there is no binding to invalidate, no divergence to
 *   recompute (a cold room has no local edits by construction) and no linger to
 *   re-arm.
 * - `"merged"` — a live replica already existed and the host's bytes were
 *   merged onto it. Bindings are UNCHANGED and must stay so: the editor stays
 *   mounted and the user's typing is uninterrupted.
 * - `"seeded"` — a lease was waiting and this snapshot built the room. A newly
 *   materialised doc is a new fragment identity, so anything bound by reference
 *   has to rebind even though availability did not move.
 */
export type BodySnapshotOutcome = "filed-cold" | "merged" | "seeded";

/**
 * This client's position on one body, in the shape `artifact.subscribe`'s open
 * request takes.
 *
 * Both fields are non-empty by the wire's schema, which is why this is `null`
 * rather than a record with empty strings when there is nothing to offer.
 */
interface ArtifactBodyDocSeed {
  /**
   * Taken off the snapshot that seeded the replica, never derived from the
   * artifact id - an id cannot answer "is my replica the same document as
   * yours" once a body has been deleted and recreated under it.
   */
  readonly knownDocGuid: string;
  /** Base64 `Y.encodeStateVector` of the replica this client still holds. */
  readonly stateVectorBase64: string;
}

/**
 * A body's cold state, encoded for transfer.
 *
 * NOT `ArtifactBodyDocSeed`. A seed offer is a state VECTOR - what this client
 * already has, offered so the host can answer with a delta. This is the
 * encoded DOCUMENT. Reusing the seed here would hand a negotiation artefact to
 * a consumer that needs bytes it can rebuild a doc from.
 *
 * `docGuid` rides along so a later settle can tell it is talking about the
 * same document: a body deleted and recreated under one artifact id arrives
 * with a new guid and a history sharing no ancestor, and merging the two is
 * unrecoverable rather than lossy.
 */
export interface ArtifactBodyColdState {
  readonly update: Uint8Array;
  readonly seedMode: ArtifactBodySeedMode;
  readonly hostStateVector: string | null;
  readonly docGuid: string;
  readonly workerOwesBodyWork?: true;
  readonly authoritySnapshot?: Uint8Array;
}

/**
 * What a settle answers. A typed ARM, never a throw: the caller is a demote
 * whose whole purpose is to decide whether the main thread may drop a live
 * document, and a throw at that seam either drops bytes nothing stored or
 * strands a doc forever.
 */
export type ArtifactBodyColdSettlement =
  | { readonly accepted: true; readonly settledBytes: number }
  | {
      readonly accepted: false;
      readonly reason: "not-held" | "newer-generation" | "pinned";
    };

/**
 * One inbound body snapshot, with the authority's own account of what it is.
 *
 * The tier used to decide merge-vs-seed by itself - "is there already a replica
 * for this room" - which is the only thing it COULD do on a wire that states
 * nothing. `artifact.subscribe` states both halves, and this is the shape that
 * carries them, so the decision moves to the authority that owns it.
 */
interface ArtifactBodySnapshotInput {
  readonly artifactRoomId: string;
  readonly snapshotBytes: Uint8Array;
  /**
   * The authority's state vector at snapshot time, driving the reconcile diff.
   *
   * `null` is a REPRESENTED state, not a missing field: the lane may deliver a
   * body without a watermark, and the honest reading is "this snapshot proves
   * nothing about what the host has seen". Two things follow, both fail-closed
   * (see `applySnapshot`): the reconcile is computed against the whole doc
   * rather than a diff, and the dirty watermark is NOT cleared.
   */
  readonly hostStateVectorBase64: string | null;
  /**
   * Whether these bytes stand alone or complete an offer this replica made.
   * `"delta-against-offer"` must be merged onto the replica that made the
   * offer and can never install a room from cold.
   */
  readonly seed: DocSeedMode;
  /**
   * The authority's identity for this doc instance, or `null` when no identity
   * was stated.
   *
   * `null` rather than a synthesized id: a fabricated guid would be
   * indistinguishable from a stated one, and the replace rule below would then
   * decide on a value this client invented. `null` says "no identity was
   * stated" and reduces the rule to "never replace" by construction.
   */
  readonly docGuid: string | null;
  /** The chain position these bytes state, if any. */
  readonly publishedSeq?: number;
}

export interface ArtifactBodyTierSources {
  readonly environment: RuntimeEnvironment;
  readonly session: EpicSessionFacts;
  /**
   * The outbound half. Returns what the transport did with the frame.
   *
   * The outcome is READ, not diagnostic: a body lane can refuse independently
   * of epic-level `canSendBodyWrites()` (no adapter yet, or no `docGuid`
   * because no snapshot has seeded it yet), and treating a refused send as
   * `sent` would silently discard user edits during reconnect.
   */
  readonly send: (request: EpicOutboundRequest) => SendOutcome;
  /**
   * A room's local divergence moved. The records plane folds room dirtiness
   * into the renderer-local `isDirty` it publishes, so it has to be told.
   */
  readonly onDivergenceChanged: () => void;
  readonly onBodyCutCoverage?: (coverage: BodyCutCoverage) => void;
  readonly onBodyOffered?: (offered: BodyOffered) => void;
  readonly onPlacedRefused?: (refused: BodyPlacedRefused) => void;
  readonly onSentBatchRevoked?: (artifactRoomId: string) => void;
  readonly isDisposed: () => boolean;
  /**
   * Process-wide budget sink, or `null` in tests that do not exercise it.
   * Never optional: a missing field and "no accountant" must stay distinct.
   */
  readonly budget: HotDocBudgetSink | null;
}

export interface ArtifactBodyTier {
  /**
   * Take demand on a room, materialising it if there is anything to
   * materialise. The contract's shape; awaits nothing today.
   */
  acquire(
    artifactRoomId: string,
  ): Promise<LeaseGrant<ArtifactBodyReplicaEntry>>;
  /**
   * {@link acquire}, synchronously. The only caller is the store action that
   * has not been made async yet; see the module doc.
   */
  acquireSync(artifactRoomId: string): LeaseGrant<ArtifactBodyReplicaEntry>;
  /**
   * Read an ALREADY materialised room without taking a lease or affecting
   * recency. `null` covers both "cold" and "unknown" and callers must not
   * distinguish them - a reader that materialised on peek is how a passive
   * projection ends up pinning the whole working set.
   */
  peek(artifactRoomId: string): ArtifactBodyReplicaEntry | null;
  /**
   * The identity this room's snapshots STATED, or `null` when none did.
   *
   * A read of the same map `encodeColdState` decides on, exposed so a caller
   * can tell that refusal's two reasons apart: no replica entry, versus a
   * replica with no stated identity. Those are different situations - the
   * first is "nothing here", the second is the `@1` arm working as designed -
   * and a caller that conflated them would give an identity-stated room the
   * forward-only treatment, quietly retiring its settle path.
   */
  statedDocGuid(artifactRoomId: string): string | null;
  encodeCoveredBody(artifactRoomId: string): Uint8Array | null;
  readReplaySource(
    artifactRoomId: string,
    sourceDocGuid: string | null,
  ): ArtifactBodyReplaySource | null;
  cancelCarryWaiters(artifactRoomId: string | undefined): void;
  cancelCarryAvailability(artifactRoomId: string): void;
  revokeCarryAdmissions(artifactRoomId: string): void;
  readCarryManifest(
    input: RuntimeWorkerCallRequest<"body/read-carry">,
  ): ArtifactBodyCarryManifest;
  acceptExternalCarry(
    input: RuntimeWorkerCallRequest<"body/accept-carry">,
    isCurrentAttachment: () => boolean,
  ): Promise<boolean>;
  settleReplay(
    artifactRoomId: string,
    settlement: ArtifactBodyReplaySettlement,
  ): boolean;
  leaseCount(artifactRoomId: string): number;
  /** Ids currently materialised as live `Y.Doc`s. */
  materializedIds(): readonly string[];
  /** Demote everything demotable right now, ignoring cooldowns. */
  demoteIdle(): void;
  /**
   * The existing LRU walk, parameterized by bytes rather than count. Pinned
   * rooms are never victims and are reported as protected `"leased"`.
   */
  demoteColdestUnpinned(overBytes: number): HotDocEvictionOutcome;

  /** Whether the tier holds any unsent or unacknowledged local body state. */
  divergentRoomIds(): readonly string[] | null;
  hasDivergence(): boolean;
  holdsBody(artifactRoomId: string): boolean;
  holdsBodyWork(artifactRoomId: string): boolean;
  holdsNamedBody(): boolean;
  replacesHeldBody(
    artifactRoomId: string,
    incomingGuid: string | null,
  ): boolean;

  // ── Inbound frames ──────────────────────────────────────────────────────
  /**
   * What this client can offer the authority for one body, or `null` when it
   * can offer nothing.
   *
   * This is the other half of {@link ArtifactBodySnapshotInput.seed}: the body
   * lane's `readDocSeed` is wired here, so "the tier holds a replica" and "the
   * host may answer with a delta" are the SAME fact rather than two that have
   * to be kept in step. A room that has cooled answers `null` - its update
   * buffers are not a document and cannot produce a state vector - so the host
   * sends a full body and the tier files it cold again. That costs bandwidth
   * and cannot corrupt anything, which is the right side to err on.
   */
  statedAttachment(artifactRoomId: string): AttachmentId | null;
  noteOfferedAttachment(artifactRoomId: string, attachment: AttachmentId): void;
  noteRefusedReadOnlyEdit(
    artifactRoomId: string,
    attachment: AttachmentId,
  ): void;
  settleCarryOwners(input: BodyOwnerCoverage): void;
  writeEpoch(): number;
  readOwedSources(artifactRoomId: string): readonly OwedSource[];
  admitLocalEdit(
    artifactRoomId: string,
    input: {
      readonly docGuid: string;
      readonly attachment: AttachmentId;
      readonly update: Uint8Array;
      readonly localSequence: number;
      readonly binding?: WriteBinding | undefined;
      readonly rendererOwned?: true | undefined;
    },
  ): BodyOwnership;
  admitReplay(
    artifactRoomId: string,
    completion: ReplayCompletion,
    update: Uint8Array,
    binding: WriteBinding | undefined,
  ): BodyOwnership;
  readDocSeedOffer(artifactRoomId: string): ArtifactBodyDocSeed | null;
  /**
   * The whole encoded document for a held body, or `null` when the tier does
   * not hold it.
   *
   * `null` is NOT "empty bytes" and a consumer that conflates them is the
   * defect: a zero-length update applies cleanly and produces an empty
   * document, so a caller that treated not-held as empty would silently
   * replace a body with nothing.
   */
  encodeColdState(artifactRoomId: string): ArtifactBodyColdState | null;
  /**
   * Take an encoded document back and store it.
   *
   * `expectedDocGuid` is what the caller encoded against. A tier whose guid has
   * moved refuses with `newer-generation` rather than merging two histories.
   */
  settleColdState(
    artifactRoomId: string,
    update: Uint8Array,
    expectedDocGuid: string,
  ): ArtifactBodyColdSettlement;
  applySnapshot(input: ArtifactBodySnapshotInput): BodySnapshotOutcome;
  /**
   * Remote bytes for one body.
   *
   * `hostStateVectorBase64` is nullable for the same reason it is on a
   * snapshot, and on the body lane it is always `null`: `doc-update` carries
   * no vector, because it describes what OTHERS wrote. What this client has
   * pushed is answered separately by {@link applyCoverage}.
   */
  applyUpdate(
    artifactRoomId: string,
    updateBytes: Uint8Array,
    hostStateVectorBase64: string | null,
    docGuid: string | null,
  ): void;
  /**
   * The authority's coverage of updates this client pushed - the event that
   * retires local divergence on the body lane.
   *
   * Split from {@link applyUpdate} rather than folded into it because the two
   * answer different questions, and folding them would mean either inventing a
   * coverage claim on every remote update or never retiring divergence at all.
   * A room with no live replica has no watermark to retire, so this is a no-op
   * there rather than something to buffer.
   */
  applyCoverage(
    artifactRoomId: string,
    coverageStateVectorBase64: string,
    docGuid: string | null,
    publishedSeq: number | undefined,
  ): void;
  /**
   * The server stated a chain position for this document. Kept with the
   * document, past the lane that stated it. Told to the window in order with
   * the acknowledgements, and only when one before it named no position: the
   * window decides what the later position proves about it.
   */
  notePublishedPosition(
    artifactRoomId: string,
    docGuid: string,
    publishedSeq: number,
  ): void;
  /**
   * Tells the window which edits acknowledged without a position the version
   * at `publishedSeq` holds. A computer acknowledges an edit once it is on its
   * disk, and names it again when a version holding it is saved: `update` then
   * repeats edits this document has. Call it before {@link applyUpdate}. An
   * update that brings anything new says nothing about earlier edits.
   */
  noteSavedEdits(
    artifactRoomId: string,
    docGuid: string,
    publishedSeq: number,
    update: Uint8Array,
  ): void;
  /**
   * INBOUND presence, from the wire. Stamped `BIN_AWARENESS_REMOTE_ORIGIN`,
   * which is exactly what this room's own update handler skips - so applying a
   * frame here notifies local observers and sends NOTHING back out.
   *
   * That is correct for a remote frame and wrong for a local one. For presence
   * originating on the main thread use {@link relayLocalAwareness}: routing it
   * through here would compile, read correctly, and be dropped silently by the
   * origin guard doing its job.
   */
  applyAwareness(artifactRoomId: string, awarenessBytes: Uint8Array): void;
  /**
   * OUTBOUND presence, from the main-thread editor.
   *
   * The counterpart to {@link applyAwareness}, and deliberately not a flag on
   * it: the two differ in the ORIGIN they stamp, and the origin is what decides
   * whether this room's update handler forwards the frame to the wire. Applied
   * with a local origin, so that handler runs its own four guards (role,
   * transport, non-empty change) and emits - one emitter for local presence,
   * whichever thread the editor lives on.
   *
   * `localClientId` is the main-side `Awareness.clientID` the frame speaks for;
   * see {@link ArtifactBodyReplicaEntry.relayedLocalClientId} for why this room
   * has to know it. A no-op when the room is not materialized - there is no
   * `Awareness` to apply to, and a cold room drops inbound frames for the same
   * reason.
   */
  relayLocalAwareness(
    artifactRoomId: string,
    awarenessBytes: Uint8Array,
    localClientId: number,
  ): void;
  /**
   * A local body EDIT from the main-thread editor, on its way out.
   *
   * The doc twin of {@link relayLocalAwareness}: applying the edit here with a
   * non-stream origin makes the replica's update handler treat it as local and
   * emit the outbound body update.
   *
   * Not {@link applyUpdate}: that is the INBOUND path and stamps
   * `BIN_STREAM_ORIGIN`, which the outbound handler skips.
   *
   * `false` when the body is not materialized.
   */
  relayLocalUpdate(
    artifactRoomId: string,
    update: Uint8Array,
    expectedDocGuid: string | null | undefined,
    localSequence: number | undefined,
  ): boolean;
  /**
   * Is this room pinned by TIER state - local divergence or remote presence?
   *
   * The lease arm is deliberately excluded, for the same reason the settle
   * path excludes it: the caller asking is the one giving its lease up, and a
   * predicate that counted the lease still held would answer "pinned" always.
   *
   * Exposed so the release path can consult the same predicate the demote path
   * reaches through its refusal.
   */
  isRoomPinnedByTierState(artifactRoomId: string): boolean;
  /**
   * This room's currently-known REMOTE peers, encoded for a fresh observer.
   *
   * Handed to main WITH the materialize rather than pushed on observer attach,
   * and that is an ordering fact rather than a preference: the observer
   * attaches inside the materialize handler, so a push from there reaches main
   * before `install` has created the `Awareness` to apply it to, and is
   * dropped. Carried in the response, main installs the doc and applies
   * presence in the same step.
   */
  encodeRoomPeerAwareness(artifactRoomId: string): readonly Uint8Array[];
  /**
   * Observe this room's presence; returns the detach.
   *
   * The return leg of the relocation: remote peers land in this room's
   * `Awareness`, and the editor that has to render them is on the main thread.
   * A no-op detach when the room is not materialized, matching
   * `observeArtifactBodyDoc` - answering with a detach anyway keeps the
   * caller's lifetime bookkeeping total.
   */
  observeAwareness(
    artifactRoomId: string,
    onFrame: (frame: Uint8Array) => void,
  ): () => void;
  /** A room leaving `ready` invalidates both its hot and cold copies. */
  invalidate(artifactRoomId: string, keepLocalCut: boolean): void;
  /**
   * Re-test the linger arm for one room.
   *
   * The pin predicate is re-evaluated on every inbound frame, so a room that
   * finishes syncing after its editor closed still cools rather than staying
   * hot forever. Exposed because the snapshot path's last pin can be cleared by
   * the plane above (the reconcile it just shipped), and nothing else would
   * re-arm the timer for that room.
   */
  scheduleCooldownCheck(artifactRoomId: string): void;

  // ── Outbound drains ─────────────────────────────────────────────────────
  flushPending(artifactRoomId: string): void;
  abandonPendingReceipt(artifactRoomId: string): void;
  /**
   * The host refused the placing `placedId`: drops this copy, which holds the
   * refused edits, and keeps what was typed on it to be placed again. A refusal
   * of anything but the batch in flight is ignored.
   */
  startOverAfterRefusal(
    artifactRoomId: string,
    docGuid: string,
    placedId: string,
  ): void;
  flushAllPending(): void;
  /**
   * While a room is paused it starts no new batch: local edits queue, as they
   * do while a lane cannot send. Answers and other people's updates still
   * apply. Null ends the pause and sends what is queued.
   */
  pauseSending(isPaused: ((artifactRoomId: string) => boolean) | null): void;
  /**
   * Drop every room's unsent local state (discard-changes, access loss).
   */
  clearAllPending(
    reason: "discard" | "permission-loss" | "reset",
  ): readonly string[];

  /**
   * Tear every live replica down, keeping the LEASES.
   *
   * Leases are owned by mounted editors, which survive a replica swap /
   * resubscribe and will re-materialize their room from the next snapshot.
   * Clearing them here would leave a mounted editor holding a release closure
   * for a lease nobody is counting.
   */
  destroyAll(keepLocalCuts: boolean): void;
  /** Terminal. `destroyAll` plus refusing every later acquisition. */
  dispose(): void;
}

/**
 * Whether `update` holds the same body as `doc`, whatever its history. Read
 * from copies, so the live replica's root keeps its type. A room with any
 * other root answers false.
 */
function readsTheSame(
  artifactRoomId: string,
  doc: Y.Doc,
  update: Uint8Array,
): boolean {
  const body = artifactBodyFragmentName(artifactRoomId);
  if ([...doc.share.keys()].some((name) => name !== body)) return false;
  const held = new Y.Doc();
  const other = new Y.Doc();
  try {
    Y.applyUpdate(held, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(other, update);
    if ([...other.share.keys()].some((name) => name !== body)) return false;
    return (
      held.getXmlFragment(body).toJSON() === other.getXmlFragment(body).toJSON()
    );
  } finally {
    held.destroy();
    other.destroy();
  }
}

export function createArtifactBodyTier(
  sources: ArtifactBodyTierSources,
): ArtifactBodyTier {
  const {
    environment,
    session,
    send,
    onDivergenceChanged,
    isDisposed,
    budget,
  } = sources;

  const replicas = new Map<string, ArtifactBodyReplicaEntry>();
  const directEditBasis = new WeakMap<Y.Transaction, RendererBodyBasis>();
  const cold = new Map<string, ColdArtifactRoomEntry>();
  /** Outstanding materialization leases per room id. A room with a live lease
   * is never cooled - see `isPinned`. */
  const leases = new Map<string, number>();
  const cooldownTimers = new Map<string, RuntimeTimer>();
  /** Monotonic touch stamps driving the hot-room LRU. A counter rather than a
   * clock so eviction order is deterministic under fake timers. */
  const touchSeq = new Map<string, number>();
  const touchCounter: MonotonicSequence = createMonotonicSequence();
  let tierDisposed = false;
  let isSendingPaused: ((artifactRoomId: string) => boolean) | null = null;
  /** The body a carry is going into edit by edit: they queue, and go out after the last. */
  let carryGoingInto: ArtifactBodyReplicaEntry | null = null;
  /** Last encoded size settled as hot, for `"leased"` protection reporting. */
  const lastHotBytes = new Map<string, number>();

  function notifyHot(artifactRoomId: string, bytes: number): void {
    lastHotBytes.set(artifactRoomId, bytes);
    const entry = replicas.get(artifactRoomId);
    if (entry !== undefined) entry.hotBytesSinceSettle = 0;
    if (budget === null) return;
    budget.settle(artifactRoomId, bytes);
  }

  function noteHotGrowth(artifactRoomId: string, deltaBytes: number): void {
    const entry = replicas.get(artifactRoomId);
    if (entry === undefined) return;
    entry.hotBytesSinceSettle += deltaBytes;
    if (entry.hotBytesSinceSettle > HOT_DOC_RESETTLE_BYTES) {
      notifyHot(artifactRoomId, measureReplicaBytes(entry));
      return;
    }
    if (budget === null) return;
    budget.chargeProvisional(artifactRoomId, deltaBytes);
  }

  function notifyCold(artifactRoomId: string, bytes: number): void {
    if (budget === null) return;
    budget.settleCold(artifactRoomId, bytes);
  }

  function hotHolderBytes(artifactRoomId: string): number {
    const settled = lastHotBytes.get(artifactRoomId) ?? 0;
    const entry = replicas.get(artifactRoomId);
    const provisional = entry === undefined ? 0 : entry.hotBytesSinceSettle;
    return settled + provisional;
  }

  function unchargeHot(artifactRoomId: string): void {
    lastHotBytes.delete(artifactRoomId);
    if (budget !== null) budget.release(artifactRoomId);
  }

  function measureReplicaBytes(entry: ArtifactBodyReplicaEntry): number {
    const bodyBytes = Y.encodeStateAsUpdate(entry.doc).byteLength;
    const coveredBytes =
      entry.coveredDoc === null
        ? 0
        : Y.encodeStateAsUpdate(entry.coveredDoc).byteLength;
    const carryBytes =
      entry.carryBaseline === null
        ? 0
        : Y.encodeStateAsUpdate(entry.carryBaseline).byteLength;
    const bases = new Set<RendererBodyBasis>();
    let owedBytes = 0;
    for (const { workerSource } of entry.rendererCutCoverage.values()) {
      let basis = workerSource?.after ?? null;
      while (basis !== null && !bases.has(basis)) {
        bases.add(basis);
        owedBytes += basis.update.byteLength;
        basis = basis.previous;
      }
    }
    return bodyBytes + coveredBytes + carryBytes + owedBytes;
  }

  /**
   * Drop everything held for one room - hot replica, cold bytes, recency and
   * both budget charges - keeping its LEASES.
   *
   * Two callers with the same requirement: a room leaving `ready`, and a
   * snapshot that states a different doc identity. Both mean "what is held is
   * no longer a valid basis for the next frame", and both rely on a mounted
   * editor's lease surviving so the next snapshot re-materialises under it.
   *
   * Release this room's hot and cold charges. A local replay source, if
   * retained, has its own charge until its edits are covered or discarded.
   */
  function discardEverythingFor(
    artifactRoomId: string,
    keepForReplay: boolean,
  ): void {
    cancelCooldown(artifactRoomId);
    attachmentByRoom.delete(artifactRoomId);
    cold.delete(artifactRoomId);
    touchSeq.delete(artifactRoomId);
    destroyReplica(artifactRoomId, keepForReplay);
    if (!keepForReplay) disposeReplaySourcesFor(artifactRoomId);
    unchargeHot(artifactRoomId);
    notifyCold(artifactRoomId, 0);
  }

  /**
   * The authority's doc identity per room, for as long as the room is held.
   *
   * Kept beside the hot/cold maps rather than inside either, because identity
   * spans them: a room that cools and is later re-materialised is the same
   * document, and a guid stored on the entry would be forgotten exactly when
   * the replace rule still has to be able to fire.
   */
  const docGuidByRoom = new Map<string, string>();
  const attachmentByRoom = new Map<string, AttachmentId>();
  /**
   * The last acknowledgement of a room's edits, while it has no position. One
   * entry per room, kept until the tier is disposed: the edits are archived
   * outside it and outlive a discarded or re-seeded room, so a position stated
   * after that still counts for them.
   */
  const unpositionedAcks = new Map<
    string,
    { readonly docGuid: string; readonly binding: WriteBinding }
  >();
  /**
   * The bytes of each edit acknowledged without a position, by its sequence,
   * until a saved version is known to hold it. Kept like
   * {@link unpositionedAcks}, past a discarded or re-seeded room.
   */
  const unsavedCuts = new Map<string, Map<number, UnsavedCut>>();
  const pendingByRoom = new Map<string, Map<string, PendingBodyReplay>>();
  function enqueueReplay(
    room: string,
    id: string,
    replay: PendingBodyReplay,
  ): void {
    const queue =
      pendingByRoom.get(room) ?? new Map<string, PendingBodyReplay>();
    queue.set(id, replay);
    pendingByRoom.set(room, queue);
  }
  const replacedBodies = new Map<string, Map<CutId, ArchivedBody>>();
  /** The rooms {@link publishOffered} last stated as offered. */
  const offeredRooms = new Set<string>();
  let writeEpoch = 0;

  /**
   * Whether an incoming snapshot's identity supersedes what this room holds.
   *
   * Stated-to-stated difference only. A `null` on either side means no
   * identity was claimed - by the incoming frame, or by everything held so far
   * - and an unclaimed identity cannot be observed to change.
   */
  function seedReplacesHeldDoc(
    artifactRoomId: string,
    incomingGuid: string | null,
  ): boolean {
    if (incomingGuid === null) return false;
    const held = docGuidByRoom.get(artifactRoomId);
    if (held === undefined) return false;
    return held !== incomingGuid;
  }

  /** Keep the true source of an offline edit when a full seed independently
   * rebuilds the body under the same GUID. The named grant will place the
   * archived cut on the new replica before sending any bytes.
   *
   * A basis that holds something shows whether the seed kept its history. An
   * empty one (typed on an empty copy) is in every seed, and with no basis
   * nothing is outstanding. Then the replica's own items are the history: a
   * seed that shares none of them rebuilt the body, and merged raw the
   * replica's items would land beside the rebuilt ones. The replica is
   * replaced only when the rebuilt body reads the same, so a rebuild that
   * dropped words still gets them back from the reconcile.
   */
  function fullSeedNeedsPlacement(input: ArtifactBodySnapshotInput): boolean {
    if (input.seed !== "full" || input.docGuid === null) return false;
    const entry = replicas.get(input.artifactRoomId);
    if (entry === undefined) return false;
    const incoming = Y.decodeStateVector(
      Y.encodeStateVectorFromUpdate(input.snapshotBytes),
    );
    const basis = freezeOutgoingBasis(entry);
    if (basis !== null && basis.sv.size > 0)
      return !snapshotContainsSnapshot(
        Y.createSnapshot(Y.decodeUpdate(input.snapshotBytes).ds, incoming),
        basis,
      );
    return (
      !sharesHistory(
        incoming,
        Y.decodeStateVector(Y.encodeStateVector(entry.doc)),
      ) && readsTheSame(input.artifactRoomId, entry.doc, input.snapshotBytes)
    );
  }

  /**
   * Whether an INCREMENTAL frame describes a document this room no longer is.
   *
   * The same comparison {@link seedReplacesHeldDoc} makes, named separately
   * because the consequence is the opposite. A snapshot naming a new identity
   * is the authority telling this client the document was replaced, so it
   * replaces what is held and installs. An update or a coverage ack naming a
   * different identity is a DELAYED frame from the generation that reseed
   * superseded - the authority is not saying anything new, this frame simply
   * outlived its document - so it is dropped.
   *
   * `DocUpdateEvent.docGuid` states whose job this is in its own words: "the
   * replica - not the adapter - owns the drop", because "leaving the guid off
   * the event would push a core replica invariant into every adapter, where it
   * would be enforced three times and eventually only twice". This is that
   * enforcement, once, where the guid is actually held.
   *
   * Applying such an update is not a lossy merge but an unrecoverable one:
   * `Y.applyUpdate` splices two histories that share no ancestor into one
   * document, and no later frame can separate them again.
   */
  function namesASupersededDoc(
    artifactRoomId: string,
    incomingGuid: string | null,
  ): boolean {
    return seedReplacesHeldDoc(artifactRoomId, incomingGuid);
  }

  function clearPendingRoomUpdates(entry: ArtifactBodyReplicaEntry): void {
    entry.pendingUpdates.length = 0;
    entry.pendingBytes = 0;
    entry.pendingBytesSinceCollapse = 0;
  }

  function coverEditsFromSnapshot(
    entry: ArtifactBodyReplicaEntry,
    input: ArtifactBodySnapshotInput,
  ): void {
    const {
      artifactRoomId,
      snapshotBytes,
      hostStateVectorBase64,
      seed,
      docGuid,
      publishedSeq,
    } = input;
    const deltaSeedHostVector =
      seed === "delta-against-offer" ? hostStateVectorBase64 : null;
    coverOfferedBatches(entry, snapshotBytes, deltaSeedHostVector);
    coverAcknowledgedReplays(artifactRoomId, entry);
    coverRendererCuts(artifactRoomId, entry, snapshotBytes, {
      deltaSeedHostVector,
      sentCuts: undefined,
      // One event for the cuts and their position: the window can act on
      // settled cuts before a later event arrives.
      acknowledgement:
        seed === "delta-against-offer"
          ? null
          : docAckOf(artifactRoomId, docGuid, publishedSeq),
    });
  }

  /**
   * Keep the last covered content incrementally. Local edits only touch the
   * live replica. The covered copy receives authority frames and the exact
   * batch an ack covers, including deletes which alone do not move a vector.
   */
  function applyAuthorityUpdate(
    artifactRoomId: string,
    entry: ArtifactBodyReplicaEntry,
    update: Uint8Array,
    mode: "full" | "incremental",
  ): void {
    if (docGuidByRoom.has(artifactRoomId)) {
      // A full seed is the server's current copy even when its GUID survives
      // a rollback. Keep the editable replica alive for reconciliation.
      freezeOutgoingBasis(entry);
      const previous = entry.coveredDoc;
      const covered =
        mode === "incremental" && previous !== null ? previous : new Y.Doc();
      try {
        Y.applyUpdate(covered, update);
      } catch (error: unknown) {
        if (covered !== previous) covered.destroy();
        throw error;
      }
      entry.coveredDoc = covered;
      if (previous !== covered) previous?.destroy();
    }
    if (entry.carryBaseline !== null)
      Y.applyUpdate(entry.carryBaseline, update);
    Y.applyUpdate(entry.doc, update, BIN_STREAM_ORIGIN);
  }

  function cancelCarryWaiters(entry: ArtifactBodyReplicaEntry): void {
    finishPendingCarrySeed(entry, false);
    for (const resolve of entry.carryWaiters.keys()) resolve(false);
    entry.carryWaiters.clear();
  }

  function holdsUnansweredOffer(entry: ArtifactBodyReplicaEntry): boolean {
    return entry.inFlightUpdate !== null || entry.offeredUpdate !== null;
  }

  /**
   * States whether the room's server was given edits it has not answered, when
   * that changed. An archived body counts: its server was given the batch, and
   * a replay of it is not that server's answer.
   */
  function publishOffered(artifactRoomId: string): void {
    const live = replicas.get(artifactRoomId);
    const offered =
      (live !== undefined && holdsUnansweredOffer(live)) ||
      Array.from(replacedBodies.get(artifactRoomId)?.values() ?? []).some(
        ({ entry }) => holdsUnansweredOffer(entry),
      );
    if (offered === offeredRooms.has(artifactRoomId)) return;
    if (offered) offeredRooms.add(artifactRoomId);
    else offeredRooms.delete(artifactRoomId);
    sources.onBodyOffered?.({ docKey: artifactRoomId, offered });
  }

  function retireCoveredOffer(
    entry: ArtifactBodyReplicaEntry,
    coveredDoc: Y.Doc,
  ): void {
    if (
      entry.offeredUpdate !== null &&
      Y.snapshotContainsUpdate(Y.snapshot(coveredDoc), entry.offeredUpdate)
    ) {
      entry.offeredUpdate = null;
    }
  }

  /**
   * A delta seed leaves out what this client already shows, so a batch the host
   * took in without answering reaches the covered copy from the kept batch. The
   * host's own vector and delete set alone decide which of it the host has: a
   * deletion moves no clock. The live replica cannot stand in for the batch, it
   * no longer holds the content of text deleted here since.
   */
  function coverOfferedBatches(
    entry: ArtifactBodyReplicaEntry,
    seedUpdate: Uint8Array,
    deltaSeedHostVector: string | null,
  ): void {
    const { coveredDoc, offeredUpdate, inFlightUpdate } = entry;
    if (
      coveredDoc === null ||
      (offeredUpdate === null && inFlightUpdate === null)
    )
      return;
    if (deltaSeedHostVector !== null) {
      const offered = new Y.Doc({ gc: false });
      const onHost = new Y.Doc();
      try {
        Y.applyUpdate(offered, Y.encodeStateAsUpdate(coveredDoc));
        if (offeredUpdate !== null) Y.applyUpdate(offered, offeredUpdate);
        if (inFlightUpdate !== null)
          Y.applyUpdate(offered, inFlightUpdate.bytes);
        const hostVector = new Map<number, number>();
        for (const [client, clock] of Y.decodeStateVector(
          decodeBase64(deltaSeedHostVector),
        )) {
          const held = Math.min(clock, Y.getState(offered.store, client));
          if (held > 0) hostVector.set(client, held);
        }
        Y.createDocFromSnapshot(
          offered,
          Y.createSnapshot(Y.decodeUpdate(seedUpdate).ds, hostVector),
          onHost,
        );
        const update = Y.encodeStateAsUpdate(onHost);
        Y.applyUpdate(coveredDoc, update);
        if (entry.carryBaseline !== null)
          Y.applyUpdate(entry.carryBaseline, update);
      } finally {
        offered.destroy();
        onHost.destroy();
      }
    }
    retireCoveredOffer(entry, coveredDoc);
  }

  function coverAcknowledgedCarries(entry: ArtifactBodyReplicaEntry): void {
    if (entry.carryWaiters.size === 0 || entry.coveredDoc === null) return;
    const coverage = Y.snapshot(entry.coveredDoc);
    for (const [resolve, update] of entry.carryWaiters) {
      if (!Y.snapshotContainsUpdate(coverage, update)) continue;
      entry.carryWaiters.delete(resolve);
      resolve(true);
    }
  }

  function rememberOutgoingBasis(entry: ArtifactBodyReplicaEntry): void {
    if (entry.coveredDoc !== null) entry.outgoingBasis = entry.coveredDoc;
  }

  function freezeOutgoingBasis(
    entry: ArtifactBodyReplicaEntry,
  ): Y.Snapshot | null {
    if (entry.outgoingBasis instanceof Y.Doc)
      entry.outgoingBasis = Y.snapshot(entry.outgoingBasis);
    return entry.outgoingBasis;
  }

  function forgetSettledOutgoingBasis(entry: ArtifactBodyReplicaEntry): void {
    if (
      !hasLocalWork(entry) &&
      !entry.needsReadOnlyEditBasis &&
      entry.rendererCutCoverage.size === 0
    )
      entry.outgoingBasis = null;
  }

  function recordCarryPlacement(
    entry: ArtifactBodyReplicaEntry,
    update: Uint8Array,
  ): void {
    if (entry.coveredDoc === null) return;
    rememberOutgoingBasis(entry);
    if (entry.carryBaseline === null) {
      entry.carryBaseline = new Y.Doc();
      Y.applyUpdate(
        entry.carryBaseline,
        Y.encodeStateAsUpdate(entry.coveredDoc),
      );
    }
    Y.applyUpdate(entry.carryBaseline, update);
  }

  function writableReplayTarget(
    artifactRoomId: string,
    docGuid: string,
  ): ArtifactBodyReplicaEntry | undefined {
    if (
      docGuidByRoom.get(artifactRoomId) !== docGuid ||
      !isWritablePermissionRole(session.permissionRole())
    ) {
      return undefined;
    }
    return replicas.get(artifactRoomId);
  }

  function consumeCarryAdmission(
    artifactId: string,
    request: AcceptCarryRequest & BodyCarryAdmission,
  ):
    | { entry: ArtifactBodyReplicaEntry; admission: BodyCarryAdmission }
    | undefined {
    function take(
      entry: ArtifactBodyReplicaEntry | undefined,
    ):
      | { entry: ArtifactBodyReplicaEntry; admission: BodyCarryAdmission }
      | undefined {
      const admission = entry?.carryAdmission;
      if (
        entry === undefined ||
        admission === undefined ||
        admission === null ||
        !sameCarryAdmission(admission, request)
      ) {
        return undefined;
      }
      if (
        request.admission === "commit" &&
        admission.frozenSeed !== undefined &&
        !Y.equalSnapshots(
          admission.frozenSeed,
          Y.decodeSnapshot(request.seedSnapshot),
        )
      )
        return undefined;
      entry.carryAdmission = null;
      return { entry, admission };
    }
    const live = take(replicas.get(artifactId));
    if (live !== undefined) return live;
    for (const archive of replacedBodies.get(artifactId)?.values() ?? []) {
      const entry = take(archive.entry);
      if (entry !== undefined) return entry;
    }
    return undefined;
  }

  function sameCarryAdmission(
    admission: BodyCarryAdmission | null | undefined,
    input: BodyCarryAdmission,
  ): boolean {
    return (
      admission?.attemptId === input.attemptId &&
      admission.binding === input.binding &&
      admission.generation === input.generation &&
      admission.target.docGuid === input.target.docGuid &&
      admission.target.attachment === input.target.attachment &&
      admission.target.hold === input.target.hold
    );
  }

  function coveredSeedMatches(
    entry: ArtifactBodyReplicaEntry,
    seedSnapshot: Uint8Array,
  ): boolean {
    const covered = entry.coveredDoc ?? entry.doc;
    return (
      (entry.coveredDoc !== null || !hasLocalWork(entry)) &&
      Y.equalSnapshots(Y.snapshot(covered), Y.decodeSnapshot(seedSnapshot))
    );
  }

  /**
   * `coveredSeedMatches` for a credit that writes nothing: the replica that
   * serves `docGuid` still holds exactly the proved seed. Neither the role
   * nor a write admission is asked, so a read-only lane, or one whose role
   * is not yet known, answers too. Nothing is reserved, placed or sent, and
   * nothing waits: a copy that differs answers false, and the next seed or
   * refresh is proved again.
   */
  function servedCoveredSeedMatches(
    artifactRoomId: string,
    docGuid: string,
    seedSnapshot: Uint8Array,
  ): boolean {
    const entry =
      docGuidByRoom.get(artifactRoomId) === docGuid
        ? replicas.get(artifactRoomId)
        : undefined;
    return entry !== undefined && coveredSeedMatches(entry, seedSnapshot);
  }

  function settleCarryUpdate(
    artifactId: string,
    target: ArtifactBodyReplicaEntry,
    update: Uint8Array,
    {
      admission,
      seedSnapshot,
      placed,
      parts,
      placedThrough,
    }: AcceptCarryRequest,
  ): Promise<boolean> {
    if (
      target.coveredDoc !== null &&
      Y.snapshotContainsUpdate(Y.snapshot(target.coveredDoc), update)
    ) {
      return Promise.resolve(true);
    }
    const current = Y.snapshot(target.doc);
    const integrated = Y.snapshotContainsUpdate(current, update);
    if (admission === "coverage") {
      if (!integrated) return Promise.resolve(false);
      return new Promise((resolve) => target.carryWaiters.set(resolve, update));
    }
    const apply = () => {
      if (integrated) {
        // A commit parked during a same-GUID reset may have arrived after
        // the new attachment's first flush. Its exact retry can drain it.
        flushPending(artifactId);
        return;
      }
      recordCarryPlacement(target, update);
      // A document the server has not named takes the update whole, as before.
      const edits = docGuidByRoom.has(artifactId)
        ? carriedEdits(update, parts)
        : [update];
      if (edits.length === 1) {
        notePlacing(target, placed, update, []);
        Y.applyUpdate(target.doc, update, BIN_AWARENESS_RELAYED_LOCAL_ORIGIN);
        return;
      }
      // Each edit is queued by itself, so that the queue can send them apart.
      carryGoingInto = target;
      try {
        for (const edit of edits)
          Y.applyUpdate(target.doc, edit, BIN_AWARENESS_RELAYED_LOCAL_ORIGIN);
        // Noted once every edit is in: a write of some of them must not say
        // that all were placed.
        notePlacing(target, placed, update, placingSteps(edits, placedThrough));
      } finally {
        carryGoingInto = null;
        // Also when an edit failed to go in: those queued before it do not
        // wait for another send.
        flushPending(artifactId);
      }
    };
    if (admission === "apply") {
      if (
        !integrated &&
        (!Y.equalSnapshots(current, Y.decodeSnapshot(seedSnapshot)) ||
          !canApplyCompleteBodyUpdate(target.doc, update))
      )
        return Promise.resolve(false);
      apply();
      return Promise.resolve(true);
    }
    return new Promise((resolve, reject) => {
      target.carryWaiters.set(resolve, update);
      try {
        apply();
      } catch (cause: unknown) {
        target.carryWaiters.delete(resolve);
        reject(
          new Error("Could not apply the carried artifact edit", { cause }),
        );
      }
    });
  }

  function reserveCarryAdmission(
    target: ArtifactBodyReplicaEntry,
    input: RuntimeWorkerCallRequest<"body/accept-carry"> & BodyCarryAdmission,
    frozenSeed: Y.Snapshot | undefined,
  ): boolean {
    if (
      input.update === null &&
      !(frozenSeed === undefined
        ? coveredSeedMatches(target, input.seedSnapshot)
        : authorityCoversFrozenCarrySeed(target, frozenSeed))
    ) {
      return false;
    }
    // Hold custody for the staged operation until its commit. A later prepare on this
    // replica can supersede the reservation, but only its own token can end it.
    target.carryAdmission = {
      attemptId: input.attemptId,
      binding: input.binding,
      target: input.target,
      generation: input.generation,
      ...(frozenSeed === undefined ? {} : { frozenSeed }),
    };
    return true;
  }

  function finishPendingCarrySeed(
    entry: ArtifactBodyReplicaEntry,
    covered: boolean,
  ): void {
    const pending = entry.pendingCarrySeed;
    if (pending === null) return;
    entry.pendingCarrySeed = null;
    pending.resolve(covered);
  }

  function authorityCoversFrozenCarrySeed(
    entry: ArtifactBodyReplicaEntry,
    frozenSeed: Y.Snapshot,
  ): boolean {
    return (
      entry.coveredDoc !== null &&
      snapshotContainsSnapshot(Y.snapshot(entry.coveredDoc), frozenSeed)
    );
  }

  function reconsiderPendingCarrySeed(
    entry: ArtifactBodyReplicaEntry,
    acknowledgedBatch: Uint8Array | undefined,
  ): void {
    const pending = entry.pendingCarrySeed;
    if (pending === null) return;
    const { request, isCurrent, batch, frozenSeed } = pending;
    const current = isCurrent();
    if (entry.pendingCarrySeed !== pending) return;
    if (!current) {
      finishPendingCarrySeed(entry, false);
    } else if (acknowledgedBatch !== batch) {
      return;
    } else if (authorityCoversFrozenCarrySeed(entry, frozenSeed)) {
      const covered =
        request.admission !== "prepare" ||
        reserveCarryAdmission(entry, request, frozenSeed);
      finishPendingCarrySeed(entry, covered);
    } else {
      // The next sent batch can coalesce the frozen tail and later edits.
      const next = coveringCarryBatch(
        entry,
        frozenSeed,
        snapshotContainsSnapshot,
      );
      if (next === null) finishPendingCarrySeed(entry, false);
      else pending.batch = next;
    }
  }

  function coveringCarryBatch(
    entry: ArtifactBodyReplicaEntry,
    frozenSeed: Y.Snapshot,
    matches: (offered: Y.Snapshot, frozen: Y.Snapshot) => boolean,
  ): Uint8Array | null {
    const { inFlightUpdate, coveredDoc } = entry;
    if (inFlightUpdate === null || coveredDoc === null) return null;
    const offered = new Y.Doc();
    try {
      Y.applyUpdate(offered, Y.encodeStateAsUpdate(coveredDoc));
      Y.applyUpdate(offered, inFlightUpdate.bytes);
      if (entry.pendingReconcileUpdate !== null)
        Y.applyUpdate(offered, entry.pendingReconcileUpdate);
      for (const pending of entry.pendingUpdates)
        Y.applyUpdate(offered, pending);
      return matches(Y.snapshot(offered), frozenSeed)
        ? inFlightUpdate.bytes
        : null;
    } finally {
      offered.destroy();
    }
  }

  function waitForCoveredCarrySeed(
    entry: ArtifactBodyReplicaEntry,
    request: AcceptCarryRequest,
    isCurrent: () => boolean,
  ): Promise<boolean> {
    finishPendingCarrySeed(entry, false);
    const frozenSeed = Y.decodeSnapshot(request.seedSnapshot);
    if (!Y.equalSnapshots(Y.snapshot(entry.doc), frozenSeed))
      return Promise.resolve(false);
    const batch = coveringCarryBatch(entry, frozenSeed, Y.equalSnapshots);
    if (batch === null) return Promise.resolve(false);
    return new Promise((resolve) => {
      entry.pendingCarrySeed = {
        request,
        frozenSeed,
        batch,
        isCurrent,
        resolve,
      };
      reconsiderPendingCarrySeed(entry, undefined);
    });
  }

  function settleCarryAdmission(
    input: AcceptCarryRequest & BodyCarryAdmission,
    target: ArtifactBodyReplicaEntry | undefined,
    isCurrent: () => boolean,
  ): boolean | undefined {
    const { artifactId, admission, update } = input;
    if (admission === "cancel") {
      const entry = replicas.get(artifactId);
      const pending = entry?.pendingCarrySeed?.request;
      if (
        entry !== undefined &&
        pending?.admission === "prepare" &&
        sameCarryAdmission(pending, input)
      ) {
        finishPendingCarrySeed(entry, false);
      }
    }
    const consumed = consumeCarryAdmission(artifactId, input);
    if (consumed === undefined) return false;
    const { entry: prepared, admission: receipt } = consumed;
    if (admission === "cancel") {
      releaseEmptyCarryTarget(artifactId, prepared);
      return false;
    }
    if (prepared !== target) {
      if (update === null) {
        releaseEmptyCarryTarget(artifactId, prepared);
      } else {
        retainAdmittedCarry(artifactId, prepared, update, input);
      }
      return false;
    }
    if (receipt.frozenSeed !== undefined) {
      if (
        !isCurrent() ||
        !authorityCoversFrozenCarrySeed(prepared, receipt.frozenSeed)
      ) {
        return false;
      }
      // A tail can arrive after an equality-only prepare. Once the frozen
      // seed is revalidated, admit that write through the normal carry path.
      return update === null ? true : undefined;
    }
    return undefined;
  }

  function findArchivedCarryTarget(
    artifactId: string,
    entry: ArtifactBodyReplicaEntry,
  ): ArchivedBody | undefined {
    return Array.from(replacedBodies.get(artifactId)?.values() ?? []).find(
      (archive) => archive.entry === entry,
    );
  }

  function releaseEmptyCarryTarget(
    artifactId: string,
    entry: ArtifactBodyReplicaEntry,
  ): void {
    const archived = findArchivedCarryTarget(artifactId, entry);
    if (
      archived !== undefined &&
      leaseCountOf(artifactId) === 0 &&
      !hasArchivedWork(archived)
    ) {
      removeReplaySource(artifactId, archived.cutId);
    }
    scheduleCooldown(artifactId);
  }

  function retainAdmittedCarry(
    artifactId: string,
    entry: ArtifactBodyReplicaEntry,
    update: Uint8Array,
    carried: Pick<AcceptCarryRequest, "placed" | "parts" | "placedThrough">,
  ): void {
    if (Y.snapshotContainsUpdate(Y.snapshot(entry.doc), update)) return;
    recordCarryPlacement(entry, update);
    const edits = carriedEdits(update, carried.parts);
    notePlacing(
      entry,
      carried.placed,
      update,
      placingSteps(edits, carried.placedThrough),
    );
    Y.applyUpdate(entry.doc, update, BIN_STREAM_ORIGIN);
    for (const edit of edits) pushPendingRoomUpdate(entry, edit);
    entry.dirtyWatermarkStateVectorBase64 = encodeDocStateVectorBase64(
      entry.doc,
    );
    if (replicas.get(artifactId) === entry) {
      noteHotGrowth(artifactId, update.byteLength);
    } else {
      const archived = findArchivedCarryTarget(artifactId, entry);
      if (archived !== undefined) {
        budget?.chargeProvisional(
          replayHolderKey(artifactId, archived.cutId),
          update.byteLength,
        );
      }
    }
    onDivergenceChanged();
  }

  /** A statement goes out once: not again when the server has the edits. */
  function readUnsentPlacing(
    entry: ArtifactBodyReplicaEntry,
  ): BodyPlacing | null {
    const { placing, coveredDoc } = entry;
    return placing !== null &&
      coveredDoc !== null &&
      snapshotContainsBodyUpdate(Y.snapshot(coveredDoc), placing.update)
      ? null
      : placing;
  }

  /** Before `update` is applied, since that may send it. */
  function notePlacing(
    entry: ArtifactBodyReplicaEntry,
    placed: ArtifactPlacing | undefined,
    update: Uint8Array,
    steps: readonly PlacingStep[],
  ): void {
    if (placed !== undefined)
      entry.placing = joinPlacings(entry.placing, {
        placed,
        update,
        ...(steps.length === 0 ? {} : { steps }),
      });
  }

  /**
   * Whether a new local edit waits its turn: among the edits of a carry that
   * is going in, or behind what waits or is in flight.
   */
  function queuesBehind(
    artifactRoomId: string,
    entry: ArtifactBodyReplicaEntry,
  ): boolean {
    if (entry === carryGoingInto) return true;
    return (
      docGuidByRoom.has(artifactRoomId) &&
      (entry.pendingReconcileUpdate !== null ||
        entry.pendingUpdates.length > 0 ||
        entry.inFlightUpdate !== null)
    );
  }

  function sendRoomUpdate(
    entry: ArtifactBodyReplicaEntry,
    artifactRoomId: string,
    update: Uint8Array,
  ): SendOutcome {
    if (isSendingPaused?.(artifactRoomId) === true)
      return { kind: "queued", reason: "sending-paused" };
    if (!docGuidByRoom.has(artifactRoomId)) {
      return send({
        kind: "room-update",
        artifactRoomId,
        update,
        placed: null,
      });
    }
    if (entry.inFlightUpdate !== null) {
      return { kind: "queued", reason: "awaiting-body-ack" };
    }
    // The transport can consume the supplied bytes. Keep the exact sent batch
    // until its receipt, including edits that only change the delete set.
    const placing = readUnsentPlacing(entry);
    const receipt: SentBodyBatch = {
      bytes: update.slice(),
      placing,
      cuts: new Map(entry.rendererCutCoverage),
    };
    entry.inFlightUpdate = receipt;
    entry.placing = null;
    const outcome = send({
      kind: "room-update",
      artifactRoomId,
      update,
      placed: placing?.placed ?? null,
    });
    // A stale placing has a local refusal queued for this receipt. Keep
    // ownership just as for a refusal returned by the server.
    if (
      outcome.kind !== "sent" &&
      outcome.reason !== "stale-placing" &&
      entry.inFlightUpdate === receipt
    ) {
      entry.inFlightUpdate = null;
      entry.placing = joinPlacings(placing, entry.placing);
    }
    publishOffered(artifactRoomId);
    return outcome;
  }

  /**
   * Ship the local replica's divergence from a just-applied host snapshot, or
   * retain it for a later flush.
   *
   * A sibling of `applySnapshot` rather than an inline block: it is one
   * decision with one exit condition (the queue and the pending reconcile end
   * consistent on every arm), and reading it beside the doc-identity and
   * watermark steps it sits between obscured that. Extracting it also keeps
   * `applySnapshot` under the complexity ceiling, which reading the outcome of
   * the send below pushed it over.
   */
  function reconcileAfterSnapshot(
    entry: ArtifactBodyReplicaEntry,
    artifactRoomId: string,
    hostStateVectorBase64: string | null,
    fullAuthority: Y.Doc | null,
  ): void {
    // If the local replica is ahead of the host's snapshot, ship a reconcile
    // update so offline edits round-trip.
    //
    // With no watermark there is no diff to take, so the reconcile is the
    // WHOLE replica. That is the fail-closed direction: re-sending state the
    // host already has is idempotent in Yjs and costs bytes, while sending a
    // diff against a vector we do not have would mean sending nothing and
    // silently stranding local edits.
    const reconcileUpdate =
      hostStateVectorBase64 === null
        ? Y.encodeStateAsUpdate(entry.doc)
        : Y.encodeStateAsUpdate(entry.doc, decodeBase64(hostStateVectorBase64));
    // A Yjs state-vector diff repeats deletions, including those already in
    // the full server copy. Only missing operations need another wire batch.
    const reconcileNeeded =
      isNonTrivialYUpdate(reconcileUpdate) &&
      !(
        fullAuthority !== null &&
        hostStateVectorBase64 !== null &&
        snapshotContainsBodyUpdate(Y.snapshot(fullAuthority), reconcileUpdate)
      );
    const canSendNow = session.canSendBodyWrites();
    // The OUTCOME, not the attempt. The branch below clears the queue on the
    // strength of "the reconcile subsumes it", and that is only true once the
    // reconcile has actually gone out. Epic-level `canSendBodyWrites()` says
    // the session may write; on the lane arm this body's own lane can refuse
    // anyway, and clearing the queue against a refused send is the exact
    // silent loss the stash branch below exists to prevent - reached from the
    // arm that looks like it succeeded.
    const reconcileSent =
      reconcileNeeded &&
      canSendNow &&
      sendRoomUpdate(entry, artifactRoomId, reconcileUpdate).kind === "sent";
    if (reconcileSent) {
      // Reconcile shipped: every local update is already represented in the
      // merged replica, so the single reconcile subsumes both the queue and
      // any prior pending reconcile. Convergence is proven by the next
      // coverage check, not by replaying each queued frame.
      clearPendingRoomUpdates(entry);
      entry.pendingReconcileUpdate = null;
      return;
    }
    if (reconcileNeeded && isWritablePermissionRole(session.permissionRole())) {
      // Stream is reconnecting/closed, raw-open before the fresh root
      // snapshot, or - since the outcome is read above - the body's own lane
      // refused. Stash the reconcile so the root snapshot permission gate can
      // flush it later. Without this, clearing `pendingUpdates` here would
      // silently drop the only outbound propagation path for local edits made
      // during the reconnect window. The merged-replica reconcile subsumes
      // those queued frames.
      entry.pendingReconcileUpdate = reconcileUpdate;
      clearPendingRoomUpdates(entry);
      return;
    }
    // Either no divergence (reconcile is trivial) or no writable role
    // (fail-closed). In both cases there is nothing safe to send and nothing
    // to retain.
    clearPendingRoomUpdates(entry);
    entry.pendingReconcileUpdate = null;
  }

  function takePendingRoomUpdates(
    entry: ArtifactBodyReplicaEntry,
  ): Uint8Array[] {
    const pending = entry.pendingUpdates.slice();
    clearPendingRoomUpdates(entry);
    return pending;
  }

  /**
   * Queue a local room edit the stream cannot carry yet, collapsing the queue
   * once it outgrows either threshold. Neighbours are joined only into writes
   * under the limit, so the queue never makes a write the server has no room
   * for out of edits it had room for one by one. `Y.mergeUpdates` is lossless
   * and its result is bounded by the room body's own size, so an editor left
   * open through a long disconnect costs O(body) rather than O(keystrokes).
   * Nothing is discarded - these bytes are the only outbound path for edits
   * made during the window.
   */
  function pushPendingRoomUpdate(
    entry: ArtifactBodyReplicaEntry,
    update: Uint8Array,
  ): void {
    entry.pendingUpdates.push(update);
    entry.pendingBytes += update.byteLength;
    entry.pendingBytesSinceCollapse += update.byteLength;
    if (entry.pendingUpdates.length < 2) return;
    if (
      entry.pendingBytesSinceCollapse <= ROOM_PENDING_COLLAPSE_BYTES &&
      entry.pendingUpdates.length <= ROOM_PENDING_COLLAPSE_ENTRIES
    ) {
      return;
    }
    const waiting = entry.pendingUpdates.slice();
    entry.pendingUpdates.length = 0;
    entry.pendingBytes = 0;
    let from = 0;
    while (from < waiting.length) {
      const { count, bytes } = joinedWrite(waiting, from);
      entry.pendingUpdates.push(bytes);
      entry.pendingBytes += bytes.byteLength;
      from += count;
    }
    entry.pendingBytesSinceCollapse = 0;
  }

  /**
   * The registry's demand book, and the only one.
   *
   * Counts DEMAND, not materialisation: a room nobody has bytes for yet can
   * legitimately have leases, and that is exactly the question the seeding path
   * asks - "did anyone ask for this while it was absent?" - to decide whether
   * an arriving snapshot materialises hot or is filed cold. Answering that from
   * a second counter is the divergence this single map exists to prevent.
   */
  function leaseCountOf(artifactRoomId: string): number {
    return leases.get(artifactRoomId) ?? 0;
  }

  /**
   * Is this client one of OUR OWN presence identities in this room?
   *
   * There are two after the worker relocation, and both must answer true: this
   * tier's own `Awareness`, and the main-thread editor's, whose frames are
   * relayed in under a different `clientID`
   * (see {@link ArtifactBodyReplicaEntry.relayedLocalClientId}).
   *
   * One predicate rather than the test written twice, because the two callers
   * are a materialisation PIN and a demote replay - they fail in different
   * directions and would drift apart silently.
   */
  function isOwnAwarenessClient(
    entry: ArtifactBodyReplicaEntry,
    clientId: number,
  ): boolean {
    return (
      clientId === entry.awareness.clientID ||
      clientId === entry.relayedLocalClientId
    );
  }

  /**
   * Another client has this body open on screen: its presence carries a
   * `user`, which a text editor's caret and an open canvas publish for as long
   * as they are mounted, editable or view-only. A `canvasCursor` counts too,
   * because an older canvas announces only its pointer. An empty state is a
   * replica with no editor, which an older build announces for every body it
   * has loaded; counting it would let two idle windows keep each other's copy
   * loaded for as long as both stay open.
   *
   * Presence only reaches this room from a client whose role may write: a
   * read-only window sends none (see the outbound awareness handler), so it
   * never keeps another window's copy loaded.
   */
  function hasRemoteEditor(entry: ArtifactBodyReplicaEntry): boolean {
    for (const [clientId, state] of entry.awareness.getStates()) {
      if (isOwnAwarenessClient(entry, clientId)) continue;
      const user: unknown = state["user"];
      const canvasCursor: unknown = state["canvasCursor"];
      if (typeof user === "object" && user !== null) return true;
      if (typeof canvasCursor === "object" && canvasCursor !== null)
        return true;
    }
    return false;
  }

  /**
   * The pin arms that survive a RELEASED lease: local divergence and remote
   * presence.
   *
   * Split out because the settle path must not consult the lease arm. A demote
   * arrives precisely when main has let its lease go, but the worker's own
   * hold is released only AFTER the settlement is accepted - so asking
   * `isPinned` there reads a lease that is by construction still held, refuses
   * every demote, and nothing ever settles again. The lease arm belongs to the
   * caller's own bookkeeping; these two are the tier's.
   */
  function hasLocalWork(entry: ArtifactBodyReplicaEntry): boolean {
    return (
      entry.dirtyWatermarkStateVectorBase64 !== null ||
      entry.inFlightUpdate !== null ||
      entry.pendingReconcileUpdate !== null ||
      entry.pendingUpdates.length > 0
    );
  }

  /** Null means the worker also holds work outside a current room watermark. */
  function divergentRoomIds(): readonly string[] | null {
    const ids: string[] = [];
    for (const [id, entry] of replicas) {
      if (entry.dirtyWatermarkStateVectorBase64 !== null) ids.push(id);
      else if (hasLocalWork(entry)) return null;
    }
    for (const archives of replacedBodies.values())
      for (const archive of archives.values())
        if (hasArchivedWork(archive)) return null;
    return ids;
  }

  function holdsBody(key: string): boolean {
    return (
      (leaseCountOf(key) > 0 &&
        (replicas.has(key) || replacedBodies.has(key))) ||
      holdsBodyWork(key)
    );
  }

  function holdsBodyWork(key: string): boolean {
    const entry = replicas.get(key);
    const archives = replacedBodies.get(key);
    if (
      entry !== undefined &&
      (entry.carryAdmission !== null || hasLocalWork(entry))
    )
      return true;
    if (archives === undefined) return false;
    for (const archive of archives.values()) {
      if (hasArchivedWork(archive) || archive.entry.carryAdmission !== null)
        return true;
    }
    return false;
  }

  function hasCarryCustody(artifactRoomId: string): boolean {
    const live = replicas.get(artifactRoomId);
    if (
      live !== undefined &&
      (live.carryBaseline !== null || live.carryAdmission !== null)
    ) {
      return true;
    }
    for (const archived of replacedBodies.get(artifactRoomId)?.values() ?? []) {
      if (
        archived.entry.carryBaseline !== null ||
        archived.entry.carryAdmission !== null
      ) {
        return true;
      }
    }
    return false;
  }

  function isPinnedByTierState(entry: ArtifactBodyReplicaEntry): boolean {
    return (
      hasRemoteEditor(entry) ||
      hasLocalWork(entry) ||
      entry.carryAdmission !== null
    );
  }

  function isRoomPinnedByTierState(artifactRoomId: string): boolean {
    const entry = replicas.get(artifactRoomId);
    if (entry !== undefined && isPinnedByTierState(entry)) return true;
    const cuts = replacedBodies.get(artifactRoomId);
    if (cuts === undefined) return false;
    for (const archive of cuts.values()) {
      if (hasArchivedWork(archive)) return true;
    }
    return false;
  }

  /**
   * True when the room must stay materialized.
   *
   * Three reasons, all of which cost correctness rather than memory if
   * ignored:
   *  - an editor holds a lease;
   *  - the replica carries local divergence the host has not acknowledged,
   *    where cooling would discard the dirty watermark, pending updates,
   *    and pending reconcile;
   *  - another client has an editor open on this body. Cooling destroys the
   *    room's `Awareness`. Presence is exactly what a shared room is for,
   *    so a room someone else is editing is not a room worth reclaiming.
   */
  function isPinned(artifactRoomId: string): boolean {
    if (leaseCountOf(artifactRoomId) > 0) return true;
    return isRoomPinnedByTierState(artifactRoomId);
  }

  function fenceRevokedReceipt(
    artifactRoomId: string,
    entry: ArtifactBodyReplicaEntry,
  ): void {
    if (entry.inFlightUpdate !== null && docGuidByRoom.has(artifactRoomId)) {
      sources.onSentBatchRevoked?.(artifactRoomId);
    }
  }

  function clearRoomWrites(
    artifactRoomId: string,
    entry: ArtifactBodyReplicaEntry,
  ): void {
    cancelCarryWaiters(entry);
    releaseCarryBaseline(entry);
    entry.outgoingBasis = null;
    entry.carryAdmission = null;
    entry.needsReadOnlyEditBasis = false;
    entry.offeredUpdate = null;
    entry.rendererCutCoverage.clear();
    clearPendingRoomUpdates(entry);
    entry.pendingReconcileUpdate = null;
    entry.inFlightUpdate = null;
    entry.placing = null;
    entry.dirtyWatermarkStateVectorBase64 = null;
    publishOffered(artifactRoomId);
    scheduleCooldown(artifactRoomId);
  }

  function restoreCoveredBody(
    artifactRoomId: string,
    entry: ArtifactBodyReplicaEntry,
    covered: Y.Doc,
  ): void {
    const update = Y.encodeStateAsUpdate(covered);
    const awareness = encodePeerAwareness(entry);
    const latestHostStateVectorBase64 = entry.latestHostStateVectorBase64;
    entry.coveredDoc = null;
    destroyReplica(artifactRoomId, false);
    const restored = getOrCreateReplica(artifactRoomId);
    restored.coveredDoc = covered;
    restored.latestHostStateVectorBase64 = latestHostStateVectorBase64;
    Y.applyUpdate(restored.doc, update, BIN_STREAM_ORIGIN);
    for (const frame of awareness) {
      applyAwarenessUpdate(
        restored.awareness,
        frame,
        BIN_AWARENESS_REMOTE_ORIGIN,
      );
    }
    notifyHot(artifactRoomId, measureReplicaBytes(restored));
    scheduleCooldown(artifactRoomId);
  }

  function getOrCreateReplica(
    artifactRoomId: string,
  ): ArtifactBodyReplicaEntry {
    const existing = replicas.get(artifactRoomId);
    if (existing !== undefined) return existing;
    const entry = createReplica(artifactRoomId);
    replicas.set(artifactRoomId, entry);
    return entry;
  }

  function createReplica(artifactRoomId: string): ArtifactBodyReplicaEntry {
    const replicaDoc = new Y.Doc();
    const replicaAwareness = new Awareness(replicaDoc);
    // y-protocols starts every `Awareness` at `{}` and renews it every 15 s.
    // This replica has no editor of its own (an editor's presence arrives
    // relayed, under `relayedLocalClientId`), so it announces nothing.
    replicaAwareness.setLocalState(null);
    const beforeDocTransaction = (transaction: Y.Transaction): void => {
      if (
        transaction.origin === BIN_STREAM_ORIGIN ||
        transaction.origin === BIN_AWARENESS_RELAYED_LOCAL_ORIGIN ||
        !docGuidByRoom.has(artifactRoomId) ||
        !isWritablePermissionRole(session.permissionRole())
      )
        return;
      const entry = replicas.get(artifactRoomId);
      if (entry?.doc === replicaDoc)
        directEditBasis.set(transaction, workerEditBasis(entry));
    };
    const recordDirectEdit = (
      replica: ArtifactBodyReplicaEntry,
      transaction: Y.Transaction,
      update: Uint8Array,
    ): void => {
      const basis = directEditBasis.get(transaction);
      const guid = docGuidByRoom.get(artifactRoomId);
      if (basis !== undefined && guid !== undefined) {
        noteHotGrowth(
          artifactRoomId,
          retainWorkerEdit(
            replica,
            {
              docGuid: guid,
              sequence: replica.lastLocalSequence + 1,
              binding: undefined,
            },
            basis,
            update,
          ),
        );
      }
    };
    const docUpdateHandler = (
      update: Uint8Array,
      origin: unknown,
      _doc: Y.Doc,
      transaction: Y.Transaction,
    ): void => {
      // Host-originated applies must not be echoed; locally-originated
      // edits become outbound `artifactRoomApplyUpdate` frames.
      if (origin === BIN_STREAM_ORIGIN) return;
      const role = session.permissionRole();
      if (!isWritablePermissionRole(role)) {
        // Permission downgrade - fail-closed: stop sending and drop any
        // queued writes that have not been confirmed by a snapshot.
        const replica = replicas.get(artifactRoomId);
        if (replica !== undefined) {
          fenceRevokedReceipt(artifactRoomId, replica);
          clearPendingRoomUpdates(replica);
          replica.pendingReconcileUpdate = null;
          replica.inFlightUpdate = null;
          replica.placing = null;
          replica.outgoingBasis = null;
          replica.dirtyWatermarkStateVectorBase64 = null;
          publishOffered(artifactRoomId);
        }
        onDivergenceChanged();
        // The clear above removed this room's dirty pin - re-arm the linger so
        // an unleased room is not stranded hot.
        scheduleCooldown(artifactRoomId);
        return;
      }
      // Mark the replica dirty against the host's last-seen view.
      const replica = replicas.get(artifactRoomId);
      if (replica !== undefined) {
        recordDirectEdit(replica, transaction, update);
        rememberOutgoingBasis(replica);
        replica.localWriteRevision += 1;
        replica.dirtyWatermarkStateVectorBase64 = encodeDocStateVectorBase64(
          replica.doc,
        );
      }
      onDivergenceChanged();
      // MEASURED BEFORE THE SEND, and this is not defensive style. The runtime
      // can live in a worker, where the outbound frame crosses the bridge by
      // `postMessage` with a transfer list - `takeBytesForTransfer` moves the
      // backing `ArrayBuffer` rather than copying it, and a Yjs update owns its
      // whole buffer, so it takes the transfer path and DETACHES synchronously.
      // A detached view reads `byteLength === 0` rather than throwing, so the
      // read below recorded no growth at all: an actively edited body could
      // grow past the hot budget without ever becoming an eviction candidate,
      // until some later settle or demote happened to re-measure the doc.
      //
      // `transferable-bytes.ts` states this as a contract - "after the post,
      // treat the value you passed in as CONSUMED on both paths" - so the read
      // was wrong even where the copy path happens to preserve it.
      const updateBytes = update.byteLength;
      const hasQueuedUpdates =
        replica !== undefined && queuesBehind(artifactRoomId, replica);
      if (
        replica !== undefined &&
        !hasQueuedUpdates &&
        session.canSendBodyWrites()
      ) {
        // COPIED, because Yjs owns this update and hands the SAME array to
        // every observer. A resident worker-backed body has two: this outbound
        // tier observer and the body return leg that mirrors the edit into
        // main's live doc. The stream proxy transfers full-span arrays in
        // place, so sending `update` itself detaches it before the return-leg
        // observer can even copy it (`Uint8Array.prototype.slice` then throws
        // on the detached buffer). Each transferring consumer therefore takes
        // its own copy at the point where non-ownership is known.
        const outboundUpdate = update.slice();
        const outcome = sendRoomUpdate(replica, artifactRoomId, outboundUpdate);
        if (outcome.kind === "sent") {
          noteHotGrowth(artifactRoomId, updateBytes);
          return;
        }
        // The session may write and this BODY still could not. Fall through to
        // the queue rather than treating the refusal as delivery. Main's body
        // return leg is another holder, but it is not proof that this tier's
        // host propagation obligation was accepted.
        //
        // Safe to retain the ORIGINAL view regardless of how far the refused
        // send got: only `outboundUpdate` was handed to the transferring
        // consumer above. The Yjs-owned `update` was never transferable input.
      }
      // Queue while reconnecting/closed, or while a raw-open stream is still
      // waiting on its fresh root snapshot/permission role. Snapshots collapse
      // the queue into a single merged-replica reconcile (stashed as
      // `pendingReconcileUpdate`) - they never clear the queue without
      // preserving an outbound propagation path.
      if (replica !== undefined) {
        pushPendingRoomUpdate(replica, update);
        noteHotGrowth(artifactRoomId, updateBytes);
        if (hasQueuedUpdates && replica.inFlightUpdate === null) {
          flushPending(artifactRoomId);
        }
      }
    };
    const awarenessUpdateHandler = (
      changes: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown,
    ): void => {
      if (origin === BIN_AWARENESS_REMOTE_ORIGIN) return;
      if (!session.canSendBodyWrites()) return;
      const touched = changes.added
        .concat(changes.updated)
        .concat(changes.removed);
      if (touched.length === 0) return;
      send({
        kind: "room-awareness",
        artifactRoomId,
        frame: encodeAwarenessUpdate(replicaAwareness, touched),
      });
    };
    replicaDoc.on("beforeTransaction", beforeDocTransaction);
    replicaDoc.on("update", docUpdateHandler);
    replicaAwareness.on("update", awarenessUpdateHandler);
    return {
      doc: replicaDoc,
      awareness: replicaAwareness,
      relayedLocalClientId: null,
      beforeDocTransaction,
      docUpdateHandler,
      awarenessUpdateHandler,
      pendingUpdates: [],
      pendingBytes: 0,
      pendingBytesSinceCollapse: 0,
      pendingReconcileUpdate: null,
      inFlightUpdate: null,
      placing: null,
      offeredUpdate: null,
      coveredDoc: null,
      lastLocalSequence: 0,
      localWriteRevision: 0,
      outgoingBasis: null,
      lineageId: crypto.randomUUID(),
      sourceAttachment: attachmentByRoom.get(artifactRoomId) ?? null,
      needsReadOnlyEditBasis: false,
      rendererCutCoverage: new Map(),
      carryWaiters: new Map(),
      pendingCarrySeed: null,
      carryAdmission: null,
      carryBaseline: null,
      dirtyWatermarkStateVectorBase64: null,
      latestHostStateVectorBase64: null,
      hotBytesSinceSettle: 0,
    };
  }

  function detachReplicaObservers(entry: ArtifactBodyReplicaEntry): void {
    entry.doc.off("beforeTransaction", entry.beforeDocTransaction);
    entry.doc.off("update", entry.docUpdateHandler);
    entry.awareness.off("update", entry.awarenessUpdateHandler);
    entry.awareness.destroy();
  }

  function archiveReplica(
    artifactRoomId: string,
    docGuid: string,
    entry: ArtifactBodyReplicaEntry,
    encodedBytes: number | undefined,
  ): void {
    const cuts =
      replacedBodies.get(artifactRoomId) ?? new Map<CutId, ArchivedBody>();
    const cutId = liveCutId(entry);
    cuts.set(cutId, {
      cutId,
      docGuid,
      entry,
      throughLocalSequence: entry.lastLocalSequence,
    });
    replacedBodies.set(artifactRoomId, cuts);
    budget?.settle(
      replayHolderKey(artifactRoomId, cutId),
      encodedBytes ?? measureReplicaBytes(entry),
    );
  }

  function archiveReadOnlyEditBasis(
    artifactRoomId: string,
    docGuid: string,
  ): void {
    const live = replicas.get(artifactRoomId);
    if (live === undefined || !live.needsReadOnlyEditBasis) return;
    live.needsReadOnlyEditBasis = false;
    // The renderer still owns the refused edit. Its exact attachment needs
    // the view it edited against when the next seed reuses this live replica.
    // Base and local are equal here, since the queued worker work stays live.
    const update = Y.encodeStateAsUpdate(live.doc);
    const basis = createReplica(artifactRoomId);
    detachReplicaObservers(basis);
    basis.sourceAttachment = live.sourceAttachment;
    basis.lastLocalSequence = live.lastLocalSequence;
    Y.applyUpdate(basis.doc, update);
    archiveReplica(artifactRoomId, docGuid, basis, update.byteLength);
  }

  function destroyReplica(
    artifactRoomId: string,
    keepForReplay: boolean,
  ): void {
    const entry = replicas.get(artifactRoomId);
    if (entry === undefined) return;
    cancelCarryWaiters(entry);
    detachReplicaObservers(entry);
    replicas.delete(artifactRoomId);
    const docGuid = docGuidByRoom.get(artifactRoomId);
    if (
      keepForReplay &&
      docGuid !== undefined &&
      (leaseCountOf(artifactRoomId) > 0 ||
        hasLocalWork(entry) ||
        entry.carryAdmission !== null)
    ) {
      if (
        !hasLocalWork(entry) &&
        entry.carryBaseline === null &&
        entry.carryAdmission === null
      ) {
        // A clean offered body needs one copy as its renderer's basis.
        entry.coveredDoc?.destroy();
        entry.coveredDoc = null;
      }
      // Past placements are represented by their original cuts. Keep their
      // bytes in this body's baseline so any edits authored here retain context.
      archiveReplica(artifactRoomId, docGuid, entry, undefined);
    } else {
      disposeReplaySource(entry);
    }
    publishOffered(artifactRoomId);
  }

  function readArchivedBody(
    artifactRoomId: string,
    docGuid: string | null,
  ): ArchivedBody | undefined {
    return Array.from(
      replacedBodies.get(artifactRoomId)?.values() ?? [],
    ).findLast((archive) =>
      docGuid === null ? hasArchivedWork(archive) : archive.docGuid === docGuid,
    );
  }

  /** A successor receipt clears the old transport copy without advancing the
   * old host's covered document, which may have unrelated Yjs identities. */
  function settleSourceOwners({
    artifactId,
    binding,
    rendererSequences,
    workerCuts,
  }: BodyOwnerCoverage): void {
    function settle(entry: ArtifactBodyReplicaEntry): boolean {
      const before = entry.rendererCutCoverage.size;
      for (const sequence of rendererSequences) {
        const cut = entry.rendererCutCoverage.get(sequence);
        if (cut?.binding === binding && cut.workerSource === undefined)
          entry.rendererCutCoverage.delete(sequence);
      }
      for (const { cutId, throughLocalSequence } of workerCuts) {
        const cut = entry.rendererCutCoverage.get(throughLocalSequence);
        if (
          cut?.workerSource?.cutId === cutId &&
          (cut.binding === undefined || cut.binding === binding)
        )
          entry.rendererCutCoverage.delete(throughLocalSequence);
      }
      return before !== entry.rendererCutCoverage.size;
    }
    const live = replicas.get(artifactId);
    if (live !== undefined) settle(live);
    for (const archive of replacedBodies.get(artifactId)?.values() ?? []) {
      if (
        settle(archive.entry) &&
        archive.entry.rendererCutCoverage.size === 0 &&
        archive.entry.carryAdmission === null
      )
        removeReplaySource(artifactId, archive.cutId);
    }
  }

  /** The old attachment can still have a transport copy of an external carry.
   * A current ACK or full same-document seed can prove the entire copy saved. */
  function releaseCoveredCarryCopies(
    artifactId: string,
    docGuid: string | null,
    authority: Y.Doc | Uint8Array,
  ): void {
    const archives = replacedBodies.get(artifactId);
    if (archives === undefined || docGuid === null) return;
    const copies = [...archives.values()].filter(
      ({ docGuid: guid, entry }) =>
        guid === docGuid &&
        entry.carryBaseline !== null &&
        entry.carryAdmission === null &&
        entry.rendererCutCoverage.size === 0,
    );
    if (copies.length === 0) return;
    const covered =
      authority instanceof Y.Doc
        ? Y.snapshot(authority)
        : completeSnapshot(authority);
    if (covered === null) return;
    for (const { cutId, entry } of copies) {
      const frames = [
        entry.inFlightUpdate?.bytes ?? null,
        entry.offeredUpdate,
        entry.pendingReconcileUpdate,
        ...entry.pendingUpdates,
      ].filter((frame) => frame !== null);
      if (
        frames.length > 0 &&
        frames.every((frame) => snapshotContainsBodyUpdate(covered, frame))
      )
        removeReplaySource(artifactId, cutId);
    }
  }

  function hasArchivedWork(archive: ArchivedBody): boolean {
    return (
      hasLocalWork(archive.entry) || archive.entry.rendererCutCoverage.size > 0
    );
  }

  function liveCutId(entry: ArtifactBodyReplicaEntry): CutId {
    return `${entry.lineageId}:${entry.localWriteRevision}:${entry.lastLocalSequence}`;
  }

  function relayArchivedUpdate(
    artifactRoomId: string,
    expectedDocGuid: string | null,
    update: Uint8Array,
    localSequence: number | undefined,
  ): boolean {
    if (expectedDocGuid === null) return false;
    const archive = readArchivedBody(artifactRoomId, expectedDocGuid);
    if (
      archive === undefined ||
      !isWritablePermissionRole(session.permissionRole())
    )
      return false;
    const source = archive.entry;
    if (!Y.snapshotContainsUpdate(Y.snapshot(source.doc), update)) {
      const previous = workerEditBasis(source);
      Y.applyUpdate(source.doc, update, BIN_STREAM_ORIGIN);
      const retainedBytes = retainWorkerEdit(
        source,
        {
          docGuid: expectedDocGuid,
          sequence: localSequence ?? source.lastLocalSequence + 1,
          binding: undefined,
        },
        previous,
        update,
      );
      source.dirtyWatermarkStateVectorBase64 = encodeDocStateVectorBase64(
        source.doc,
      );
      budget?.chargeProvisional(
        replayHolderKey(artifactRoomId, archive.cutId),
        update.byteLength + retainedBytes,
      );
    }
    source.lastLocalSequence = Math.max(
      source.lastLocalSequence,
      localSequence ?? 0,
    );
    const cuts = replacedBodies.get(artifactRoomId);
    cuts?.set(archive.cutId, {
      ...archive,
      throughLocalSequence: source.lastLocalSequence,
    });
    onDivergenceChanged();
    return true;
  }

  function prepareRendererTails(
    artifactRoomId: string,
    completion: ReplayCompletion,
    binding: WriteBinding | undefined,
  ): (() => readonly CutUse[]) | null {
    const tails = completion.rendererUpdates;
    if (!tails?.length) return () => completion.sources;
    const archives = Array.from(
      replacedBodies.get(artifactRoomId)?.values() ?? [],
    );
    const uses = new Map(completion.sources.map((use) => [use.cutId, use]));
    const additions: (() => void)[] = [];
    const bySource = Map.groupBy(tails, (tail) => tail.cutId);
    for (const [cutId, edits] of bySource) {
      const use = uses.get(cutId);
      if (use === undefined) return null;
      const archive = archives.find(
        (item) =>
          item.cutId === cutId ||
          item.entry.rendererCutCoverage.get(use.throughLocalSequence)
            ?.workerSource?.cutId === cutId,
      );
      if (archive === undefined) return null;
      let basis = archive.entry.rendererCutCoverage.get(
        use.throughLocalSequence,
      )?.workerSource?.after ?? {
        previous: null,
        update: Y.encodeStateAsUpdate(archive.entry.doc),
      };
      // The kept read-only attachment supplies a basis without owning an edit.
      if (archive.cutId === cutId) uses.delete(cutId);
      for (const edit of edits) {
        const sequence = Math.max(...edit.sequences);
        if (archive.entry.rendererCutCoverage.has(sequence)) return null;
        const before =
          edit.basisUpdate === undefined
            ? basis
            : { previous: basis, update: edit.basisUpdate };
        const workerCutId = workerEditId(archive.entry, sequence);
        uses.set(workerCutId, {
          cutId: workerCutId,
          throughLocalSequence: sequence,
        });
        additions.push(() => {
          const bytes = retainWorkerEdit(
            archive.entry,
            { docGuid: archive.docGuid, sequence, binding, archived: true },
            before,
            edit.update,
          );
          budget?.chargeProvisional(
            replayHolderKey(artifactRoomId, archive.cutId),
            bytes + (edit.basisUpdate?.byteLength ?? 0),
          );
        });
        basis = { previous: before, update: edit.update };
      }
    }
    return () => {
      for (const add of additions) add();
      return [...uses.values()];
    };
  }

  function releaseCarryBaseline(entry: ArtifactBodyReplicaEntry): void {
    entry.carryBaseline?.destroy();
    entry.carryBaseline = null;
  }

  function disposeReplaySource(entry: ArtifactBodyReplicaEntry): void {
    entry.doc.destroy();
    entry.coveredDoc?.destroy();
    entry.coveredDoc = null;
    releaseCarryBaseline(entry);
  }

  function replayHolderKey(artifactRoomId: string, cutId: CutId): string {
    return JSON.stringify([artifactRoomId, cutId]);
  }

  function removeReplaySource(artifactRoomId: string, cutId: CutId): void {
    const cuts = replacedBodies.get(artifactRoomId);
    const source = cuts?.get(cutId);
    if (cuts === undefined || source === undefined) return;
    cuts.delete(cutId);
    const queue = pendingByRoom.get(artifactRoomId);
    for (const [id, replay] of queue ?? []) {
      if (
        replay.uses.every(
          (use) =>
            ![...cuts.values()].some(
              (cut) =>
                cut.cutId === use.cutId ||
                cut.entry.rendererCutCoverage.get(use.throughLocalSequence)
                  ?.workerSource?.cutId === use.cutId,
            ),
        )
      )
        queue?.delete(id);
    }
    if (queue?.size === 0) pendingByRoom.delete(artifactRoomId);
    if (cuts.size === 0) replacedBodies.delete(artifactRoomId);
    budget?.release(replayHolderKey(artifactRoomId, source.cutId));
    disposeReplaySource(source.entry);
    publishOffered(artifactRoomId);
  }

  function disposeReplaySourcesFor(artifactRoomId: string): void {
    const cuts = replacedBodies.get(artifactRoomId);
    if (cuts === undefined) return;
    for (const id of cuts.keys()) removeReplaySource(artifactRoomId, id);
  }

  function disposeAllReplaySources(): void {
    for (const artifactRoomId of replacedBodies.keys()) {
      disposeReplaySourcesFor(artifactRoomId);
    }
  }

  function coverReplaySources(
    artifactRoomId: string,
    uses: readonly CutUse[],
  ): void {
    const cuts = replacedBodies.get(artifactRoomId);
    for (const { cutId, throughLocalSequence } of uses) {
      const source = cuts?.get(cutId);
      if (source === undefined) {
        for (const archive of cuts?.values() ?? []) {
          const owner =
            archive.entry.rendererCutCoverage.get(throughLocalSequence);
          if (owner?.workerSource?.cutId !== cutId) continue;
          publishCoveredRendererCuts(
            artifactRoomId,
            archive.entry,
            (cut) => cut === owner,
            null,
          );
          if (archive.entry.rendererCutCoverage.size === 0)
            removeReplaySource(artifactRoomId, archive.cutId);
          break;
        }
        continue;
      }
      if (source.throughLocalSequence === throughLocalSequence) {
        removeReplaySource(artifactRoomId, cutId);
        publishCoveredRendererCuts(
          artifactRoomId,
          source.entry,
          () => true,
          null,
        );
      }
    }
  }

  function coverAcknowledgedReplays(
    artifactRoomId: string,
    entry: ArtifactBodyReplicaEntry,
  ): void {
    if (
      entry.coveredDoc === null ||
      entry.coveredDoc.store.pendingStructs !== null ||
      entry.coveredDoc.store.pendingDs !== null
    )
      return;
    const covered = Y.snapshot(entry.coveredDoc);
    const targetGuid = docGuidByRoom.get(artifactRoomId);
    const queue = pendingByRoom.get(artifactRoomId);
    if (queue === undefined) return;
    for (const [id, replay] of queue) {
      if (replay.docGuid !== targetGuid) continue;
      if (!hasReplayCoverage(covered, replay.coverage)) continue;
      queue.delete(id);
      if (replay.binding !== undefined)
        sources.onBodyCutCoverage?.({
          docKey: artifactRoomId,
          binding: replay.binding,
          sequences: [],
          archives: replay.uses,
        });
      coverReplaySources(artifactRoomId, replay.uses);
    }
    if (queue.size === 0) pendingByRoom.delete(artifactRoomId);
  }

  /**
   * `deltaSeedHostVector` is the host vector of a delta seed, null otherwise.
   * `acknowledgement` is the `docAck` or the whole copy that delivered
   * `authorityUpdate`'s coverage, null for coverage a delta seed proved.
   */
  function coverRendererCuts(
    docKey: string,
    entry: ArtifactBodyReplicaEntry,
    authorityUpdate: Uint8Array,
    {
      deltaSeedHostVector,
      acknowledgement,
      sentCuts,
    }: {
      readonly sentCuts: ReadonlyMap<number, RendererCutCoverage> | undefined;
      readonly deltaSeedHostVector: string | null;
      readonly acknowledgement: BodyCutAcknowledgement | null;
    },
  ): void {
    if (entry.rendererCutCoverage.size === 0 || entry.coveredDoc === null)
      return;
    const covered = Y.snapshot(entry.coveredDoc);
    const batch = readBodyBatchProof(authorityUpdate);
    // A seed delta may omit structs the client offered. The fresh host vector
    // proves those clocks and the delta itself supplies the delete ranges.
    const deltaSeed =
      deltaSeedHostVector === null
        ? null
        : Y.createSnapshot(
            batch.deletes,
            Y.decodeStateVector(decodeBase64(deltaSeedHostVector)),
          );
    function coveredByAuthority(proof: RendererCutProof): boolean {
      if (proof.kind === "replay")
        return hasReplayCoverage(covered, proof.coverage);
      return (
        snapshotContainsBodyProof(covered, proof.offered) &&
        (deltaSeed === null
          ? bodyBatchContainsProof(batch, proof.offered)
          : snapshotContainsBodyProof(deltaSeed, proof.offered))
      );
    }
    publishCoveredRendererCuts(
      docKey,
      entry,
      (cut, sequence) => {
        if (sentCuts === undefined) return coveredByAuthority(cut.proof);
        const sent = sentCuts.get(sequence);
        if (
          sent !== undefined &&
          sent.binding === cut.binding &&
          coveredByAuthority(sent.proof)
        )
          return true;
        // A subsequent replay can also adopt bytes already on the wire. Its
        // placement is settled only when authority contains that replay.
        return (
          sent !== cut &&
          cut.proof.kind === "replay" &&
          hasReplayCoverage(covered, cut.proof.coverage)
        );
      },
      acknowledgement,
    );
  }

  /**
   * `acknowledgement` is the `docAck` or the whole copy that covered the cuts,
   * with the lane's document and attachment and the position it named; null
   * for coverage a delta seed or a replay proved, which names no acknowledged
   * revision.
   */
  function publishCoveredRendererCuts(
    docKey: string,
    entry: ArtifactBodyReplicaEntry,
    isCovered: (cut: RendererCutCoverage, sequence: number) => boolean,
    acknowledgement: BodyCutAcknowledgement | null,
  ): void {
    const byBinding = new Map<WriteBinding, number[]>();
    for (const [sequence, cut] of entry.rendererCutCoverage) {
      if (!isCovered(cut, sequence)) continue;
      entry.rendererCutCoverage.delete(sequence);
      if (cut.binding === undefined) continue;
      if (acknowledgement?.publishedSeq === undefined)
        retainUnsavedCut(docKey, sequence, acknowledgement, cut);
      const sequences = byBinding.get(cut.binding) ?? [];
      sequences.push(sequence);
      byBinding.set(cut.binding, sequences);
    }
    for (const [binding, sequences] of byBinding) {
      settleSourceOwners({
        artifactId: docKey,
        binding,
        rendererSequences: sequences,
        workerCuts: [],
      });
      const ackedDoc = acknowledgement?.docGuid ?? null;
      if (ackedDoc !== null && acknowledgement?.publishedSeq === undefined)
        unpositionedAcks.set(docKey, { docGuid: ackedDoc, binding });
      sources.onBodyCutCoverage?.({
        docKey,
        binding,
        sequences,
        ...(acknowledgement === null ? {} : { acknowledgement }),
      });
    }
  }

  function retainUnsavedCut(
    docKey: string,
    sequence: number,
    acknowledgement: BodyCutAcknowledgement | null,
    { binding, proof }: RendererCutCoverage,
  ): void {
    const docGuid = acknowledgement?.docGuid ?? null;
    const offered = offeredBytes(proof);
    if (docGuid === null || binding === undefined || offered === null) return;
    const cuts = unsavedCuts.get(docKey) ?? new Map<number, UnsavedCut>();
    cuts.set(sequence, { docGuid, binding, offered });
    unsavedCuts.set(docKey, cuts);
  }

  /**
   * The `docAck` or whole copy as the lane that delivered it: its document,
   * the room's current attachment, and the position it named, if any. Null
   * when the room states no attachment.
   */
  function docAckOf(
    artifactRoomId: string,
    docGuid: string | null,
    publishedSeq: number | undefined,
  ): BodyCutAcknowledgement | null {
    const attachment = attachmentByRoom.get(artifactRoomId);
    if (attachment === undefined) return null;
    return {
      docGuid,
      attachment,
      ...(publishedSeq === undefined ? {} : { publishedSeq }),
    };
  }

  function trackRendererCuts(
    entry: ArtifactBodyReplicaEntry,
    binding: WriteBinding | undefined,
    sequences: readonly number[],
    proof: RendererCutProof,
  ): void {
    if (binding === undefined) return;
    const cut = { binding, proof };
    for (const sequence of sequences) {
      if (entry.rendererCutCoverage.get(sequence)?.workerSource === undefined)
        entry.rendererCutCoverage.set(sequence, cut);
    }
  }

  // Applying the admission can send synchronously, before its cut proof is
  // registered. Finish that same write's receipt once its owner is known.
  function finishBatchAdmission(
    entry: ArtifactBodyReplicaEntry,
    previous: SentBodyBatch | null,
    sequences: readonly number[],
  ): void {
    const receipt = entry.inFlightUpdate;
    if (receipt === null || receipt === previous) return;
    for (const sequence of sequences) {
      const cut = entry.rendererCutCoverage.get(sequence);
      if (cut !== undefined) receipt.cuts.set(sequence, cut);
    }
  }

  function workerEditBasis(entry: ArtifactBodyReplicaEntry): RendererBodyBasis {
    const previous = entry.rendererCutCoverage.get(
      entry.lastLocalSequence,
    )?.workerSource;
    if (
      previous !== undefined &&
      previous.snapshot !== null &&
      Y.equalSnapshots(previous.snapshot, Y.snapshot(entry.doc))
    )
      return previous.after;
    return { update: Y.encodeStateAsUpdate(entry.doc), previous: null };
  }

  function workerEditId(
    entry: ArtifactBodyReplicaEntry,
    sequence: number,
  ): CutId {
    return `${entry.lineageId}:worker:${sequence}`;
  }

  function retainWorkerEdit(
    entry: ArtifactBodyReplicaEntry,
    edit: {
      docGuid: string;
      sequence: number;
      binding: WriteBinding | undefined;
      archived?: true;
    },
    before: RendererBodyBasis,
    update: Uint8Array,
  ): number {
    const { docGuid, sequence, binding } = edit;
    if (entry.rendererCutCoverage.has(sequence)) return 0;
    entry.lastLocalSequence = Math.max(entry.lastLocalSequence, sequence);
    entry.rendererCutCoverage.set(sequence, {
      binding,
      proof: { kind: "ordinary", offered: readBodyBatchProof(update) },
      workerSource: {
        cutId: workerEditId(entry, sequence),
        docGuid,
        attachment: entry.sourceAttachment,
        sequence,
        before,
        after: { update, previous: before },
        snapshot: edit.archived === true ? null : Y.snapshot(entry.doc),
      },
    });
    return (
      update.byteLength +
      (before.previous === null ? before.update.byteLength : 0)
    );
  }

  function includedReplayCuts(
    room: string,
    entry: ArtifactBodyReplicaEntry,
  ): ReadonlySet<CutId> {
    const ids = new Set<CutId>();
    for (const replay of pendingByRoom.get(room)?.values() ?? []) {
      if (replay.lineage !== entry.lineageId) continue;
      for (const { cutId } of replay.uses) ids.add(cutId);
    }
    return ids;
  }

  function* archiveCuts(room: string, sourceDocGuid: string | null) {
    for (const archive of replacedBodies.get(room)?.values() ?? []) {
      if (sourceDocGuid !== null && archive.docGuid !== sourceDocGuid) continue;
      for (const {
        workerSource,
      } of archive.entry.rendererCutCoverage.values()) {
        if (workerSource !== undefined) yield workerSource;
      }
      // A refused edit from a cutless client can still need its clean attachment.
      if (!hasArchivedWork(archive) && leaseCountOf(room) > 0) yield archive;
    }
  }

  function encodeArchiveCut(cut: WorkerBodyEdit | ArchivedBody): OwedSource {
    if ("sequence" in cut) return workerEditSource(cut);
    const bytes = Y.encodeStateAsUpdate(cut.entry.doc);
    return {
      sourceDocGuid: cut.docGuid,
      includedLocalSequence: cut.throughLocalSequence,
      cutId: cut.cutId,
      ...(cut.entry.sourceAttachment === null
        ? {}
        : { sourceAttachment: cut.entry.sourceAttachment }),
      baseUpdate: bytes,
      localUpdate: bytes,
    };
  }

  function* unofferedArchiveSources(
    room: string,
    sourceDocGuid: string | null,
  ) {
    const target = replicas.get(room);
    const included =
      target === undefined ? undefined : includedReplayCuts(room, target);
    for (const cut of archiveCuts(room, sourceDocGuid)) {
      if (!included?.has(cut.cutId)) yield encodeArchiveCut(cut);
    }
  }

  function validReplayCutUses(
    artifactRoomId: string,
    target: ArtifactBodyReplicaEntry,
    uses: readonly CutUse[],
  ): boolean {
    if (uses.length === 0) return true;
    const included = includedReplayCuts(artifactRoomId, target);
    let next = 0;
    for (const source of archiveCuts(artifactRoomId, null)) {
      const use = uses.at(next);
      if (use?.cutId !== source.cutId) continue;
      const sequence =
        "sequence" in source ? source.sequence : source.throughLocalSequence;
      if (included.has(use.cutId) || use.throughLocalSequence !== sequence)
        return false;
      next++;
    }
    return next === uses.length;
  }

  function applyNamedLocalUpdate(
    entry: ArtifactBodyReplicaEntry,
    update: Uint8Array,
  ): BodyOwnership {
    if (!canApplyCompleteBodyUpdate(entry.doc, update)) return "refused";

    const previousRevision = entry.localWriteRevision;
    Y.applyUpdate(entry.doc, update, BIN_AWARENESS_RELAYED_LOCAL_ORIGIN);
    if (entry.localWriteRevision !== previousRevision) return "worker-owned";

    // An identical retry may already be admitted or covered.
    if (
      entry.coveredDoc !== null &&
      snapshotContainsBodyUpdate(Y.snapshot(entry.coveredDoc), update)
    ) {
      return "authority-covered";
    }
    return hasLocalWork(entry) &&
      snapshotContainsBodyUpdate(Y.snapshot(entry.doc), update)
      ? "worker-owned"
      : "refused";
  }

  function validateReplayEvidence(completion: ReplayCompletion): void {
    for (const tail of completion.rendererUpdates ?? []) {
      Y.decodeUpdate(tail.update);
      if (tail.basisUpdate !== undefined) Y.decodeUpdate(tail.basisUpdate);
    }
    const { placement } = completion;
    if (
      placement.kind === "write" &&
      placement.carriedUpdate !== null &&
      placement.carriedUpdate !== undefined
    ) {
      Y.decodeUpdate(placement.carriedUpdate);
    }
  }

  function replayCoverage(
    completion: ReplayCompletion,
    update: Uint8Array,
  ): ReplayCoverage {
    return completion.placement.kind === "write"
      ? { kind: "update", update }
      : {
          kind: "snapshot",
          snapshot: Y.decodeSnapshot(completion.placement.comparedViewSnapshot),
        };
  }

  function admissionForReplayCoverage(
    entry: ArtifactBodyReplicaEntry,
    coverage: ReplayCoverage,
  ): BodyOwnership {
    if (
      entry.coveredDoc !== null &&
      hasReplayCoverage(Y.snapshot(entry.coveredDoc), coverage)
    ) {
      return "authority-covered";
    }
    return hasLocalWork(entry) &&
      hasReplayCoverage(Y.snapshot(entry.doc), coverage)
      ? "worker-owned"
      : "refused";
  }

  /**
   * Encode the room's currently-known REMOTE peers as a single awareness
   * update, for replay after a demote. Our own clients are excluded: the editor
   * sets its own state when it rebinds, and replaying a stale copy of it would
   * fight that.
   *
   * "Our own" is BOTH identities - this tier's and the relayed main-thread one.
   * The rationale above is what makes the second one belong here: the editor
   * that rebinds IS the relayed client, so replaying its stale state is the
   * exact fight this exclusion exists to avoid, just under the id the editor
   * now uses.
   */
  function encodePeerAwareness(entry: ArtifactBodyReplicaEntry): Uint8Array[] {
    const remote = Array.from(entry.awareness.getStates().keys()).filter(
      (clientId) => !isOwnAwarenessClient(entry, clientId),
    );
    if (remote.length === 0) return [];
    return [encodeAwarenessUpdate(entry.awareness, remote)];
  }

  /**
   * Compact a cold room's buffered frames into a single garbage-collected
   * update.
   *
   * `Y.mergeUpdates` alone concatenates history losslessly, keeping the CONTENT
   * of every deleted item. Replaying into a throwaway doc and re-encoding runs
   * Yjs's GC, which drops that deleted content. Measured against this repo's
   * yjs on the workload this targets (an agent rewriting a body repeatedly):
   * 85.9 KB -> 7.5 KB at 40 rewrites, 657 KB -> 48.8 KB at 300 - a 6-13x
   * reduction that widens with edit count.
   *
   * What it does NOT do, and must not be described as doing: it does not reset
   * client clocks or discard the struct skeleton. Struct COUNT is unchanged by
   * compaction (measured identical either way), so the encoding still grows with
   * edit history, just far more slowly, and re-materializing a long-rewritten
   * room rebuilds the same number of structs. The win here is that a cold room
   * holds bytes instead of a live doc full of `Item` objects; bounding the
   * struct skeleton itself would need a document rewrite, which would break
   * synchronization with the host.
   *
   * The temporary doc is destroyed immediately; only the bytes are retained.
   */
  function compactColdBytes(updates: Uint8Array[]): Uint8Array {
    const scratch = new Y.Doc();
    try {
      Y.applyUpdate(scratch, Y.mergeUpdates(updates));
      return Y.encodeStateAsUpdate(scratch);
    } finally {
      scratch.destroy();
    }
  }

  function pushColdUpdate(
    entry: ColdArtifactRoomEntry,
    update: Uint8Array,
  ): void {
    entry.updates.push(update);
    entry.bytes += update.byteLength;
    entry.bytesSinceCollapse += update.byteLength;
    if (entry.updates.length < 2) return;
    // Measured against bytes appended SINCE the last collapse, never against
    // the total: a compacted buffer can exceed the threshold by itself, and a
    // total-size trigger would then re-compact on every single inbound frame.
    if (
      entry.bytesSinceCollapse <= COLD_ROOM_COLLAPSE_BYTES &&
      entry.updates.length <= COLD_ROOM_COLLAPSE_ENTRIES
    ) {
      return;
    }
    const compacted = compactColdBytes(entry.updates);
    entry.updates.length = 0;
    entry.updates.push(compacted);
    entry.bytes = compacted.byteLength;
    entry.bytesSinceCollapse = 0;
  }

  function recordColdBytes(
    artifactRoomId: string,
    update: Uint8Array,
    hostStateVectorBase64: string | null,
  ): void {
    const existing = cold.get(artifactRoomId);
    if (existing === undefined) {
      cold.set(artifactRoomId, {
        updates: [update],
        bytes: update.byteLength,
        bytesSinceCollapse: 0,
        latestHostStateVectorBase64: hostStateVectorBase64,
        awarenessFrames: [],
      });
      notifyCold(artifactRoomId, update.byteLength);
      return;
    }
    pushColdUpdate(existing, update);
    if (hostStateVectorBase64 !== null) {
      existing.latestHostStateVectorBase64 = hostStateVectorBase64;
    }
    notifyCold(artifactRoomId, existing.bytes);
  }

  function recordColdAwareness(
    artifactRoomId: string,
    awarenessBytes: Uint8Array,
  ): void {
    const entry = cold.get(artifactRoomId);
    // Only rooms the host has actually snapshotted are worth holding presence
    // for - a room awaiting its seed cannot be materialized, so there is
    // nothing to replay into.
    if (entry === undefined) return;
    entry.awarenessFrames.push(awarenessBytes);
    while (entry.awarenessFrames.length > COLD_ROOM_AWARENESS_FRAMES) {
      entry.awarenessFrames.shift();
    }
  }

  function touch(artifactRoomId: string): void {
    touchSeq.set(artifactRoomId, touchCounter.next());
  }

  function cancelCooldown(artifactRoomId: string): void {
    const timer = cooldownTimers.get(artifactRoomId);
    if (timer === undefined) return;
    timer.cancel();
    cooldownTimers.delete(artifactRoomId);
  }

  /**
   * Encode a materialized room back down to update bytes and drop its doc.
   * Returns false when the room is pinned or was not hot to begin with.
   */
  function coolReplica(artifactRoomId: string): boolean {
    const entry = replicas.get(artifactRoomId);
    if (entry === undefined) return false;
    if (isPinned(artifactRoomId)) return false;
    // Encode the whole replica, not just the frames we happened to receive:
    // the doc is the merge of the host snapshot plus every update since, and
    // its state-as-update is the smallest lossless representation of that.
    const encoded = Y.encodeStateAsUpdate(entry.doc);
    const latestHostStateVectorBase64 = entry.latestHostStateVectorBase64;
    // Peers read BEFORE the teardown. Equivalent to reading them after it -
    // `Awareness.destroy()` clears only the LOCAL client's state, and the local
    // client is filtered out here anyway - but the equivalence rests on a
    // detail of y-protocols rather than on anything this file states, so the
    // order that does not need the argument is the one to keep.
    const awarenessFrames = encodePeerAwareness(entry);
    destroyReplica(artifactRoomId, false);
    cold.set(artifactRoomId, {
      updates: [encoded],
      bytes: encoded.byteLength,
      bytesSinceCollapse: 0,
      latestHostStateVectorBase64,
      // Carry the peers this replica currently knows about across the demote,
      // so cooling a room does not blank presence when it comes back.
      awarenessFrames,
    });
    unchargeHot(artifactRoomId);
    notifyCold(artifactRoomId, encoded.byteLength);
    return true;
  }

  /**
   * Arm the linger timer for a room nothing is holding. No-op while a lease or
   * local divergence pins the room, and re-armable: the pinned case is re-tested
   * when the next frame lands, so a room that finishes syncing after its editor
   * closed still cools rather than staying hot forever.
   */
  function scheduleCooldown(artifactRoomId: string): void {
    if (isDisposed() || tierDisposed) return;
    if (isPinned(artifactRoomId)) return;
    if (!replicas.has(artifactRoomId)) return;
    if (cooldownTimers.has(artifactRoomId)) return;
    const timer = environment.scheduler.schedule(
      ARTIFACT_BODY_LEASE_POLICY.cooldownMs,
      () => {
        cooldownTimers.delete(artifactRoomId);
        if (isDisposed() || tierDisposed) return;
        coolReplica(artifactRoomId);
      },
    );
    cooldownTimers.set(artifactRoomId, timer);
  }

  function enforceHotCap(): void {
    while (replicas.size > ARTIFACT_BODY_LEASE_POLICY.maxMaterialized) {
      let victim: string | null = null;
      let victimSeq = Number.POSITIVE_INFINITY;
      for (const id of replicas.keys()) {
        if (isPinned(id)) continue;
        const seq = touchSeq.get(id) ?? 0;
        if (seq < victimSeq) {
          victimSeq = seq;
          victim = id;
        }
      }
      if (victim === null) return;
      cancelCooldown(victim);
      if (!coolReplica(victim)) return;
    }
  }

  /**
   * Re-arm the linger after materializing, in case nothing pinned the room.
   *
   * `scheduleCooldown` no-ops while the room is pinned, and `acquire`
   * increments its count BEFORE materializing, so this is inert on the lease
   * path - which is the only caller today. It stays as the guarantee for any
   * future one: a materialization cancels the pending cooldown, so a caller
   * that does not pin the room would otherwise strand a live `Y.Doc` for the
   * rest of the session.
   */
  function armCooldownForUnleasedMaterialization(artifactRoomId: string): void {
    scheduleCooldown(artifactRoomId);
  }

  /**
   * Bring a room back up to a live `Y.Doc`, or return `null` when the room has
   * no content to bring up.
   *
   * Returning `null` is load-bearing, and is what produces an
   * `"awaiting-seed"` grant rather than a failure. `artifactRoomState`
   * reports `ready` on first observation and on every recovery transition,
   * independently of `artifactRoomSnapshot`, so there is a window where the room
   * is `ready` with no bytes anywhere. Fabricating an empty `Y.Doc` there would
   * make `getArtifactFragment` hand back a live-but-EMPTY fragment where it used
   * to return `null` - which reads as a real, empty body: export would skip its
   * "still loading" guard and write an empty file, and an editor would bind to a
   * blank document. An empty room and an unseeded room must stay
   * distinguishable.
   */
  function materialize(
    artifactRoomId: string,
  ): ArtifactBodyReplicaEntry | null {
    touch(artifactRoomId);
    cancelCooldown(artifactRoomId);
    const hot = replicas.get(artifactRoomId);
    if (hot !== undefined) {
      armCooldownForUnleasedMaterialization(artifactRoomId);
      return hot;
    }
    const coldEntry = cold.get(artifactRoomId);
    if (coldEntry === undefined) return null;
    const entry = getOrCreateReplica(artifactRoomId);
    cold.delete(artifactRoomId);
    // `BIN_STREAM_ORIGIN` so the replay does not read as a local edit and get
    // echoed back to the host as an outbound update.
    applyAuthorityUpdate(
      artifactRoomId,
      entry,
      Y.mergeUpdates(coldEntry.updates),
      "full",
    );
    entry.latestHostStateVectorBase64 = coldEntry.latestHostStateVectorBase64;
    // Replay presence that arrived while the room was cold, so a peer already
    // in the body is visible immediately rather than after their next renewal.
    // `BIN_AWARENESS_REMOTE_ORIGIN` keeps these from echoing back to the host.
    for (const frame of coldEntry.awarenessFrames) {
      applyAwarenessUpdate(entry.awareness, frame, BIN_AWARENESS_REMOTE_ORIGIN);
    }
    notifyHot(artifactRoomId, measureReplicaBytes(entry));
    notifyCold(artifactRoomId, 0);
    enforceHotCap();
    armCooldownForUnleasedMaterialization(artifactRoomId);
    return entry;
  }

  function grantLease(artifactRoomId: string): LeaseHandle {
    let released = false;
    return {
      resourceId: artifactRoomId,
      /**
       * Released individually, OR by the registry going terminal.
       *
       * Consulting `tierDisposed` rather than having `dispose()` walk a list of
       * live handles: the contract is that every held lease reads as released
       * the moment the registry is disposed, and a handle that answers from the
       * registry's own terminal state cannot be missed by bookkeeping. There is
       * no set of outstanding handles to keep in step, so there is nothing to
       * forget to add to it.
       */
      isReleased: () => released || tierDisposed,
      release(): void {
        // A release after dispose is a no-op, not a decrement. The demand map
        // was cleared wholesale, so decrementing would re-enter a key for a
        // dead registry and arm a cooldown against timers that are gone.
        if (released || tierDisposed) return;
        released = true;
        const remaining = (leases.get(artifactRoomId) ?? 1) - 1;
        if (remaining > 0) {
          leases.set(artifactRoomId, remaining);
          return;
        }
        leases.delete(artifactRoomId);
        const archives = replacedBodies.get(artifactRoomId);
        if (archives !== undefined) {
          for (const [cutId, source] of archives) {
            if (
              !hasArchivedWork(source) &&
              source.entry.carryAdmission === null
            )
              removeReplaySource(artifactRoomId, cutId);
          }
        }
        scheduleCooldown(artifactRoomId);
      },
    };
  }

  function acquireSync(
    artifactRoomId: string,
  ): LeaseGrant<ArtifactBodyReplicaEntry> {
    if (tierDisposed || isDisposed()) {
      // The only arm with no lease, because it is the only one that registered
      // no demand.
      return { kind: "unavailable", reason: "tier-disposed" };
    }
    // Demand BEFORE materialisation, so a concurrent release cannot cool the
    // room while it is being brought up - and so a snapshot arriving for a room
    // with no bytes yet sees the demand and materialises it hot.
    leases.set(artifactRoomId, (leases.get(artifactRoomId) ?? 0) + 1);
    const resource = materialize(artifactRoomId);
    const lease = grantLease(artifactRoomId);
    if (resource === null) {
      // Ready, but nothing to bring up yet. The holder releases this exactly as
      // it would a granted one, and the next snapshot materialises the room
      // under the demand already counted here.
      return { kind: "awaiting-seed", lease };
    }
    return { kind: "granted", lease, resource };
  }

  // Keep one identifiable ack slot while batching all work behind it.
  // Deletion-only writes can have equal vectors, so a vector by itself can't
  // distinguish their acknowledgements.
  function flushNamedRoomUpdates(
    artifactRoomId: string,
    entry: ArtifactBodyReplicaEntry,
  ): void {
    // The edits of a carry that is going in go out once the last is queued.
    if (entry.inFlightUpdate !== null || entry === carryGoingInto) return;
    const reconcile = entry.pendingReconcileUpdate;
    const pending = takePendingRoomUpdates(entry);
    if (reconcile !== null) pending.unshift(reconcile);
    if (pending.length === 0) return;
    entry.pendingReconcileUpdate = null;
    // One write of at most the limit goes out; what does not join it waits
    // behind it in its order, for the answer to this one.
    const { count, bytes: batch } = joinedWrite(pending, 0);
    const rest = pending.slice(count);
    for (const update of rest) pushPendingRoomUpdate(entry, update);
    // What is stated of placed edits goes with the write that holds the last
    // of them. Said earlier, it would stand on the server for edits that a
    // refused later write never brought. A write before that one states what
    // the edits gone so far place, where the carry said it: saved without, a
    // document rebuilt from that write would not show them as placed.
    const stated = entry.placing;
    const waits = stated !== null && holdPartOf(rest, stated.update);
    const step = waits ? stepGoneBefore(stated, rest) : null;
    // A partial write cannot carry the statement for the full deletion.
    // Refuse it locally before any part leaves this computer.
    if (waits && stated.placed.required) {
      entry.placing = {
        ...stated,
        placed: {
          ...stated.placed,
          required: { ...stated.placed.required, stamp: "" },
        },
      };
    } else if (waits) entry.placing = step;
    // Retain ownership across an offered send: the transport can transfer
    // its copy even when the body attachment has stopped being writable.
    const outcome = sendRoomUpdate(entry, artifactRoomId, batch.slice());
    if (waits) entry.placing = placingAfterStep(stated, step, entry.placing);
    if (outcome.kind !== "sent") {
      clearPendingRoomUpdates(entry);
      entry.pendingReconcileUpdate = reconcile;
      for (const update of pending.slice(reconcile === null ? 0 : 1)) {
        pushPendingRoomUpdate(entry, update);
      }
    }
  }

  function flushPending(artifactRoomId: string): void {
    const entry = replicas.get(artifactRoomId);
    if (entry === undefined) return;
    if (session.transportStatus() !== "open") return;
    if (!session.hasFreshRootSnapshotForOpenCycle()) return;
    const role = session.permissionRole();
    if (!isWritablePermissionRole(role)) {
      fenceRevokedReceipt(artifactRoomId, entry);
      clearPendingRoomUpdates(entry);
      entry.pendingReconcileUpdate = null;
      entry.inFlightUpdate = null;
      entry.placing = null;
      entry.outgoingBasis = null;
      entry.dirtyWatermarkStateVectorBase64 = null;
      publishOffered(artifactRoomId);
      onDivergenceChanged();
      // Dropping the dirty state just removed this room's last non-lease pin.
      // Nothing else will re-arm the timer for it, so an unleased room would
      // otherwise stay materialized for the rest of the session.
      scheduleCooldown(artifactRoomId);
      return;
    }
    if (!session.canSendBodyWrites()) return;
    if (docGuidByRoom.has(artifactRoomId)) {
      flushNamedRoomUpdates(artifactRoomId, entry);
      scheduleCooldown(artifactRoomId);
      return;
    }
    // Flush the snapshot-derived reconcile first (if any). It already subsumes
    // every queued local edit captured before the snapshot merge, so a
    // successful send lets us drop the queue without double-shipping bytes. The
    // queue still drains afterwards to cover edits produced AFTER the snapshot
    // but before reopen.
    const reconcile = entry.pendingReconcileUpdate;
    if (reconcile !== null) {
      entry.pendingReconcileUpdate = null;
      const outcome = sendRoomUpdate(entry, artifactRoomId, reconcile);
      // Put it back. The gates above are EPIC-level - transport open, fresh
      // root snapshot, writable role - and on the lane arm they can all hold
      // while this body's own lane is still unseeded. Dropping the reconcile
      // on that refusal discards a merge that subsumes every edit made before
      // the snapshot, which is the largest thing this queue ever carries.
      if (outcome.kind !== "sent") {
        entry.pendingReconcileUpdate = reconcile;
        scheduleCooldown(artifactRoomId);
        return;
      }
    }
    if (entry.pendingUpdates.length === 0) {
      // The reconcile above may have been the last pin.
      scheduleCooldown(artifactRoomId);
      return;
    }
    const pending = takePendingRoomUpdates(entry);
    for (let index = 0; index < pending.length; index += 1) {
      const update = pending[index];
      const outcome = sendRoomUpdate(entry, artifactRoomId, update);
      if (outcome.kind === "sent") continue;
      // Re-queue this one AND everything after it, in order, then stop. A
      // per-update skip would reorder a user's edits past a refusal, and Yjs
      // updates are only order-insensitive once they have all ARRIVED - a
      // partial flush that drops the middle is not a reordering, it is a loss.
      for (let rest = index; rest < pending.length; rest += 1) {
        pushPendingRoomUpdate(entry, pending[rest]);
      }
      scheduleCooldown(artifactRoomId);
      return;
    }
    // Everything queued is now in flight; if no lease holds this room it is
    // free to cool again.
    scheduleCooldown(artifactRoomId);
  }

  function flushAllPending(): void {
    for (const id of Array.from(replicas.keys())) {
      flushPending(id);
    }
  }

  return {
    acquire(
      artifactRoomId: string,
    ): Promise<LeaseGrant<ArtifactBodyReplicaEntry>> {
      return Promise.resolve(acquireSync(artifactRoomId));
    },

    acquireSync,

    peek: (artifactRoomId) => replicas.get(artifactRoomId) ?? null,
    leaseCount: leaseCountOf,
    materializedIds: () => Array.from(replicas.keys()),

    demoteIdle(): void {
      for (const id of Array.from(replicas.keys())) {
        cancelCooldown(id);
        coolReplica(id);
      }
    },

    demoteColdestUnpinned(overBytes: number): HotDocEvictionOutcome {
      let remaining = overBytes;
      let reclaimed = 0;
      while (remaining > 0) {
        let victim: string | null = null;
        let victimSeq = Number.POSITIVE_INFINITY;
        for (const id of replicas.keys()) {
          if (isPinned(id)) continue;
          const seq = touchSeq.get(id) ?? 0;
          if (seq < victimSeq) {
            victimSeq = seq;
            victim = id;
          }
        }
        if (victim === null) break;
        // Settled + provisional: `accountant.release` drops the whole
        // HolderCharge, and `hotBytesSinceSettle` is lockstep with
        // `chargeProvisional`. Read BEFORE `coolReplica` destroys the entry.
        const charged = hotHolderBytes(victim);
        cancelCooldown(victim);
        if (!coolReplica(victim)) break;
        reclaimed += charged;
        remaining -= charged;
      }
      let leasedBytes = 0;
      for (const id of replicas.keys()) {
        if (!isPinned(id)) continue;
        leasedBytes += hotHolderBytes(id);
      }
      return {
        reclaimedBytes: reclaimed,
        // ZERO, and it must stay zero: this tier does the demotion before it
        // returns, so everything it accepted is already in `reclaimedBytes`.
        // Deferral exists only across the worker boundary.
        deferredBytes: 0,
        protectedBytesByKind:
          leasedBytes > 0 ? [{ kind: "leased", bytes: leasedBytes }] : [],
      };
    },

    divergentRoomIds,
    hasDivergence: () => divergentRoomIds()?.length !== 0,

    holdsBody,
    holdsBodyWork,

    holdsNamedBody() {
      for (const key of docGuidByRoom.keys()) {
        if (holdsBody(key)) return true;
      }
      for (const key of replacedBodies.keys()) {
        if (!docGuidByRoom.has(key) && holdsBody(key)) return true;
      }
      return false;
    },

    replacesHeldBody(artifactRoomId, incomingGuid) {
      return (
        holdsBody(artifactRoomId) &&
        seedReplacesHeldDoc(artifactRoomId, incomingGuid)
      );
    },

    encodeCoveredBody(artifactRoomId) {
      const covered = replicas.get(artifactRoomId)?.coveredDoc ?? null;
      return covered === null ? null : Y.encodeStateAsUpdate(covered);
    },

    statedDocGuid(artifactRoomId) {
      return docGuidByRoom.get(artifactRoomId) ?? null;
    },

    statedAttachment(artifactRoomId) {
      return attachmentByRoom.get(artifactRoomId) ?? null;
    },

    noteOfferedAttachment(artifactRoomId, attachment) {
      const entry = replicas.get(artifactRoomId);
      if (
        entry !== undefined &&
        attachmentByRoom.get(artifactRoomId) === attachment
      ) {
        entry.sourceAttachment = attachment;
      }
    },

    noteRefusedReadOnlyEdit(artifactRoomId, attachment) {
      const entry = replicas.get(artifactRoomId);
      if (entry?.sourceAttachment === attachment) {
        rememberOutgoingBasis(entry);
        entry.needsReadOnlyEditBasis = true;
      }
    },

    writeEpoch: () => writeEpoch,

    readReplaySource(room, sourceDocGuid) {
      return unofferedArchiveSources(room, sourceDocGuid).next().value ?? null;
    },

    readOwedSources(room) {
      return [...unofferedArchiveSources(room, null)];
    },

    admitLocalEdit(
      artifactRoomId,
      { docGuid, attachment, update, localSequence, binding, rendererOwned },
    ) {
      const target = writableReplayTarget(artifactRoomId, docGuid);
      // Fresh transport can suspend the attachment while keeping its live
      // lineage. Its displayed editor may still queue that exact local edit.
      const lineage =
        attachmentByRoom.get(artifactRoomId) ?? target?.sourceAttachment;
      if (target === undefined || lineage !== attachment) return "refused";
      const workerBasis =
        rendererOwned === true ? null : workerEditBasis(target);
      const previousBatch = target.inFlightUpdate;
      let offered = update;
      const remember = (produced: Uint8Array): void => {
        offered = produced;
      };
      target.doc.on("update", remember);
      let result: BodyOwnership;
      try {
        result = applyNamedLocalUpdate(target, update);
      } finally {
        target.doc.off("update", remember);
      }
      if (result !== "refused") {
        target.lastLocalSequence = Math.max(
          target.lastLocalSequence,
          localSequence,
        );
      }
      if (result === "worker-owned" && workerBasis !== null) {
        noteHotGrowth(
          artifactRoomId,
          retainWorkerEdit(
            target,
            { docGuid: docGuid, sequence: localSequence, binding: binding },
            workerBasis,
            offered,
          ),
        );
      } else if (result === "worker-owned") {
        trackRendererCuts(target, binding, [localSequence], {
          kind: "ordinary",
          offered: readBodyBatchProof(offered),
        });
      }
      finishBatchAdmission(target, previousBatch, [localSequence]);
      return result;
    },

    admitReplay(artifactRoomId, completion, update, binding) {
      const { docGuid, attachment } = completion.target;
      if (attachmentByRoom.get(artifactRoomId) !== attachment) return "refused";
      const target = writableReplayTarget(artifactRoomId, docGuid);
      if (
        target === undefined ||
        !validReplayCutUses(artifactRoomId, target, completion.sources)
      ) {
        return "refused";
      }
      validateReplayEvidence(completion);
      const installTails = prepareRendererTails(
        artifactRoomId,
        completion,
        binding,
      );
      if (installTails === null) return "refused";
      const previousBatch = target.inFlightUpdate;
      const coverage = replayCoverage(completion, update);
      const unsentPlacing = target.placing;
      notePlacing(target, completion.placed, update, []);
      const result =
        coverage.kind === "update"
          ? applyNamedLocalUpdate(target, coverage.update)
          : admissionForReplayCoverage(target, coverage);
      if (result === "refused") {
        target.placing = unsentPlacing;
        return result;
      }
      if (result === "authority-covered") {
        if (binding !== undefined) {
          settleSourceOwners({
            artifactId: artifactRoomId,
            binding,
            rendererSequences: completion.rendererSequences,
            workerCuts: [],
          });
          if (completion.sources.length > 0)
            sources.onBodyCutCoverage?.({
              docKey: artifactRoomId,
              binding,
              sequences: [],
              archives: completion.sources,
            });
        }
        coverReplaySources(artifactRoomId, completion.sources);
        onDivergenceChanged();
        return result;
      }
      if (completion.sources.length > 0) {
        const uses = installTails();
        if (completion.placement.kind === "write") {
          const carried = completion.placement.carriedUpdate;
          if (carried !== null) recordCarryPlacement(target, carried ?? update);
        }
        enqueueReplay(artifactRoomId, completion.id, {
          binding,
          docGuid,
          lineage: target.lineageId,
          uses,
          coverage,
        });
        coverAcknowledgedReplays(artifactRoomId, target);
      }
      const archivedSequences = new Set(
        completion.rendererUpdates?.flatMap(({ sequences }) => sequences),
      );
      trackRendererCuts(
        target,
        binding,
        completion.rendererSequences.filter(
          (sequence) => !archivedSequences.has(sequence),
        ),
        { coverage, kind: "replay" },
      );
      finishBatchAdmission(target, previousBatch, completion.rendererSequences);
      return result;
    },

    cancelCarryWaiters(artifactRoomId) {
      if (artifactRoomId === undefined) {
        for (const entry of replicas.values()) cancelCarryWaiters(entry);
      } else {
        const entry = replicas.get(artifactRoomId);
        if (entry !== undefined) cancelCarryWaiters(entry);
      }
    },

    cancelCarryAvailability(artifactRoomId) {
      const entry = replicas.get(artifactRoomId);
      if (entry !== undefined) finishPendingCarrySeed(entry, false);
    },

    revokeCarryAdmissions(artifactRoomId) {
      const live = replicas.get(artifactRoomId);
      if (live !== undefined) finishPendingCarrySeed(live, false);
      if (live !== undefined && live.carryAdmission !== null) {
        live.carryAdmission = null;
        scheduleCooldown(artifactRoomId);
      }
      const leased = leaseCountOf(artifactRoomId) > 0;
      for (const archive of replacedBodies.get(artifactRoomId)?.values() ??
        []) {
        if (archive.entry.carryAdmission === null) continue;
        archive.entry.carryAdmission = null;
        if (!leased && !hasArchivedWork(archive)) {
          removeReplaySource(artifactRoomId, archive.cutId);
        }
      }
    },

    settleCarryOwners(input) {
      settleSourceOwners(input);
      onDivergenceChanged();
    },

    readCarryManifest({ artifactId: requestedArtifactId }) {
      const bodies: ArtifactBodyCarryManifest["bodies"][number][] = [];
      let complete = true;
      const admissions = new Map<string, Map<string, Set<number>>>();
      function collect(
        artifactId: string,
        entry: ArtifactBodyReplicaEntry,
      ): void {
        if (
          requestedArtifactId !== undefined &&
          artifactId !== requestedArtifactId
        )
          return;
        for (const [
          sequence,
          { binding, workerSource },
        ] of entry.rendererCutCoverage) {
          if (workerSource !== undefined) {
            bodies.push({
              artifactId,
              cutId: workerSource.cutId,
              source: workerEditSource(workerSource),
            });
          } else if (binding !== undefined) {
            const byBinding =
              admissions.get(artifactId) ?? new Map<string, Set<number>>();
            const sequences = byBinding.get(binding) ?? new Set<number>();
            sequences.add(sequence);
            byBinding.set(binding, sequences);
            admissions.set(artifactId, byBinding);
          }
        }
        if (
          hasLocalWork(entry) &&
          !docGuidByRoom.has(artifactId) &&
          entry.coveredDoc === null
        )
          complete = false;
      }
      for (const [artifactId, archives] of replacedBodies)
        for (const archive of archives.values())
          collect(artifactId, archive.entry);
      for (const [artifactId, entry] of replicas) collect(artifactId, entry);
      const admittedCuts = [...admissions].flatMap(([artifactId, bindings]) =>
        [...bindings].map(([binding, sequences]) => ({
          artifactId,
          binding,
          sequences: [...sequences],
        })),
      );
      return { bodies, complete, admittedCuts };
    },

    acceptExternalCarry(input, isCurrentAttachment) {
      const { artifactId, docGuid, admission } = input;
      if (admission === "read")
        return Promise.resolve(
          isCurrentAttachment() &&
            servedCoveredSeedMatches(artifactId, docGuid, input.seedSnapshot),
        );
      const target = isCurrentAttachment()
        ? writableReplayTarget(artifactId, docGuid)
        : undefined;
      const isCurrent = () =>
        target !== undefined &&
        isCurrentAttachment() &&
        writableReplayTarget(artifactId, docGuid) === target;
      if (admission === "prepare") {
        if (target === undefined) return Promise.resolve(false);
        finishPendingCarrySeed(target, false);
        if (reserveCarryAdmission(target, input, undefined))
          return Promise.resolve(true);
        return waitForCoveredCarrySeed(target, input, isCurrent);
      }
      const { update, seedSnapshot } = input;
      if (admission === "commit" || admission === "cancel") {
        const completed = settleCarryAdmission(input, target, isCurrent);
        if (completed !== undefined) return Promise.resolve(completed);
      }
      if (target === undefined) return Promise.resolve(false);
      if (update === null) {
        if (coveredSeedMatches(target, seedSnapshot))
          return Promise.resolve(true);
        if (admission === "commit") return Promise.resolve(false);
        return waitForCoveredCarrySeed(target, input, isCurrent);
      }
      return settleCarryUpdate(artifactId, target, update, input);
    },

    settleReplay(artifactRoomId, settlement) {
      const { sourceDocGuid, targetDocGuid, throughLocalSequence, update } =
        settlement;
      const target = writableReplayTarget(artifactRoomId, targetDocGuid);
      const source = unofferedArchiveSources(
        artifactRoomId,
        sourceDocGuid,
      ).next().value;
      if (
        target === undefined ||
        source === undefined ||
        (source.workerUpdate === undefined
          ? source.includedLocalSequence > throughLocalSequence
          : source.includedLocalSequence !== throughLocalSequence)
      ) {
        return false;
      }
      const uses = [
        {
          cutId: source.cutId,
          throughLocalSequence: source.includedLocalSequence,
        },
      ];
      if (update === null) {
        coverReplaySources(artifactRoomId, uses);
        onDivergenceChanged();
        return true;
      }
      const result = applyNamedLocalUpdate(target, update);
      if (result === "refused") return false;
      if (result === "authority-covered") {
        coverReplaySources(artifactRoomId, uses);
        onDivergenceChanged();
        return true;
      }
      recordCarryPlacement(target, update);
      enqueueReplay(artifactRoomId, source.cutId, {
        docGuid: targetDocGuid,
        lineage: target.lineageId,
        uses,
        coverage: { kind: "update", update },
      });
      return true;
    },

    encodeColdState(artifactRoomId) {
      const entry = replicas.get(artifactRoomId);
      if (entry === undefined) return null;
      const docGuid = docGuidByRoom.get(artifactRoomId);
      // No stated identity means no transferable state, for the same reason a
      // seed offer needs one: bytes whose document cannot be identified cannot
      // be safely settled back.
      if (docGuid === undefined) return null;
      return {
        update: Y.encodeStateAsUpdate(entry.doc),
        ...(entry.coveredDoc !== null &&
        entry.coveredDoc.store.pendingStructs === null &&
        entry.coveredDoc.store.pendingDs === null
          ? {
              authoritySnapshot: Y.encodeSnapshot(Y.snapshot(entry.coveredDoc)),
            }
          : {}),
        // Always `"full"` here. `"delta-against-offer"` describes bytes encoded
        // AGAINST an offer, and this path encodes the whole document - naming
        // it delta would tell the receiver to merge into a replica it may not
        // have.
        seedMode: "full",
        hostStateVector: entry.latestHostStateVectorBase64,
        docGuid,
        ...(bodyOwesWork({
          dirtyWatermark: entry.dirtyWatermarkStateVectorBase64 !== null,
          sentBatch: entry.inFlightUpdate !== null,
          reconnectOffer: entry.offeredUpdate !== null,
          queuedBytes: entry.pendingUpdates.length > 0,
          reconcileBytes: entry.pendingReconcileUpdate !== null,
          replayMembership: includedReplayCuts(artifactRoomId, entry).size > 0,
        })
          ? { workerOwesBodyWork: true as const }
          : {}),
      };
    },

    settleColdState(artifactRoomId, update, expectedDocGuid) {
      const entry = replicas.get(artifactRoomId);
      if (entry === undefined) return { accepted: false, reason: "not-held" };
      const docGuid = docGuidByRoom.get(artifactRoomId);
      if (docGuid === undefined || docGuid !== expectedDocGuid) {
        // The body was replaced while these bytes were in flight. Their
        // history shares no ancestor with what is held now, so applying them
        // would splice two documents into one that no later frame can undo.
        return { accepted: false, reason: "newer-generation" };
      }
      // PINNED: this room must stay materialized, and settling would cool it.
      //
      // The lifetime moved to main, but the two remaining pin arms read TIER
      // state - local divergence and remote presence - so the predicate stays
      // with the state it reads and reaches main through this refusal, which
      // the demote contract already has. Main's answer is the same as for any
      // other refusal: keep the live doc, and re-arm.
      //
      // The divergence arm is the one with a data-loss cost, and it is still
      // real post-flip: `flushPending` reads `replicas.get(artifactRoomId)` and
      // RETURNS if the entry is absent, so the reconnect reconcile ships only
      // from a LIVE replica. Settling a divergent room would put exactly those
      // bytes into cold state, where the reconcile never looks.
      if (isRoomPinnedByTierState(artifactRoomId)) {
        return { accepted: false, reason: "pinned" };
      }
      Y.applyUpdate(entry.doc, update);
      // Measured from what is STORED, never from the input. A demote's caller
      // uses this to decide it may drop a live document, and the input's length
      // says nothing about what survived the merge - an update carrying only
      // operations the replica already had stores nothing new.
      return {
        accepted: true,
        settledBytes: Y.encodeStateAsUpdate(entry.doc).byteLength,
      };
    },

    readDocSeedOffer(artifactRoomId) {
      const entry = replicas.get(artifactRoomId);
      if (entry === undefined) return null;
      const knownDocGuid = docGuidByRoom.get(artifactRoomId);
      // No stated identity means no offer. Offering a vector without a guid
      // would ask the host for a delta while leaving it unable to check the
      // two replicas are the same document - which is the one question the
      // offer exists to let it answer.
      if (knownDocGuid === undefined) return null;
      return {
        knownDocGuid,
        stateVectorBase64: encodeDocStateVectorBase64(entry.doc),
      };
    },

    applySnapshot(input) {
      const {
        artifactRoomId,
        snapshotBytes,
        hostStateVectorBase64,
        seed,
        docGuid,
      } = input;
      // ── Doc identity, before anything is applied ──────────────────────────
      //
      // An identity change starts a new replica. A full seed can also rebuild
      // the same named body without the history an outstanding edit used.
      // Preserve that edit for placement before the live replica can emit a
      // raw reconciliation against an unrelated document.
      if (
        seedReplacesHeldDoc(artifactRoomId, docGuid) ||
        fullSeedNeedsPlacement(input)
      ) {
        discardEverythingFor(artifactRoomId, true);
      }
      const hadPrior = replicas.has(artifactRoomId);
      if (docGuid !== null) {
        archiveReadOnlyEditBasis(artifactRoomId, docGuid);
        docGuidByRoom.set(artifactRoomId, docGuid);
        attachmentByRoom.set(artifactRoomId, crypto.randomUUID());
      }
      if (seed === "full")
        releaseCoveredCarryCopies(artifactRoomId, docGuid, snapshotBytes);
      // A room nobody is editing never materializes: keep the bytes and let the
      // caller flip availability so the tile can render its state, and let the
      // first lease pay for the `Y.Doc`. There is nothing to reconcile on this
      // path - a cold room has no local edits by construction - so the whole
      // reconcile/queue dance below is reachable only for rooms an editor is
      // (or was) bound to.
      // `leaseCount`, not the materialised set: an `"awaiting-seed"` holder is
      // absent from `materializedIds()` by contract, and it is precisely that
      // holder this branch must not file cold.
      if (!replicas.has(artifactRoomId) && leaseCountOf(artifactRoomId) === 0) {
        // A delta is only meaningful against the replica that made the offer,
        // and there is no replica here. Filing it cold would leave the room
        // holding bytes that decode against a state this client no longer has,
        // and the first lease would materialise a torn doc out of them.
        //
        // This is a fail-safe, not a path: the artifact lane's `readDocSeed`
        // is wired to this tier, so a room the tier does not hold offers
        // nothing and the host has nothing to send a delta against. The branch
        // exists because the alternative to a cheap guard is an unrecoverable
        // document, and because that wiring is an invariant maintained by a
        // caller rather than one this module can enforce.
        if (seed === "delta-against-offer") return "filed-cold";
        recordColdBytes(artifactRoomId, snapshotBytes, hostStateVectorBase64);
        return "filed-cold";
      }
      // Reuse any prior replica for this artifactRoom so a snapshot during
      // reconnect/recovery does NOT destroy local in-flight edits. The host is
      // now the merge source - its bytes get applied on top of the existing
      // local replica, and dirty tracking drives a reconcile fan-out for any
      // local edits the host has not yet seen.
      const entry = getOrCreateReplica(artifactRoomId);
      applyAuthorityUpdate(
        artifactRoomId,
        entry,
        snapshotBytes,
        seed === "full" ? "full" : "incremental",
      );
      coverEditsFromSnapshot(entry, input);
      if (hostStateVectorBase64 !== null) {
        entry.latestHostStateVectorBase64 = hostStateVectorBase64;
      }
      reconcileAfterSnapshot(
        entry,
        artifactRoomId,
        hostStateVectorBase64,
        seed === "full" ? entry.coveredDoc : null,
      );
      publishOffered(artifactRoomId);
      // A snapshot with no watermark proves nothing about what the host has
      // durably seen, so it cannot clear the dirty mark: the room stays dirty
      // until one carrying a vector covers it. Clearing here would report a
      // body as saved on the strength of a frame that never said so.
      //
      // `latestHostCoversDirtyWatermark` already answers `false` for a null
      // host vector, so this guard changes nothing today. It is here because
      // that helper's null arm is the kind that gets "simplified" to `true`
      // ("no vector, nothing to compare") by someone reading it on its own -
      // and the cost of that edit is silent data loss on this line, not a
      // failing assertion. The requirement belongs where the consequence is.
      if (
        hostStateVectorBase64 !== null &&
        latestHostCoversDirtyWatermark(
          hostStateVectorBase64,
          entry.dirtyWatermarkStateVectorBase64,
        )
      ) {
        entry.dirtyWatermarkStateVectorBase64 = null;
      }
      forgetSettledOutgoingBasis(entry);
      if (!hadPrior) {
        notifyHot(artifactRoomId, measureReplicaBytes(entry));
        notifyCold(artifactRoomId, 0);
      } else {
        // Merge arm: a leased room surviving reconnect absorbs the host's
        // whole re-snapshot — the largest single growth event a room sees.
        // Without this, `hotBytesSinceSettle` never moves and the 256 KiB
        // threshold cannot trip.
        noteHotGrowth(
          artifactRoomId,
          snapshotBytes.byteLength * (entry.coveredDoc === null ? 1 : 2),
        );
      }
      return hadPrior ? "merged" : "seeded";
    },

    applyUpdate(artifactRoomId, updateBytes, hostStateVectorBase64, docGuid) {
      // BEFORE the hot path and before the cold one, because both are ways of
      // keeping the bytes. See {@link namesASupersededDoc}.
      if (namesASupersededDoc(artifactRoomId, docGuid)) return;
      const entry = replicas.get(artifactRoomId);
      if (entry === undefined) {
        // Cold room: accumulate the bytes rather than materializing a doc for a
        // body nothing is displaying. An unknown room is still skipped -
        // `recordColdBytes` only extends rooms the host has already
        // snapshotted.
        const coldEntry = cold.get(artifactRoomId);
        if (coldEntry === undefined) return;
        pushColdUpdate(coldEntry, updateBytes);
        if (hostStateVectorBase64 !== null) {
          coldEntry.latestHostStateVectorBase64 = hostStateVectorBase64;
        }
        notifyCold(artifactRoomId, coldEntry.bytes);
        return;
      }
      applyAuthorityUpdate(artifactRoomId, entry, updateBytes, "incremental");
      if (hostStateVectorBase64 !== null) {
        entry.latestHostStateVectorBase64 = hostStateVectorBase64;
      }
      noteHotGrowth(
        artifactRoomId,
        updateBytes.byteLength * (entry.coveredDoc === null ? 1 : 2),
      );
      // Same fail-closed reading as the snapshot path, and redundant for the
      // same reason - stated here because this is where getting it wrong loses
      // a user's edit. On the lane arm the null is the NORMAL case, not an
      // edge one: `doc-update` carries no vector at all, and coverage arrives
      // on its own event (see `applyCoverage`).
      if (
        hostStateVectorBase64 !== null &&
        latestHostCoversDirtyWatermark(
          hostStateVectorBase64,
          entry.dirtyWatermarkStateVectorBase64,
        )
      ) {
        entry.dirtyWatermarkStateVectorBase64 = null;
      }
      onDivergenceChanged();
      scheduleCooldown(artifactRoomId);
    },

    applyCoverage(
      artifactRoomId,
      coverageStateVectorBase64,
      docGuid,
      publishedSeq,
    ) {
      // Fenced like an update, for a loss that is quieter and just as
      // permanent: this retires the dirty watermark, so an ack from a
      // superseded generation marks the CURRENT document's unsent edits as
      // durable when the host has never seen them.
      if (namesASupersededDoc(artifactRoomId, docGuid)) return;
      // The authority stating how much of what THIS client pushed it now has.
      // The body lane separates remote `doc-update` bytes from `doc-coverage`
      // acknowledgements about our own writes; coverage retires the dirty
      // watermark once the authority vector covers our pushed edits.
      const entry = replicas.get(artifactRoomId);
      if (entry === undefined) return;
      const receipt = docGuid === null ? null : entry.inFlightUpdate;
      if (docGuid !== null) {
        if (receipt === null) return;
        const batch = receipt.bytes;
        const covered = Y.decodeStateVector(
          decodeBase64(coverageStateVectorBase64),
        );
        for (const [client, clock] of Y.parseUpdateMeta(batch).to) {
          if ((covered.get(client) ?? 0) < clock) return;
        }
        if (entry.coveredDoc !== null) {
          freezeOutgoingBasis(entry);
          Y.applyUpdate(entry.coveredDoc, batch);
          retireCoveredOffer(entry, entry.coveredDoc);
          if (entry.carryBaseline !== null)
            Y.applyUpdate(entry.carryBaseline, batch);
          noteHotGrowth(artifactRoomId, batch.byteLength);
          releaseCoveredCarryCopies(artifactRoomId, docGuid, entry.coveredDoc);
        }
        entry.inFlightUpdate = null;
        coverAcknowledgedCarries(entry);
        coverAcknowledgedReplays(artifactRoomId, entry);
        coverRendererCuts(artifactRoomId, entry, batch, {
          deltaSeedHostVector: null,
          acknowledgement: docAckOf(artifactRoomId, docGuid, publishedSeq),
          sentCuts: receipt.cuts,
        });
      }
      entry.latestHostStateVectorBase64 = coverageStateVectorBase64;
      if (
        entry.pendingUpdates.length === 0 &&
        entry.pendingReconcileUpdate === null &&
        latestHostCoversDirtyWatermark(
          coverageStateVectorBase64,
          entry.dirtyWatermarkStateVectorBase64,
        )
      ) {
        entry.dirtyWatermarkStateVectorBase64 = null;
      }
      flushPending(artifactRoomId);
      // After the flush: a queued batch that went out keeps the room offered.
      publishOffered(artifactRoomId);
      if (receipt !== null) reconsiderPendingCarrySeed(entry, receipt.bytes);
      forgetSettledOutgoingBasis(entry);
      if (!hasLocalWork(entry)) releaseCarryBaseline(entry);
      onDivergenceChanged();
      scheduleCooldown(artifactRoomId);
    },

    notePublishedPosition(artifactRoomId, docGuid, publishedSeq) {
      const unpositioned = unpositionedAcks.get(artifactRoomId);
      if (unpositioned?.docGuid !== docGuid) return;
      const acknowledgement = docAckOf(artifactRoomId, docGuid, publishedSeq);
      if (acknowledgement === null) return;
      unpositionedAcks.delete(artifactRoomId);
      sources.onBodyCutCoverage?.({
        docKey: artifactRoomId,
        binding: unpositioned.binding,
        sequences: [],
        acknowledgement,
      });
    },

    noteSavedEdits(artifactRoomId, docGuid, publishedSeq, update) {
      const cuts = unsavedCuts.get(artifactRoomId);
      if (cuts === undefined) return;
      const acknowledgement = docAckOf(artifactRoomId, docGuid, publishedSeq);
      if (acknowledgement === null) return;
      const covered = replicas.get(artifactRoomId)?.coveredDoc ?? null;
      if (
        covered !== null &&
        !snapshotContainsBodyUpdate(Y.snapshot(covered), update)
      )
        return;
      const saved = readBodyBatchProof(update);
      const byBinding = new Map<WriteBinding, number[]>();
      for (const [sequence, cut] of cuts) {
        if (cut.docGuid !== docGuid) continue;
        // Any update lists every deletion of its document. Without the document
        // to compare with, only typed text shows that it repeats this edit.
        if (covered === null && cut.offered.structs.size === 0) continue;
        if (!bodyBatchContainsProof(saved, cut.offered)) continue;
        cuts.delete(sequence);
        const sequences = byBinding.get(cut.binding) ?? [];
        sequences.push(sequence);
        byBinding.set(cut.binding, sequences);
      }
      if (cuts.size === 0) unsavedCuts.delete(artifactRoomId);
      for (const [binding, savedSequences] of byBinding)
        sources.onBodyCutCoverage?.({
          docKey: artifactRoomId,
          binding,
          sequences: [],
          savedSequences,
          acknowledgement,
        });
    },

    applyAwareness(artifactRoomId, awarenessBytes) {
      // Apply inbound awareness to the artifact-room-scoped Awareness instance,
      // NOT the root Epic awareness. CollaborationCaret bindings on
      // artifact-room-doc fragments listen on this instance, so routing them
      // through the root awareness would mis-attribute cursors and lose the
      // per-artifact-room presence channel.
      const entry = replicas.get(artifactRoomId);
      if (entry === undefined) {
        // Cold room: retain the frame rather than dropping it. Without this a
        // collaborator already present in a room this client has never opened
        // stays invisible until their next renewal.
        recordColdAwareness(artifactRoomId, awarenessBytes);
        return;
      }
      applyAwarenessUpdate(
        entry.awareness,
        awarenessBytes,
        BIN_AWARENESS_REMOTE_ORIGIN,
      );
      // A peer leaving can drop the presence pin that was holding this room
      // hot, so re-test it here rather than waiting for a doc frame that may
      // never come.
      scheduleCooldown(artifactRoomId);
    },
    encodeRoomPeerAwareness(artifactRoomId): readonly Uint8Array[] {
      const entry = replicas.get(artifactRoomId);
      return entry === undefined ? [] : encodePeerAwareness(entry);
    },
    isRoomPinnedByTierState,
    relayLocalUpdate(artifactRoomId, update, expectedDocGuid, localSequence) {
      const statedGuid = docGuidByRoom.get(artifactRoomId) ?? null;
      const entry = replicas.get(artifactRoomId);
      if (
        expectedDocGuid !== undefined &&
        (expectedDocGuid !== statedGuid || entry === undefined)
      ) {
        return relayArchivedUpdate(
          artifactRoomId,
          expectedDocGuid,
          update,
          localSequence,
        );
      }
      if (entry === undefined) return false;
      // A LOCAL origin, which here means "anything but `BIN_STREAM_ORIGIN`".
      // `BIN_AWARENESS_RELAYED_LOCAL_ORIGIN` is reused deliberately rather
      // than a second constant minted: both planes are answering the same
      // question - did this come from the main-thread editor? - and two
      // symbols for one fact is how the two ends drift apart.
      const previousBatch = entry.inFlightUpdate;
      const basis = statedGuid === null ? null : workerEditBasis(entry);
      const previousRevision = entry.localWriteRevision;
      Y.applyUpdate(entry.doc, update, BIN_AWARENESS_RELAYED_LOCAL_ORIGIN);
      if (
        statedGuid !== null &&
        basis !== null &&
        entry.localWriteRevision !== previousRevision
      )
        noteHotGrowth(
          artifactRoomId,
          retainWorkerEdit(
            entry,
            {
              docGuid: statedGuid,
              sequence: localSequence ?? entry.lastLocalSequence + 1,
              binding: undefined,
            },
            basis,
            update,
          ),
        );
      entry.lastLocalSequence = Math.max(
        entry.lastLocalSequence,
        localSequence ?? 0,
      );
      finishBatchAdmission(entry, previousBatch, [entry.lastLocalSequence]);
      return true;
    },
    relayLocalAwareness(artifactRoomId, awarenessBytes, localClientId) {
      const entry = replicas.get(artifactRoomId);
      // Cold room: DROP, deliberately, where `applyAwareness` retains. A
      // retained remote frame answers "who was already here" for a room this
      // client has never opened; a retained LOCAL frame would replay this
      // editor's own stale cursor into a room it is no longer bound to. The
      // editor re-announces when it rebinds, which is the only correct source
      // for its own presence.
      if (entry === undefined) return;
      if (
        entry.relayedLocalClientId !== null &&
        entry.relayedLocalClientId !== localClientId
      ) {
        // The main-side identity CHANGED - a rematerialize builds a fresh
        // `Y.Doc`, and `Awareness` takes its `clientID` from the doc. The old
        // id must be evicted, not just forgotten: leaving its state in place
        // would strand a peer that no predicate excludes any more (this field
        // now names the NEW id) and that no teardown will ever remove, which
        // is precisely the ghost this field exists to prevent - the same leak
        // one identity later.
        //
        // Removal goes out to the wire too, and should: peers watching this
        // room need to see the old identity leave, or they render a cursor for
        // a client that no longer exists.
        removeAwarenessStates(
          entry.awareness,
          [entry.relayedLocalClientId],
          BIN_AWARENESS_RELAYED_LOCAL_ORIGIN,
        );
      }
      entry.relayedLocalClientId = localClientId;
      // LOCAL origin - see `BIN_AWARENESS_RELAYED_LOCAL_ORIGIN`. This is the
      // whole difference from `applyAwareness`, and it is what makes the room's
      // own update handler forward the frame instead of skipping it.
      applyAwarenessUpdate(
        entry.awareness,
        awarenessBytes,
        BIN_AWARENESS_RELAYED_LOCAL_ORIGIN,
      );
    },
    observeAwareness(artifactRoomId, onFrame) {
      const entry = replicas.get(artifactRoomId);
      if (entry === undefined) return () => {};
      const handler = (
        changes: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ): void => {
        // Do not hand the main thread back the presence it just relayed IN.
        // This is not the same filter as the one main applies with its own
        // private origin: that one stops main's inbound apply from re-emitting
        // outward, this one stops the round trip from starting. Two loops, two
        // cuts - closing either alone still leaves a cycle.
        if (origin === BIN_AWARENESS_RELAYED_LOCAL_ORIGIN) return;
        const touched = changes.added
          .concat(changes.updated)
          .concat(changes.removed);
        if (touched.length === 0) return;
        onFrame(encodeAwarenessUpdate(entry.awareness, touched));
      };
      entry.awareness.on("update", handler);
      // NO initial push from here. It belongs with the materialize RESPONSE
      // instead - see `encodeRoomPeerAwareness`. Pushing on attach looks
      // equivalent and is not: this observer attaches inside the materialize
      // handler, so the frame would reach main before `install` created the
      // `Awareness` to receive it, and be dropped as an unknown docKey.
      return () => {
        entry.awareness.off("update", handler);
      };
    },

    invalidate(artifactRoomId, keepLocalCut) {
      // A artifactRoom transitioning out of `ready` invalidates the local
      // replica - the next `artifactRoomSnapshot` will rebuild. The cold copy is
      // invalidated with it; leases survive, so a mounted editor
      // re-materializes from that next snapshot.
      //
      // The doc identity is deliberately KEPT: this room is unreachable, not a
      // different document, and forgetting the guid here would disarm the
      // replace rule for exactly the window a recreate is most likely to
      // happen in - the next snapshot would merge two histories and read as a
      // successful rebuild.
      // A refusal can end the lane after a placed carry has become editable.
      // Preserve that cut, including later edits made against it.
      discardEverythingFor(
        artifactRoomId,
        keepLocalCut || hasCarryCustody(artifactRoomId),
      );
    },

    scheduleCooldownCheck: scheduleCooldown,

    flushPending,

    startOverAfterRefusal(artifactRoomId, docGuid, placedId): void {
      const entry = replicas.get(artifactRoomId);
      if (
        entry === undefined ||
        docGuidByRoom.get(artifactRoomId) !== docGuid ||
        entry.inFlightUpdate?.placing?.placed.placedId !== placedId
      )
        return;
      // The host has nothing of this batch, so there is no answer to wait for.
      // What was typed since the placing stays owed, with the copy it was typed
      // on. The placed edits stay owed where they were made.
      entry.inFlightUpdate = null;
      entry.pendingReconcileUpdate = null;
      clearPendingRoomUpdates(entry);
      entry.dirtyWatermarkStateVectorBase64 = null;
      discardEverythingFor(artifactRoomId, true);
      sources.onPlacedRefused?.({ docKey: artifactRoomId, docGuid });
      onDivergenceChanged();
    },

    abandonPendingReceipt(artifactRoomId): void {
      attachmentByRoom.delete(artifactRoomId);
      const entry = replicas.get(artifactRoomId);
      if (entry === undefined) return;
      cancelCarryWaiters(entry);
      if (entry.inFlightUpdate === null) return;
      // A reconnect snapshot will compute a single reconcile from the full
      // room. Retain the old batch through the gap even if its vector matches.
      const offered = entry.inFlightUpdate.bytes;
      entry.offeredUpdate =
        entry.offeredUpdate === null
          ? offered
          : Y.mergeUpdates([entry.offeredUpdate, offered]);
      const pending = [offered, ...takePendingRoomUpdates(entry)];
      entry.placing = joinPlacings(entry.inFlightUpdate.placing, entry.placing);
      entry.inFlightUpdate = null;
      for (const update of pending) pushPendingRoomUpdate(entry, update);
    },

    flushAllPending,

    pauseSending(isPaused): void {
      const wasPaused = isSendingPaused !== null;
      isSendingPaused = isPaused;
      if (wasPaused && isPaused === null) flushAllPending();
    },

    /**
     * Each clear removes the divergence that was pinning that room, so each one
     * has to re-arm the linger timer: `scheduleCooldown` is otherwise only
     * reachable from a lease release or an inbound frame for that specific room,
     * and neither follows a discard. Without this the rooms a user actually
     * edited - precisely the ones that accumulated the most Yjs structs - would
     * stay materialized for the rest of the session.
     */
    clearAllPending(reason): readonly string[] {
      writeEpoch += 1;
      disposeAllReplaySources();
      const discardedSentRooms: string[] = [];
      for (const [artifactRoomId, entry] of [...replicas]) {
        if (reason === "permission-loss") {
          fenceRevokedReceipt(artifactRoomId, entry);
        } else if (
          reason === "discard" &&
          entry.inFlightUpdate !== null &&
          docGuidByRoom.has(artifactRoomId)
        ) {
          discardedSentRooms.push(artifactRoomId);
        }
        if (attachmentByRoom.has(artifactRoomId)) {
          attachmentByRoom.set(artifactRoomId, crypto.randomUUID());
        }
        if (entry.coveredDoc !== null && hasLocalWork(entry)) {
          restoreCoveredBody(artifactRoomId, entry, entry.coveredDoc);
        } else {
          clearRoomWrites(artifactRoomId, entry);
        }
      }
      return discardedSentRooms;
    },

    destroyAll(keepLocalCuts): void {
      const hotIds = Array.from(replicas.keys());
      const coldIds = Array.from(cold.keys());
      for (const id of hotIds) {
        destroyReplica(id, keepLocalCuts);
      }
      if (!keepLocalCuts) disposeAllReplaySources();
      for (const timer of cooldownTimers.values()) {
        timer.cancel();
      }
      cooldownTimers.clear();
      cold.clear();
      touchSeq.clear();
      lastHotBytes.clear();
      // Unlike `invalidate`, this IS the end of what the tier knows: the plane
      // above runs it on replacement, reseed and teardown, where the next
      // snapshot rebuilds from nothing and has no held history to splice into.
      docGuidByRoom.clear();
      attachmentByRoom.clear();
      for (const id of hotIds) {
        unchargeHot(id);
      }
      for (const id of coldIds) {
        notifyCold(id, 0);
      }
      // Leases are deliberately NOT cleared: they are owned by mounted editors,
      // which survive a replica swap / resubscribe and will re-materialize their
      // room from the next snapshot. Clearing them here would leave a mounted
      // editor holding a release closure for a lease nobody is counting.
    },

    /**
     * Terminal, in the registry's full sense: every cooldown cancelled, every
     * resource dropped INCLUDING leased ones, every later acquisition refused,
     * and every outstanding handle reading as released from this moment.
     *
     * `tierDisposed` is set FIRST so the last three of those hold for anything
     * that runs during the teardown below, and the demand map is cleared
     * because a disposed registry reporting demand is what a memory accountant
     * and a worker lifecycle would both read as a live holder.
     *
     * Deliberately unlike {@link ArtifactBodyTier.destroyAll}, which leaves
     * leases alone on purpose: that one runs on a replica swap, where mounted
     * editors survive and re-materialise from the next snapshot. This one is
     * the end of the registry.
     */
    dispose(): void {
      tierDisposed = true;
      const hotIds = Array.from(replicas.keys());
      const coldIds = Array.from(cold.keys());
      for (const id of hotIds) {
        destroyReplica(id, false);
      }
      disposeAllReplaySources();
      for (const timer of cooldownTimers.values()) {
        timer.cancel();
      }
      cooldownTimers.clear();
      cold.clear();
      touchSeq.clear();
      leases.clear();
      lastHotBytes.clear();
      docGuidByRoom.clear();
      attachmentByRoom.clear();
      unpositionedAcks.clear();
      unsavedCuts.clear();
      for (const id of hotIds) {
        unchargeHot(id);
      }
      for (const id of coldIds) {
        notifyCold(id, 0);
      }
    },
  };
}
