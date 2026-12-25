import type { ArtifactSeedCoverage } from "@traycer/protocol/host/epic/artifact-subscribe";
/**
 * The artifact-body doc plane: availability, binding invalidation, and the tier
 * that holds the bytes.
 *
 * Thin on purpose. Everything expensive - the hot/cold tier, the leases, the
 * cooldown, the compaction - lives in `artifact-body-tier.ts`. This replica
 * derives artifact-keyed body availability and authority proofs from
 * `artifact.subscribe` body events and publishes them to the store.
 */
import type {
  ClassFreshness,
  DocSeedMode,
  LeaseGrant,
  ProjectionSink,
  Replica,
  ReplicaApplyOutcome,
  ReplicaResetCause,
  RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import { createMonotonicSequence } from "@traycer-clients/shared/replica-runtime";
import type {
  ArtifactRoomsSlice,
  EpicArtifactRoomAvailability,
} from "../types";
import { EMPTY_ARTIFACT_ROOMS_SLICE } from "../types";
import type {
  ArtifactBodyTakeoverSeed,
  AttachmentId,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { EpicRoomEvent } from "./epic-runtime-events";
import type { EpicRoomsProjection } from "./epic-runtime-projection";
import type {
  ArtifactBodyReplicaEntry,
  ArtifactBodyTier,
  BodySnapshotOutcome,
} from "./artifact-body-tier";
import type { EpicSessionFacts } from "./session-facts";
import { deriveClassFreshness } from "./plane-freshness";

export const EPIC_ROOMS_PLANE_ID = "epic-artifact-rooms";

/** What the slice says about each served body beside its availability. */
const BODY_PROOF_FIELDS = [
  "docGuidByArtifactId",
  "heldRetryByArtifactId",
  "terminalRefusalByArtifactId",
  "attachmentByArtifactId",
  "bodyGenerationByArtifactId",
  "bodyPublishedSeqByArtifactId",
  "bodyServedMinorByArtifactId",
  "onChainByArtifactId",
] as const satisfies readonly (keyof ArtifactRoomsSlice)[];

export interface EpicBodiesReplicaSources {
  readonly environment: RuntimeEnvironment;
  /** Pool seeds re-state sync explicitly; retain it until that statement. */
  readonly retainBodySyncOnSeed?: boolean;
  readonly session: EpicSessionFacts;
  readonly tier: ArtifactBodyTier;
  readonly sink: ProjectionSink<EpicRoomsProjection>;
  /**
   * Republish the records plane's renderer-local divergence, unconditionally.
   */
  readonly publishDivergence: () => void;
  readonly isDisposed: () => boolean;
}

export interface EpicBodiesReplica extends Replica<
  EpicRoomEvent,
  EpicRoomsProjection
> {
  /**
   * Invalidate every live-Y binding NOW.
   *
   * Used by the paths that destroy docs outright - a replica replacement, a
   * viewer downgrade - where the caller already knows a rebind is due and is
   * publishing other fields in the same frame.
   */
  invalidateBindings(): void;
  /**
   * Invalidate bindings at the end of the current task.
   *
   * The coalescing primitive. Opening a canvas materialises one room per tile,
   * and every delivery re-runs the selector of every mounted consumer - so
   * bumping per room turned a single invalidation into N notification rounds
   * over N tiles. One bump per tick delivers the same signal at O(1) rounds.
   */
  scheduleBindingInvalidation(): void;
  /**
   * Take demand on a room, materialising it if there is anything to bring up.
   *
   * Returns the shared `LeaseGrant`: `"granted"` when a live doc came up,
   * `"awaiting-seed"` when the room is ready but has no bytes yet (still a
   * lease - the demand is what makes the next snapshot materialise it), and
   * `"unavailable"` only when nothing was registered at all.
   */
  acquireLease(artifactId: string): LeaseGrant<ArtifactBodyReplicaEntry>;
  /**
   * Availability of one ARTIFACT's body, for the runtime's synchronous readers.
   *
   * By artifact rather than by room, because that is the question every caller
   * actually has and the only one the lane arm can answer - `artifact.subscribe`
   * has no rooms.
   */
  availabilityOfArtifact(artifactId: string): EpicArtifactRoomAvailability;
  /** The position the server named for the copy held now. */
  publishedSeq(artifactRoomId: string): number | undefined;
  readTakeoverSeed(
    artifactId: string,
    cursor: number | null | "release",
  ): Promise<ArtifactBodyTakeoverSeed | null>;
  /**
   * What the seed frame of the body served now says it holds of an earlier
   * document: the same list for one opening. Null when `docGuid` is not it.
   */
  seedReceipts(
    artifactId: string,
    docGuid: string,
  ): readonly ArtifactSeedCoverage[] | null;
  cancelTakeoverSeedReads(): void;
  /**
   * Re-derive and publish the artifact-keyed slice without any room frame.
   *
   * The other half of "a retained room frame appears the moment the mapping
   * exists": the records plane calls this when the artifacts slice moves - the
   * snapshot that first states `artifactRoomId`, or a later upsert naming an
   * already-`ready` room - because a room-keyed value that was correct all
   * along only becomes VISIBLE when its artifacts do.
   */
  republishAvailability(): void;
  /** Whether this session has seen the room's body on the revision chain. */
  isOnChain(artifactRoomId: string): boolean;
  /** A server moved this artifact's body off its room onto the chain. */
  noteBodyMoved(artifactRoomId: string): void;
  /**
   * Drop every room's state on a viewer downgrade.
   *
   * Returns whether anything was actually published: the closure only bumped
   * the binding epoch and cleared the availability slice when it HAD room
   * state, and a downgrade on a session that never opened a room must not
   * invalidate bindings that do not exist.
   */
  dropAllOnViewerDowngrade(): boolean;
}

function receiptsIn(
  coverage: ArtifactSeedCoverage | undefined,
): readonly ArtifactSeedCoverage[] {
  return coverage === undefined ? [] : [coverage];
}

export function createEpicBodiesReplica(
  sources: EpicBodiesReplicaSources,
): EpicBodiesReplica {
  const { environment, session, tier, sink, publishDivergence, isDisposed } =
    sources;

  const bindingEpoch = createMonotonicSequence();
  /**
   * Availability per `artifactId` observed on `artifact.subscribe`, retained
   * independently of whether the records plane's artifact row has arrived yet
   * and cleared wholesale on reset or viewer downgrade.
   */
  const availabilityByRoom = new Map<string, EpicArtifactRoomAvailability>();
  /**
   * Rooms whose `ready` body the host is still reconciling with the cloud.
   * Room-keyed and fanned out at publish for the same reason availability is.
   *
   * The pool can state syncing before the first seed; other hosts state it
   * only for ready rooms. Non-ready transitions and resets drop the entry.
   */
  const bodySyncingByRoom = new Set<string>();
  const readOnlyByRoom = new Set<string>();
  const reconnectingByRoom = new Set<string>();
  const heldRetries = new Map<string, string>();
  const bodyGenerationByRoom = new Map<string, number>();
  let nextBodyGeneration = 1;
  const authorityProofByRoom = new Map<
    string,
    {
      readonly generation: number;
      readonly docGuid: string;
      readonly attachment: AttachmentId;
      readonly receipt: ArtifactSeedCoverage | undefined;
      readonly receipts: readonly ArtifactSeedCoverage[];
      readonly servedMinor: number | undefined;
      /**
       * The seed's chain position, raised (never lowered) by a refresh on
       * this same document, attachment and generation.
       */
      publishedSeq: number | undefined;
    }
  >();
  /** Rooms seen on the revision chain. A fact of the body, so never cleared. */
  const roomsOnChain = new Set<string>();
  const takeoverSeeds = new Map<
    string,
    {
      latest: ArtifactBodyTakeoverSeed | null;
      resolve: ((seed: ArtifactBodyTakeoverSeed | null) => void) | null;
    }
  >();
  const reconnectsByRoom = new Map<string, number>();
  let bindingBumpScheduled = false;
  let observedAtMs: number | null = null;

  function trueByArtifactId(
    artifactIds: Iterable<string>,
  ): Record<string, true> {
    const byArtifactId: Record<string, true> = {};
    for (const artifactId of artifactIds) {
      byArtifactId[artifactId] = true;
    }
    return byArtifactId;
  }

  /** One number of each served artifact's proof, while the proof is current. */
  function deriveFromProofs(
    field: "publishedSeq" | "servedMinor",
  ): Record<string, number> {
    const byArtifactId: Record<string, number> = {};
    for (const artifactId of availabilityByRoom.keys()) {
      const value = currentProof(artifactId)?.[field];
      if (value === undefined) continue;
      byArtifactId[artifactId] = value;
    }
    return byArtifactId;
  }

  /** The bodies slice with nothing served, keeping what is known of the chain. */
  function emptyArtifactRooms(): ArtifactRoomsSlice {
    return { ...EMPTY_ARTIFACT_ROOMS_SLICE, ...deriveOnChain() };
  }

  function deriveOnChain(): Pick<ArtifactRoomsSlice, "onChainByArtifactId"> {
    const onChainByArtifactId = trueByArtifactId(roomsOnChain);
    return Object.keys(onChainByArtifactId).length === 0
      ? {}
      : { onChainByArtifactId };
  }

  /**
   * Only a body on the revision chain has a position or a receipt: a room's
   * copy derives from no revision.
   */
  function noteChainEvidence(event: EpicRoomEvent): void {
    if (
      (event.kind === "room-snapshot" && event.seedCoverage !== undefined) ||
      ((event.kind === "room-snapshot" ||
        event.kind === "room-update" ||
        event.kind === "room-coverage") &&
        event.publishedSeq !== undefined)
    )
      noteOnChain(event.artifactRoomId);
  }

  /** After the frame itself, so an acknowledgement it carries is settled first. */
  function noteStatedPosition(event: EpicRoomEvent): void {
    if (
      (event.kind === "room-snapshot" ||
        event.kind === "room-update" ||
        event.kind === "room-coverage") &&
      event.docGuid !== null &&
      event.publishedSeq !== undefined
    )
      tier.notePublishedPosition(
        event.artifactRoomId,
        event.docGuid,
        event.publishedSeq,
      );
  }

  function noteOnChain(artifactRoomId: string): void {
    if (roomsOnChain.has(artifactRoomId)) return;
    roomsOnChain.add(artifactRoomId);
    publishAvailability();
  }

  function hasTerminalRefusal(artifactRoomId: string): boolean {
    return (
      availabilityByRoom.get(artifactRoomId) === "unavailable" &&
      !reconnectingByRoom.has(artifactRoomId)
    );
  }

  function deriveTerminalRefusals(): Pick<
    ArtifactRoomsSlice,
    "terminalRefusalByArtifactId"
  > {
    const terminalRefusalByArtifactId = trueByArtifactId(
      [...availabilityByRoom.keys()].filter(hasTerminalRefusal),
    );
    return Object.keys(terminalRefusalByArtifactId).length === 0
      ? {}
      : { terminalRefusalByArtifactId };
  }

  function deriveArtifactRooms(): ArtifactRoomsSlice {
    const stateByArtifactId: Record<string, EpicArtifactRoomAvailability> = {};
    const reconnectingByArtifactId = trueByArtifactId(reconnectingByRoom);
    const docGuidByArtifactId: Record<string, string> = {};
    const attachmentByArtifactId: Record<string, string> = {};
    const bodyGenerationByArtifactId: Record<string, number> = {};
    const bodyPublishedSeqByArtifactId = deriveFromProofs("publishedSeq");
    const bodyServedMinorByArtifactId = deriveFromProofs("servedMinor");
    for (const [artifactId, availability] of availabilityByRoom) {
      const docGuid = tier.statedDocGuid(artifactId);
      const attachment = tier.statedAttachment(artifactId);
      const generation = bodyGenerationByRoom.get(artifactId);
      stateByArtifactId[artifactId] = availability;
      if (availability === "unavailable") {
        // A terminal socket can still leave a named editor's resident in custody.
        if (tier.holdsBodyWork(artifactId))
          reconnectingByArtifactId[artifactId] = true;
        else delete reconnectingByArtifactId[artifactId];
      }
      if (docGuid !== null) docGuidByArtifactId[artifactId] = docGuid;
      if (attachment !== null) attachmentByArtifactId[artifactId] = attachment;
      if (generation !== undefined)
        bodyGenerationByArtifactId[artifactId] = generation;
    }
    const readOnlyByArtifactId = trueByArtifactId(readOnlyByRoom);
    const reconnectsByArtifactId = Object.fromEntries(reconnectsByRoom);
    return {
      stateByArtifactId,
      ...deriveTerminalRefusals(),
      ...(heldRetries.size === 0
        ? {}
        : { heldRetryByArtifactId: Object.fromEntries(heldRetries) }),
      bodySyncingByArtifactId: trueByArtifactId(bodySyncingByRoom),
      ...(Object.keys(readOnlyByArtifactId).length > 0
        ? { readOnlyByArtifactId }
        : {}),
      docGuidByArtifactId,
      ...(Object.keys(attachmentByArtifactId).length === 0
        ? {}
        : { attachmentByArtifactId }),
      bodyGenerationByArtifactId,
      ...(Object.keys(bodyPublishedSeqByArtifactId).length === 0
        ? {}
        : { bodyPublishedSeqByArtifactId }),
      ...(Object.keys(bodyServedMinorByArtifactId).length === 0
        ? {}
        : { bodyServedMinorByArtifactId }),
      ...deriveOnChain(),
      reconnectingByArtifactId,
      ...(Object.keys(reconnectsByArtifactId).length === 0
        ? {}
        : { reconnectsByArtifactId }),
    };
  }

  function sameRecord<V>(
    held: Readonly<Record<string, V>>,
    next: Readonly<Record<string, V>>,
  ): boolean {
    const nextKeys = Object.keys(next);
    if (nextKeys.length !== Object.keys(held).length) return false;
    return nextKeys.every((key) => held[key] === next[key]);
  }

  function sameBodyProofs(
    held: ArtifactRoomsSlice,
    next: ArtifactRoomsSlice,
  ): boolean {
    return BODY_PROOF_FIELDS.every((field) =>
      sameRecord<string | number | true | undefined>(
        held[field] ?? {},
        next[field] ?? {},
      ),
    );
  }

  function artifactRoomsUnchanged(next: ArtifactRoomsSlice): boolean {
    const held = sink.read().artifactRooms;
    return (
      sameRecord(held.stateByArtifactId, next.stateByArtifactId) &&
      sameRecord(held.bodySyncingByArtifactId, next.bodySyncingByArtifactId) &&
      sameRecord(
        held.readOnlyByArtifactId ?? {},
        next.readOnlyByArtifactId ?? {},
      ) &&
      sameBodyProofs(held, next) &&
      sameRecord(
        held.reconnectingByArtifactId ?? {},
        next.reconnectingByArtifactId ?? {},
      ) &&
      sameRecord(
        held.reconnectsByArtifactId ?? {},
        next.reconnectsByArtifactId ?? {},
      )
    );
  }

  function publishAvailability(): void {
    const artifactRooms = deriveArtifactRooms();
    // GATED, unlike the room-keyed publish it replaces, and it has to be: the
    // records plane calls `republishAvailability` whenever its artifacts slice
    // may have moved, which is every root frame. Publishing an identical map
    // there would wake every subscriber in the epic on every update. The
    // room-keyed version could not have this gate - it published a value it had
    // just changed by construction.
    if (artifactRoomsUnchanged(artifactRooms)) return;
    sink.publish({
      artifactRooms,
      bindingEpoch: bindingEpoch.current(),
    });
  }

  /**
   * Publish unconditionally - for the paths that also moved `bindingEpoch`.
   *
   * A binding invalidation is not visible in the availability map (a room going
   * `unavailable` and coming back `ready` can leave the same value), so the
   * gate above would swallow the very signal an editor is waiting on.
   */
  function publishAvailabilityUngated(): void {
    sink.publish({
      artifactRooms: deriveArtifactRooms(),
      bindingEpoch: bindingEpoch.current(),
    });
  }

  function invalidateBindings(): void {
    bindingEpoch.next();
  }

  /**
   * The room's authority proof while it still describes the body served now:
   * the same seed generation, document and attachment it was stored with.
   */
  function currentProof(artifactRoomId: string) {
    const proof = authorityProofByRoom.get(artifactRoomId);
    return proof !== undefined &&
      bodyGenerationByRoom.get(artifactRoomId) === proof.generation &&
      tier.statedDocGuid(artifactRoomId) === proof.docGuid &&
      tier.statedAttachment(artifactRoomId) === proof.attachment
      ? proof
      : undefined;
  }

  /**
   * A refresh's position raises the stored seed position, never lowers it,
   * and only on the display the proof describes: the update names the
   * proof's document, and the room's attachment and seed generation are still
   * the proof's. Published so the store re-judges a held body even when the
   * refresh's bytes change nothing.
   */
  function raisePublishedSeq(
    artifactRoomId: string,
    docGuid: string | null,
    publishedSeq: number | undefined,
  ): void {
    if (publishedSeq === undefined) return;
    const proof = currentProof(artifactRoomId);
    if (proof === undefined || docGuid !== proof.docGuid) return;
    if (proof.publishedSeq !== undefined && proof.publishedSeq >= publishedSeq)
      return;
    proof.publishedSeq = publishedSeq;
    publishAvailability();
  }

  function resetInternal(
    keepLocalCuts: boolean,
    securityEpochChanged: boolean,
  ): void {
    if (!keepLocalCuts)
      tier.clearAllPending(securityEpochChanged ? "permission-loss" : "reset");
    tier.destroyAll(keepLocalCuts);
    availabilityByRoom.clear();
    bodySyncingByRoom.clear();
    readOnlyByRoom.clear();
    reconnectingByRoom.clear();
    heldRetries.clear();
    bodyGenerationByRoom.clear();
    authorityProofByRoom.clear();
    cancelTakeoverSeedReads();
    reconnectsByRoom.clear();
    observedAtMs = null;
    invalidateBindings();
    sink.publish({
      artifactRooms: emptyArtifactRooms(),
      bindingEpoch: bindingEpoch.current(),
    });
  }

  function invalidateTakeoverSeed(
    artifactRoomId: string,
    endRead: boolean,
  ): void {
    const watch = takeoverSeeds.get(artifactRoomId);
    if (watch === undefined) return;
    watch.latest = null;
    if (endRead) {
      watch.resolve?.(null);
      watch.resolve = null;
    }
  }

  function cancelTakeoverSeedReads(): void {
    for (const watched of takeoverSeeds.values()) watched.resolve?.(null);
    takeoverSeeds.clear();
  }

  function readTakeoverSeed(
    artifactId: string,
    cursor: number | null | "release",
  ): Promise<ArtifactBodyTakeoverSeed | null> {
    const held = takeoverSeeds.get(artifactId);
    if (cursor === "release") {
      held?.resolve?.(null);
      takeoverSeeds.delete(artifactId);
      return Promise.resolve(null);
    }
    if (hasTerminalRefusal(artifactId)) return Promise.resolve(null);
    const watch = held ?? { latest: null, resolve: null };
    takeoverSeeds.set(artifactId, watch);
    const proof = currentProof(artifactId);
    if (proof !== undefined && proof.generation !== cursor) {
      const update = tier.encodeCoveredBody(artifactId);
      if (update !== null) {
        // The frame's receipt remains a lower bound on this attachment's
        // authority state. Later covered bytes do not extend that receipt.
        const seed = {
          generation: proof.generation,
          docGuid: proof.docGuid,
          receipt: proof.receipt,
          update,
          ...(proof.publishedSeq === undefined
            ? {}
            : { publishedSeq: proof.publishedSeq }),
        };
        watch.latest = seed;
        watch.resolve?.(seed);
        watch.resolve = null;
        return Promise.resolve(seed);
      }
    }
    if (watch.latest !== null && watch.latest.generation !== cursor) {
      return Promise.resolve(watch.latest);
    }
    watch.resolve?.(null);
    return new Promise((resolve) => {
      watch.resolve = resolve;
    });
  }

  function prepareBodySyncForSnapshot(artifactRoomId: string): void {
    // Pool seeds re-state sync after the body. Retain a pending gate across
    // those two frames so an older seed cannot briefly claim to be current.
    if (sources.retainBodySyncOnSeed !== true)
      bodySyncingByRoom.delete(artifactRoomId);
  }

  function applySnapshot(event: {
    readonly artifactRoomId: string;
    readonly update: Uint8Array;
    readonly hostStateVectorBase64: string | null;
    readonly seed: DocSeedMode;
    readonly seedCoverage?: ArtifactSeedCoverage;
    readonly publishedSeq?: number;
    readonly servedMinor?: number;
    readonly readOnly?: true;
    readonly docGuid: string | null;
  }): void {
    prepareBodySyncForSnapshot(event.artifactRoomId);
    if (event.readOnly === true) {
      // A read-only seed revokes this room's write authority. Fence prepared
      // commits before replacing the replica or publishing the projection.
      tier.revokeCarryAdmissions(event.artifactRoomId);
      readOnlyByRoom.add(event.artifactRoomId);
    } else {
      readOnlyByRoom.delete(event.artifactRoomId);
    }
    // Forwarded directly from the body lane event to the tier.
    if (event.docGuid !== null) {
      // Even a same-GUID seed ends the old generation's coverage reads.
      // Its offered bytes stay in the tier for reconciliation.
      tier.cancelCarryWaiters(event.artifactRoomId);
      bodyGenerationByRoom.set(event.artifactRoomId, nextBodyGeneration);
      nextBodyGeneration += 1;
    }
    const outcome: BodySnapshotOutcome = tier.applySnapshot({
      artifactRoomId: event.artifactRoomId,
      snapshotBytes: event.update,
      hostStateVectorBase64: event.hostStateVectorBase64,
      seed: event.seed,
      docGuid: event.docGuid,
      ...(event.publishedSeq === undefined
        ? {}
        : { publishedSeq: event.publishedSeq }),
    });
    const generation = bodyGenerationByRoom.get(event.artifactRoomId);
    const attachment = tier.statedAttachment(event.artifactRoomId);
    if (
      event.docGuid !== null &&
      attachment !== null &&
      generation !== undefined
    ) {
      authorityProofByRoom.set(event.artifactRoomId, {
        generation,
        attachment,
        docGuid: event.docGuid,
        receipt: event.seedCoverage,
        receipts: receiptsIn(event.seedCoverage),
        servedMinor: event.servedMinor,
        publishedSeq: event.publishedSeq,
      });
    }
    const watch = takeoverSeeds.get(event.artifactRoomId);
    if (watch !== undefined && event.docGuid !== null) {
      // A continuation includes the offered base. Read the authority-only
      // doc at this frame, before later updates can change its rendered body.
      const update =
        event.seed === "full"
          ? event.update
          : tier.encodeCoveredBody(event.artifactRoomId);
      if (update !== null && generation !== undefined) {
        const seed = {
          generation,
          docGuid: event.docGuid,
          update,
          receipt: event.seedCoverage,
          ...(event.publishedSeq === undefined
            ? {}
            : { publishedSeq: event.publishedSeq }),
        };
        watch.latest = seed;
        watch.resolve?.(seed);
        watch.resolve = null;
      }
    }
    if (outcome === "filed-cold") {
      // Nothing materialised, so nothing is bound and nothing local can have
      // diverged. Availability alone.
      availabilityByRoom.set(event.artifactRoomId, "ready");
      publishAvailability();
      return;
    }
    // A newly materialized doc is a new fragment identity, so the editor has to
    // rebind. For an already-bound replica the binding is deliberately left
    // alone: the editor stays mounted and user typing is uninterrupted.
    if (outcome === "seeded") invalidateBindings();
    availabilityByRoom.set(event.artifactRoomId, "ready");
    // Ungated: `seeded` bumped the binding epoch, and a re-seed can leave the
    // availability map identical while the fragment identity behind it changed.
    publishAvailabilityUngated();
    publishDivergence();
    // The snapshot may have been what cleared this replica's last local
    // divergence, so re-test the linger arm here: without it a room whose
    // editor closed while it was still dirty would stay materialized for the
    // rest of the session.
    tier.scheduleCooldownCheck(event.artifactRoomId);
  }

  function applyAvailability(
    artifactRoomId: string,
    availability: EpicArtifactRoomAvailability,
    retryingNamedBody: boolean,
  ): void {
    const current = availabilityByRoom.get(artifactRoomId);
    const clearedSync =
      availability !== "ready" && bodySyncingByRoom.has(artifactRoomId);
    // A retry still owes the leased editor a seed. After a terminal refusal
    // only local edits or an admitted carry need the worker replica.
    const retain =
      retryingNamedBody &&
      (availability === "retrying"
        ? tier.holdsBody(artifactRoomId)
        : tier.holdsBodyWork(artifactRoomId));
    if (retain && current === "ready" && availability === "retrying") return;
    if (availability !== "ready") {
      // Unconditional, even when availability is unchanged: the local replica
      // is invalid the moment the host says the room is not ready, and the next
      // snapshot rebuilds it.
      if (!retain) {
        tier.invalidate(
          artifactRoomId,
          retryingNamedBody && availability === "retrying",
        );
        readOnlyByRoom.delete(artifactRoomId);
      }
      bodySyncingByRoom.delete(artifactRoomId);
      bodyGenerationByRoom.delete(artifactRoomId);
      authorityProofByRoom.delete(artifactRoomId);
      invalidateTakeoverSeed(artifactRoomId, availability === "unavailable");
    }
    // No publish at all when nothing moved. The closure returned the previous
    // state object from its updater here, which zustand reads as "no change"
    // and skips the notification round entirely - not merely a render the
    // selectors would have skipped.
    if (current === availability) {
      if (clearedSync) publishAvailability();
      return;
    }
    if (availability !== "ready") invalidateBindings();
    availabilityByRoom.set(artifactRoomId, availability);
    // Ungated for the same reason: a room leaving `ready` invalidates bindings,
    // and if no artifact names it yet the derived map is unchanged - but the
    // epoch bump still has to reach the consumer.
    publishAvailabilityUngated();
    publishDivergence();
  }

  function applyBodyAttachment(
    event: Extract<EpicRoomEvent, { kind: "room-body-attachment" }>,
  ): void {
    const { artifactRoomId, state } = event;
    if (event.heldRetry === undefined) heldRetries.delete(artifactRoomId);
    else heldRetries.set(artifactRoomId, event.heldRetry);
    if (state === "reset" || state === "released") {
      if (sources.retainBodySyncOnSeed === true)
        bodySyncingByRoom.delete(artifactRoomId);
      bodyGenerationByRoom.delete(artifactRoomId);
      authorityProofByRoom.delete(artifactRoomId);
      invalidateTakeoverSeed(artifactRoomId, state === "released");
      tier.abandonPendingReceipt(artifactRoomId);
    }
    if (state === "pending" || state === "reset") {
      reconnectingByRoom.add(artifactRoomId);
    } else {
      reconnectingByRoom.delete(artifactRoomId);
    }
    publishAvailability();
    if (state === "live") tier.flushPending(artifactRoomId);
  }

  function applyBodySync(
    artifactRoomId: string,
    state: "syncing" | "synced",
  ): void {
    // A pool may state an already-known outstanding head before its first
    // seed. Preserve it until the subsequent post-seed statement.
    if (
      availabilityByRoom.get(artifactRoomId) !== "ready" &&
      !(sources.retainBodySyncOnSeed === true && state === "syncing")
    )
      return;
    if (state === "syncing") {
      bodySyncingByRoom.add(artifactRoomId);
    } else {
      bodySyncingByRoom.delete(artifactRoomId);
    }
    // GATED: a repeat of the state already shown changes nothing, and the
    // binding epoch is untouched - the doc behind the editor is the same one.
    publishAvailability();
  }

  return {
    planeId: EPIC_ROOMS_PLANE_ID,
    dataClass: "doc",
    sink,

    apply(event: EpicRoomEvent): ReplicaApplyOutcome {
      if (isDisposed()) return { kind: "ignored", reason: "disposed" };
      observedAtMs = environment.clock.now();
      noteChainEvidence(event);
      switch (event.kind) {
        case "room-snapshot":
          applySnapshot(event);
          break;
        case "room-update":
          if (event.docGuid !== null && event.publishedSeq !== undefined)
            tier.noteSavedEdits(
              event.artifactRoomId,
              event.docGuid,
              event.publishedSeq,
              event.update,
            );
          tier.applyUpdate(
            event.artifactRoomId,
            event.update,
            event.hostStateVectorBase64,
            event.docGuid,
          );
          raisePublishedSeq(
            event.artifactRoomId,
            event.docGuid,
            event.publishedSeq,
          );
          break;
        case "room-coverage":
          tier.applyCoverage(
            event.artifactRoomId,
            event.coverageStateVectorBase64,
            event.docGuid,
            event.publishedSeq,
          );
          break;
        case "room-placed-refused":
          tier.startOverAfterRefusal(
            event.artifactRoomId,
            event.docGuid,
            event.placedId,
          );
          break;
        case "room-awareness":
          tier.applyAwareness(event.artifactRoomId, event.frame);
          break;
        case "room-availability":
          applyAvailability(
            event.artifactRoomId,
            event.availability,
            event.retryingNamedBody === true,
          );
          break;
        case "room-body-attachment":
          applyBodyAttachment(event);
          break;
        case "room-body-sync":
          applyBodySync(event.artifactRoomId, event.state);
          break;
        case "room-reconnected":
          reconnectsByRoom.set(
            event.artifactRoomId,
            (reconnectsByRoom.get(event.artifactRoomId) ?? 0) + 1,
          );
          publishAvailability();
          break;
      }
      noteStatedPosition(event);
      // Body-lane frames carry no replica cursor - see `plane-freshness.ts`.
      return { kind: "applied", cursor: null };
    },

    project(): void {
      sink.publish({
        artifactRooms: sink.read().artifactRooms,
        bindingEpoch: bindingEpoch.current(),
      });
    },

    watermark: () => null,

    freshness(): ClassFreshness {
      return deriveClassFreshness({
        planeId: EPIC_ROOMS_PLANE_ID,
        dataClass: "doc",
        session,
        observedAtMs,
      });
    },

    /**
     * The ONE reset entry point, for both an authority-driven replacement and a
     * locally requested reseed. They behave identically here - every live doc is
     * torn down and availability empties either way - and differ only in what
     * may be claimed about why, which is what the cause's `origin` carries.
     */
    reset(cause: ReplicaResetCause): void {
      const endsWriteBinding =
        cause.origin === "authority" &&
        (cause.reason === "host-repointed" ||
          cause.reason === "security-epoch-changed" ||
          cause.reason === "manifest-changed");
      resetInternal(
        !endsWriteBinding,
        cause.origin === "authority" &&
          cause.reason === "security-epoch-changed",
      );
    },

    dispose(): void {
      cancelTakeoverSeedReads();
      tier.dispose();
    },

    invalidateBindings,
    publishedSeq: (artifactRoomId) =>
      currentProof(artifactRoomId)?.publishedSeq,
    readTakeoverSeed,
    seedReceipts(artifactId, docGuid) {
      const proof = currentProof(artifactId);
      return proof?.docGuid === docGuid ? proof.receipts : null;
    },
    cancelTakeoverSeedReads,
    isOnChain: (artifactRoomId) => roomsOnChain.has(artifactRoomId),
    noteBodyMoved: noteOnChain,

    scheduleBindingInvalidation(): void {
      if (isDisposed() || bindingBumpScheduled) return;
      bindingBumpScheduled = true;
      environment.scheduler.scheduleMicrotask(() => {
        bindingBumpScheduled = false;
        if (isDisposed()) return;
        invalidateBindings();
        sink.publish({
          artifactRooms: sink.read().artifactRooms,
          bindingEpoch: bindingEpoch.current(),
        });
      });
    },

    acquireLease: (artifactRoomId) => tier.acquireSync(artifactRoomId),

    republishAvailability: () => {
      if (isDisposed()) return;
      publishAvailability();
    },

    availabilityOfArtifact: (artifactId) =>
      sink.read().artifactRooms.stateByArtifactId[artifactId] ?? "unavailable",

    dropAllOnViewerDowngrade(): boolean {
      const hadRoomState =
        availabilityByRoom.size > 0 || bodySyncingByRoom.size > 0;
      tier.clearAllPending("permission-loss");
      tier.destroyAll(false);
      // Clear the retained maps as well as the published projection so a later
      // `republishAvailability` cannot resurrect bodies that were just dropped.
      availabilityByRoom.clear();
      bodySyncingByRoom.clear();
      readOnlyByRoom.clear();
      reconnectingByRoom.clear();
      heldRetries.clear();
      bodyGenerationByRoom.clear();
      authorityProofByRoom.clear();
      cancelTakeoverSeedReads();
      if (!hadRoomState) return false;
      invalidateBindings();
      sink.publish({
        artifactRooms: emptyArtifactRooms(),
        bindingEpoch: bindingEpoch.current(),
      });
      return true;
    },
  };
}
