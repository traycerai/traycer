/**
 * The optimistic metadata overlay's retained state: what this client has
 * stamped, which plane each chain rides, and when a landed entry stops winning.
 *
 * Re-homed from the open-epic closure - three collections and eight closures.
 * The pure applier (`pending-metadata-overlay.ts`) never moved; it was already
 * a projector INPUT with no store coupling. What moved is the mutable half that
 * lived beside a websocket, together with the timer that bounds it, which now
 * arrives through the injected environment instead of `window`.
 *
 * The map is the projector's INPUT, folded into the published slices at
 * projection time. Keeping it out of the published projection is what stops
 * every mutation costing two publishes - one for the pending map and one for
 * the projection it forces - with a frame between them where the row is
 * neither old nor new.
 */
import type {
  RuntimeEnvironment,
  RuntimeTimer,
} from "@traycer-clients/shared/replica-runtime";
import type { DeleteAdoptionWitness } from "./epic-write-adoption-baseline";
import type { DeletedArtifactProjection } from "../types";
import type {
  DeadPendingMutation,
  PendingMetadataMutation,
  PendingMetadataOverlay,
  PendingMetadataValue,
  PendingOverlayAuthoritativeState,
} from "../pending-metadata-overlay";
import {
  authoritativeValueFor,
  mutationNodeId,
  mutationTarget,
} from "../pending-metadata-overlay";
import {
  retainedValueSize,
  type RetainedValueSize,
} from "@/stores/replica-memory/retained-value-size";

/** Incremental collection charges avoid rescanning old rename tombstones. */
class RetainedMap<Key, Value> extends Map<Key, Value> {
  private rawEntryBytes = 0;
  private estimatedEntryBytes = 0;

  constructor(
    private readonly measureEntry: (
      key: Key,
      value: Value,
    ) => RetainedValueSize,
    private readonly onSizeChanged: () => void,
  ) {
    super();
  }

  override set(key: Key, value: Value): this {
    const hadKey = this.has(key);
    const previous = this.get(key);
    const before =
      hadKey && previous !== undefined
        ? this.measureEntry(key, previous)
        : { rawBytes: 0, estimatedHeapBytes: 0 };
    const after = this.measureEntry(key, value);
    this.rawEntryBytes += after.rawBytes - before.rawBytes;
    this.estimatedEntryBytes +=
      after.estimatedHeapBytes - before.estimatedHeapBytes;
    super.set(key, value);
    if (
      before.rawBytes !== after.rawBytes ||
      before.estimatedHeapBytes !== after.estimatedHeapBytes
    ) {
      this.onSizeChanged();
    }
    return this;
  }

  override delete(key: Key): boolean {
    if (!this.has(key)) return false;
    const value = this.get(key);
    if (value === undefined) return false;
    const size = this.measureEntry(key, value);
    this.rawEntryBytes -= size.rawBytes;
    this.estimatedEntryBytes -= size.estimatedHeapBytes;
    super.delete(key);
    this.onSizeChanged();
    return true;
  }

  override clear(): void {
    if (this.size === 0) return;
    super.clear();
    this.rawEntryBytes = 0;
    this.estimatedEntryBytes = 0;
    this.onSizeChanged();
  }

  retainedSize(): RetainedValueSize {
    return {
      rawBytes: 2 + Math.max(0, this.size - 1) + this.rawEntryBytes,
      estimatedHeapBytes: 48 + this.estimatedEntryBytes,
    };
  }
}

class RetainedSet<Value> extends Set<Value> {
  private rawEntryBytes = 0;
  private estimatedEntryBytes = 0;

  constructor(
    private readonly measureEntry: (value: Value) => RetainedValueSize,
    private readonly onSizeChanged: () => void,
  ) {
    super();
  }

  override add(value: Value): this {
    if (this.has(value)) return this;
    const size = this.measureEntry(value);
    this.rawEntryBytes += size.rawBytes;
    this.estimatedEntryBytes += size.estimatedHeapBytes;
    super.add(value);
    this.onSizeChanged();
    return this;
  }

  override delete(value: Value): boolean {
    if (!this.has(value)) return false;
    const size = this.measureEntry(value);
    this.rawEntryBytes -= size.rawBytes;
    this.estimatedEntryBytes -= size.estimatedHeapBytes;
    super.delete(value);
    this.onSizeChanged();
    return true;
  }

  override clear(): void {
    if (this.size === 0) return;
    super.clear();
    this.rawEntryBytes = 0;
    this.estimatedEntryBytes = 0;
    this.onSizeChanged();
  }

  retainedSize(): RetainedValueSize {
    return {
      rawBytes: 2 + Math.max(0, this.size - 1) + this.rawEntryBytes,
      estimatedHeapBytes: 48 + this.estimatedEntryBytes,
    };
  }
}

function mapEntrySize(
  key: RetainedValueSize,
  value: RetainedValueSize,
): RetainedValueSize {
  return {
    rawBytes: key.rawBytes + value.rawBytes + 3,
    estimatedHeapBytes: key.estimatedHeapBytes + value.estimatedHeapBytes + 32,
  };
}

/**
 * How long a LANDED metadata mutation may keep patching the display while its
 * own echo is still missing from the authoritative slices. One full
 * record-poll interval (20s, `HOST_METHOD_POLL_TABLE`) plus refetch slack:
 * past this, `authoritative === baseline` is more plausibly a peer's write
 * back to the old value than a stale slice, and the row wins.
 */
const LANDED_MUTATION_TTL_MS = 30_000;

export interface MetadataOverlaySources {
  readonly environment: RuntimeEnvironment;
  /**
   * Re-publish the projection so a change to the overlay is visible. The doc
   * has not moved, so this is a pure re-projection - the same call the
   * chat-record channel makes when new rows land. A no-op while nothing is
   * attached.
   */
  readonly republish: () => void;
  readonly isProjectorAttached: () => boolean;
  /**
   * Whether this open cycle has a fresh root snapshot. The dead sweep's gate
   * for doc-backed chains; see {@link MetadataOverlayStore.collectDead}.
   */
  readonly hasFreshRootSnapshotForOpenCycle: () => boolean;
  /**
   * Whether the record plane CURRENTLY serves `nodeId` to this viewer, using
   * the same owner selection the record tables' publish seams use. The raw
   * tables deliberately retain every identity's rows - a collaborator may hold
   * the SAME `chatId` - and a row the projector never served cannot be
   * provenance for a mutation the user made against the visible one. Testing
   * bare-id membership here shipped once and misclassified a doc-only legacy
   * chat as registry-backed off a collaborator's invisible same-id row.
   */
  readonly recordPlaneServesNode: (nodeId: string) => boolean;
  readonly isDisposed: () => boolean;
  readonly onReconciled: (
    requestId: string,
    outcome: "echo" | "superseded",
    via: "authoritative-projection" | "landed-overlay-ttl",
  ) => void;
  readonly onRetainedStateChanged?: (size: RetainedValueSize) => void;
}

export type MetadataMutationSource = "queue" | "standalone";

export interface MetadataOverlayStore {
  /** The map the projector folds in. Live reference, read at projection time. */
  overlay(): PendingMetadataOverlay;
  acknowledgedReparents(): PendingMetadataOverlay;
  /** Retained collections, including rename tombstones and timers. */
  retainedSize(): RetainedValueSize;
  /** Capture provenance for every retained mutation the record plane backs. */
  markRegistryBacked(): void;
  /** Stamp a mutation, mark its chain's provenance, and republish. */
  stamp(mutation: PendingMetadataMutation): string;
  /** Keep an ambiguous post-send outcome until an echo or the bounded TTL. */
  markUnknownOutcome(requestId: string): boolean;
  /**
   * Turn an ambiguous entry back into an ordinary pending overlay before the
   * user's explicit retry. Its existing timer may remain armed: while this
   * entry is unlanded the chain rule re-arms instead of expiring it.
   */
  markUnknownOutcomeRetrying(requestId: string): boolean;
  retire(requestId: string, outcome: "landed" | "failed"): boolean;
  beginWriteSend(requestId: string, sentTitle: string | null): void;
  finishWriteSend(requestId: string): "held" | "transferred" | null;
  interruptWriteSend(): void;
  hasHeldWrite(): boolean;
  beginDelete(
    commandId: string,
    captureWitness: () => DeleteAdoptionWitness | null,
  ): void;
  finishDelete(commandId: string, confirmed: boolean): void;
  invalidateDeleteAssociations(): void;
  /**
   * The AUTHORITATIVE value a new mutation should record as its baseline.
   *
   * The projection is OVERLAID - the projector folds the overlay in - so the
   * currently displayed value is not authoritative whenever something is
   * already in flight for this node. When a chain exists, its first element
   * already captured the authoritative value and the host has not moved (if it
   * had, that chain would have been dropped at projection time), so reusing
   * that baseline is both correct and the only reading available here. With no
   * chain, nothing is overlaid and the projected value IS authoritative.
   *
   * One validated queued successor can take over a held overlay entry for
   * its field. Its baseline is the raw target already observed for that entry.
   */
  baselineFor<Value extends PendingMetadataValue>(
    kind: PendingMetadataMutation["kind"],
    nodeId: string | null,
    projected: Value,
    source: MetadataMutationSource,
  ): Value;
  /** Record the last-stamped rename for a node. See {@link isLatestRenameStamp}. */
  recordRenameStamp(nodeId: string, requestId: string): void;
  /**
   * Whether `requestId` is the LAST-STAMPED rename for its node - the guard the
   * persisted canvas-tab snapshot writes on.
   *
   * Deliberately answered from a stamp TOMBSTONE rather than the live chain: a
   * successful rename's own echo can reach the replica before its RPC settles,
   * and the dead sweep then removes the chain as an off-anchor move - a
   * chain-membership answer would refuse the only persisted-tab write of a
   * rename that SUCCEEDED. The tombstone survives the sweep, so the only acks
   * it refuses are ones a newer stamp genuinely superseded.
   */
  isLatestRenameStamp(nodeId: string, requestId: string): boolean;
  /** The projector's `onDeadMutations` sink. */
  collectDead(
    outcomes: readonly DeadPendingMutation[],
    state: PendingOverlayAuthoritativeState,
  ): void;
  /**
   * Drop landed entries when the transport detaches but the replica is
   * retained. Their sweep runs inside full projections, and a detached
   * projector never projects again, so a landed stamp would sit in the map for
   * the life of the retained handle waiting for an echo the closed stream
   * cannot deliver. Un-landed entries stay - their RPC promise still owns a
   * terminal retire.
   */
  dropLandedOnDetach(): void;
  clear(): void;
}

interface DeleteAssociation {
  readonly deleteId: string;
  readonly rootId: string;
  readonly artifact: DeleteAdoptionWitness["artifact"];
  readonly expectedParentId: string | null | undefined;
  readonly confirmed: boolean;
  readonly removalSeen: boolean;
  readonly expiryDue: boolean;
}

function matchesDeletedField(
  association: DeleteAssociation,
  mutation: PendingMetadataMutation,
  removed: DeletedArtifactProjection,
): boolean {
  if (
    removed.kind !== association.artifact.kind ||
    (removed.createdAt !== undefined &&
      removed.createdAt !== association.artifact.createdAt) ||
    (association.expectedParentId !== undefined &&
      removed.parentId !== undefined &&
      removed.parentId !== association.expectedParentId)
  ) {
    return false;
  }
  switch (mutation.kind) {
    case "rename":
      return removed.title === mutation.title;
    case "status":
      return removed.status === null || removed.status === mutation.status;
    case "reparent":
      return (
        removed.parentId === undefined || removed.parentId === mutation.parentId
      );
    case "delete":
    case "epic-title":
      return false;
  }
}

export function createMetadataOverlayStore(
  sources: MetadataOverlaySources,
): MetadataOverlayStore {
  const {
    environment,
    republish,
    isProjectorAttached,
    hasFreshRootSnapshotForOpenCycle,
    recordPlaneServesNode,
    isDisposed,
    onReconciled,
    onRetainedStateChanged,
  } = sources;

  let sizeNotificationQueued = false;
  const noteRetainedChange = (): void => {
    if (sizeNotificationQueued || onRetainedStateChanged === undefined) return;
    sizeNotificationQueued = true;
    environment.scheduler.scheduleMicrotask(() => {
      sizeNotificationQueued = false;
      if (!isDisposed()) onRetainedStateChanged(retainedSize());
    });
  };

  const stringSetEntrySize = (value: string): RetainedValueSize => {
    const size = retainedValueSize(value);
    return {
      rawBytes: size.rawBytes,
      estimatedHeapBytes: size.estimatedHeapBytes + 24,
    };
  };

  /**
   * Metadata mutations stamped by this client and not yet answered, keyed by
   * client request id.
   *
   * A `Map` because order is semantic: two renames of one row must apply in
   * the order the user made them.
   */
  const pending = new RetainedMap<string, PendingMetadataMutation>(
    (requestId, mutation) =>
      mapEntrySize(retainedValueSize(requestId), retainedValueSize(mutation)),
    noteRetainedChange,
  );
  let writeSend: {
    mutation: PendingMetadataMutation;
    phase: "sending" | "held" | "transferred";
  } | null = null;

  function finishWriteSend(requestId: string): "held" | "transferred" | null {
    if (writeSend?.mutation.requestId !== requestId) return null;
    const { phase } = writeSend;
    writeSend = null;
    return phase === "sending" ? null : phase;
  }

  function interruptWriteSend(): void {
    const sending = writeSend;
    writeSend = null;
    if (sending !== null && sending.phase !== "sending") {
      onReconciled(
        sending.mutation.requestId,
        "superseded",
        "authoritative-projection",
      );
    }
  }

  function observesWriteTarget(
    state: PendingOverlayAuthoritativeState,
    mutation: PendingMetadataMutation,
  ): boolean {
    const observed = authoritativeValueFor(
      state,
      mutation.kind,
      mutationNodeId(mutation),
      "artifacts",
    );
    return observed.found && observed.value === mutationTarget(mutation);
  }

  function deferWriteSupersession(
    mutation: PendingMetadataMutation,
    state: PendingOverlayAuthoritativeState,
  ): boolean {
    const sending = writeSend;
    if (
      sending?.mutation !== mutation ||
      !observesWriteTarget(state, mutation)
    ) {
      return false;
    }
    const nodeId = mutationNodeId(mutation);
    for (const entry of pending.values()) {
      if (
        entry !== mutation &&
        entry.kind === mutation.kind &&
        mutationNodeId(entry) === nodeId
      ) {
        return false;
      }
    }
    // Only the unary can confirm this write. Retain the singleton until
    // it answers or its authoritative observation changes.
    sending.phase = "held";
    return true;
  }
  const deleteAssociations = new RetainedMap<string, DeleteAssociation>(
    (requestId, association) =>
      mapEntrySize(
        retainedValueSize(requestId),
        retainedValueSize(association),
      ),
    noteRetainedChange,
  );
  /** Ambiguous sends temporarily use the landed chain's echo/TTL machinery. */
  const unknownOutcomeRequestIds = new RetainedSet<string>(
    stringSetEntrySize,
    noteRetainedChange,
  );
  /** One active landed/ambiguous expiry per request id. */
  const landedExpiryByRequestId = new RetainedMap<string, RuntimeTimer>(
    (requestId) =>
      mapEntrySize(retainedValueSize(requestId), {
        rawBytes: 2,
        estimatedHeapBytes: 64,
      }),
    noteRetainedChange,
  );

  /**
   * The last-stamped rename request per node, SURVIVING the chain: the dead
   * sweep deletes a chain whose row moved off-anchor, and a successful
   * rename's own echo arriving before its RPC settles is exactly such a move.
   * The persisted-tab snapshot guard has to tell "an older rename of ours
   * acked after a newer one" (skip the write) from "our only rename's echo
   * beat its ack" (write) - chain membership cannot, because the chain is gone
   * in both. Entries are overwritten per node and cleared at dispose; request
   * ids are never reused, so a stale tombstone can only ever refuse a write,
   * never misattribute one.
   */
  const latestRenameStampByNode = new RetainedMap<string, string>(
    (nodeId, requestId) =>
      mapEntrySize(retainedValueSize(nodeId), retainedValueSize(requestId)),
    noteRetainedChange,
  );

  /**
   * Mutations OBSERVED to target a record-plane row, by client request id.
   *
   * Membership is decided by {@link markRegistryBacked} while the evidence
   * exists - a record row for the node that the OWNER SELECTION would actually
   * serve to this viewer - and is STICKY: a registry row disappearing is itself
   * a record-plane judgment (that plane keeps moving through a root reconnect),
   * so it must not downgrade the chain back to doc authority at exactly the
   * moment the dead sweep needs to honor the disappearance.
   *
   * The fact is CHAIN-WIDE and stored chain-wide: one marked member marks every
   * current sibling AND every sibling stamped later (the marking pass
   * propagates), so a mutation begun after the record row disappeared - against
   * the doc fallback the union still serves - carries its chain's provenance
   * itself rather than borrowing it from an older sibling that a
   * partially-processed dead batch might already have deleted. Request ids are
   * never reused, so an id left behind by a deleted entry can never mislabel a
   * future chain - the deletes at the map's removal sites are hygiene, not
   * correctness.
   */
  const registryBackedRequestIds = new RetainedSet<string>(
    stringSetEntrySize,
    noteRetainedChange,
  );

  const retainedSize = (): RetainedValueSize => {
    const collections = [
      pending.retainedSize(),
      deleteAssociations.retainedSize(),
      unknownOutcomeRequestIds.retainedSize(),
      landedExpiryByRequestId.retainedSize(),
      latestRenameStampByNode.retainedSize(),
      registryBackedRequestIds.retainedSize(),
    ];
    return {
      rawBytes: collections.reduce((sum, size) => sum + size.rawBytes, 0),
      // The collection objects and the small size-tracking closures
      // remain live even when no metadata mutation is pending.
      estimatedHeapBytes:
        256 +
        collections.reduce((sum, size) => sum + size.estimatedHeapBytes, 0),
    };
  };

  const chainKeyOf = (kind: string, nodeId: string): string =>
    `${kind}\u001f${nodeId}`;

  /**
   * Capture record-plane provenance for every retained mutation whose CHAIN
   * the record plane serves to this viewer. Runs at stamp time and from both
   * record publish seams - the ONE writer each raw table has - so a row already
   * present at begin and a row arriving mid-flight both mark the chain while
   * the row is still there to prove it.
   *
   * Two passes because the fact is chain-wide: a chain counts as
   * registry-backed if ANY member is already marked (stickiness surviving the
   * row's disappearance) or the node currently has a visible record row, and
   * then EVERY member is marked - including one stamped after the row
   * disappeared, which inherits the chain's provenance here at its own stamp.
   */
  function markRegistryBacked(): void {
    if (pending.size === 0) return;
    const markedChains = new Set<string>();
    for (const mutation of pending.values()) {
      if (mutation.kind === "epic-title") continue;
      const key = chainKeyOf(mutation.kind, mutation.nodeId);
      if (markedChains.has(key)) continue;
      if (
        registryBackedRequestIds.has(mutation.requestId) ||
        recordPlaneServesNode(mutation.nodeId)
      ) {
        markedChains.add(key);
      }
    }
    if (markedChains.size === 0) return;
    for (const mutation of pending.values()) {
      if (mutation.kind === "epic-title") continue;
      if (markedChains.has(chainKeyOf(mutation.kind, mutation.nodeId))) {
        registryBackedRequestIds.add(mutation.requestId);
      }
    }
  }

  /**
   * Whether a mutation's CHAIN is served by the RECORD plane. Registry rows
   * live in the record tables - state fed by the poll and delta channels, never
   * cleared by a root reconnect - so their authority does not ride the root doc
   * snapshot the way artifact rows and the epic title do. The dead sweep's
   * snapshot gate reads this to decide which plane's judgment it may trust
   * while the replacement doc is still unseeded.
   *
   * Chain-level, not entry-level: the sweep reports whole chains, and one
   * member observed against a record row is provenance for all of them - a
   * split verdict would delete half a chain and hand `resolvePendingChain` a
   * remainder whose baseline no longer means anything.
   */
  function isRegistryBackedMutation(
    mutation: PendingMetadataMutation,
  ): boolean {
    if (mutation.kind === "epic-title") return false;
    for (const other of pending.values()) {
      if (other.kind !== mutation.kind) continue;
      if (other.nodeId !== mutation.nodeId) continue;
      if (registryBackedRequestIds.has(other.requestId)) return true;
    }
    return recordPlaneServesNode(mutation.nodeId);
  }

  function settleMutation(
    requestId: string,
    outcome: DeadPendingMutation["outcome"],
    via: "authoritative-projection" | "landed-overlay-ttl",
  ): void {
    landedExpiryByRequestId.get(requestId)?.cancel();
    landedExpiryByRequestId.delete(requestId);
    onReconciled(requestId, outcome, via);
    // A terminal queue callback can re-enter retire and arm a timer.
    landedExpiryByRequestId.get(requestId)?.cancel();
    landedExpiryByRequestId.delete(requestId);
    pending.delete(requestId);
    deleteAssociations.delete(requestId);
    registryBackedRequestIds.delete(requestId);
    unknownOutcomeRequestIds.delete(requestId);
  }

  function deleteMembers(witness: DeleteAdoptionWitness) {
    const members = new Map<
      string,
      {
        readonly artifact: DeleteAdoptionWitness["artifact"];
        readonly expectedParentId: string | null | undefined;
      }
    >();
    for (const { artifact, parentId } of witness.descendants) {
      members.set(artifact.id, { artifact, expectedParentId: parentId });
    }
    members.set(witness.artifact.id, {
      artifact: witness.artifact,
      expectedParentId: undefined,
    });
    return { rootId: witness.artifact.id, members };
  }

  function beginDelete(
    commandId: string,
    captureWitness: () => DeleteAdoptionWitness | null,
  ): void {
    let scope: {
      readonly rootId: string;
      readonly members: ReadonlyMap<
        string,
        Pick<DeleteAssociation, "artifact" | "expectedParentId">
      >;
    } | null = null;
    // An affirmative Delete settles the person's confirmed scope even if a peer
    // removed it during the send. The association starts at dispatch and cannot
    // change a receipt already reconciled before that press crossed the gate.
    for (const [requestId, mutation] of pending) {
      if (
        !mutation.landed ||
        mutation.kind === "delete" ||
        mutation.kind === "epic-title" ||
        unknownOutcomeRequestIds.has(requestId) ||
        registryBackedRequestIds.has(requestId) ||
        deleteAssociations.has(requestId)
      ) {
        continue;
      }
      if (scope === null) {
        const witness = captureWitness();
        if (witness === null) return;
        scope = deleteMembers(witness);
      }
      const member = scope.members.get(mutation.nodeId);
      if (member === undefined) continue;
      deleteAssociations.set(requestId, {
        deleteId: commandId,
        rootId: scope.rootId,
        ...member,
        confirmed: false,
        removalSeen: false,
        expiryDue: false,
      });
    }
  }

  function finishDelete(commandId: string, confirmed: boolean): void {
    const entry = pending.get(commandId);
    if (confirmed && entry?.kind === "delete") {
      const acknowledged = { ...entry, deleteAcknowledged: true as const };
      if (writeSend?.mutation === entry)
        writeSend = { ...writeSend, mutation: acknowledged };
      pending.set(commandId, acknowledged);
    }
    let project = false;
    for (const [requestId, association] of deleteAssociations) {
      if (association.deleteId !== commandId) continue;
      if (confirmed && association.expiryDue) {
        settleMutation(requestId, "echo", "landed-overlay-ttl");
        project = true;
      } else if (confirmed) {
        deleteAssociations.set(requestId, { ...association, confirmed: true });
      } else {
        deleteAssociations.delete(requestId);
        if (association.expiryDue && !association.removalSeen) {
          settleMutation(requestId, "superseded", "landed-overlay-ttl");
          project = true;
        }
      }
      project ||= association.removalSeen;
    }
    if (project) republish();
  }

  function deleteReconciliation(
    mutation: PendingMetadataMutation,
    state: PendingOverlayAuthoritativeState,
  ): "ordinary" | "defer" | "preserve" {
    const association = deleteAssociations.get(mutation.requestId);
    if (association === undefined) return "ordinary";
    const id = association.artifact.id;
    const deletedById = state.deletedArtifacts?.byId;
    if (
      Object.hasOwn(state.artifacts.byId, id) ||
      deletedById === undefined ||
      !Object.hasOwn(deletedById, id) ||
      !matchesDeletedField(association, mutation, deletedById[id])
    ) {
      return "ordinary";
    }
    if (association.confirmed) return "preserve";
    deleteAssociations.set(mutation.requestId, {
      ...association,
      removalSeen: true,
    });
    return "defer";
  }

  function reconcileDeadMutation(
    outcome: DeadPendingMutation,
    mutation: PendingMetadataMutation,
    state: PendingOverlayAuthoritativeState,
    rootFresh: boolean,
  ): DeadPendingMutation | null {
    if (!rootFresh || outcome.outcome !== "superseded") return outcome;
    if (deferWriteSupersession(mutation, state)) return null;
    switch (deleteReconciliation(mutation, state)) {
      case "ordinary":
        return outcome;
      case "defer":
        return null;
      case "preserve":
        return { requestId: outcome.requestId, outcome: "echo" };
    }
  }

  function releaseSurvivingDeleteMembers(
    state: PendingOverlayAuthoritativeState,
  ): void {
    const deletedById = state.deletedArtifacts?.byId;
    for (const [requestId, association] of deleteAssociations) {
      const { id, kind, createdAt } = association.artifact;
      if (!Object.hasOwn(state.artifacts.byId, id)) continue;
      const row = state.artifacts.byId[id];
      const rootGone =
        !Object.hasOwn(state.artifacts.byId, association.rootId) &&
        deletedById !== undefined &&
        Object.hasOwn(deletedById, association.rootId);
      if (
        !association.removalSeen &&
        !rootGone &&
        row.kind === kind &&
        row.createdAt === createdAt
      ) {
        continue;
      }
      // A cascade publishes its removals together. A member still live after
      // the root was removed can no longer qualify under this Delete.
      deleteAssociations.delete(requestId);
      if (association.expiryDue) {
        settleMutation(requestId, "superseded", "landed-overlay-ttl");
      }
    }
  }

  function expireLandedMutation(requestId: string): void {
    const association = deleteAssociations.get(requestId);
    if (association !== undefined && !association.confirmed) {
      landedExpiryByRequestId.get(requestId)?.cancel();
      landedExpiryByRequestId.delete(requestId);
      deleteAssociations.set(requestId, { ...association, expiryDue: true });
      return;
    }
    settleMutation(
      requestId,
      association === undefined ? "superseded" : "echo",
      "landed-overlay-ttl",
    );
  }

  /**
   * Arm (or re-arm) the bounded landed-entry expiry. See the landed arm of
   * {@link retire} for why landed entries expire at all; the CHAIN-SCOPED half
   * lives here, in two rules.
   *
   * While any member of the entry's chain is still un-settled, the timer
   * re-arms: an INTERIOR landed entry is a causal anchor for every later
   * pending member (`resolvePendingChain` anchors a pending chain on baseline
   * plus every landed target), so expiring it would strip the anchor set and
   * the next projection would read the landed value's own echo as off-anchor
   * supersession - terminally killing a chain whose RPC is alive and retryable.
   *
   * Once the whole chain is landed, expiry is owned by the chain's TAIL - the
   * last-STAMPED member, whose target is what the all-landed chain displays -
   * and the tail deletes the ENTIRE chain atomically. Per-entry deletion is
   * wrong here: ACKs settle out of order, so a later-stamped member's timer can
   * fire before an earlier one's, and deleting just that member would re-expose
   * the previous landed target - the display walking BACKWARD through the
   * chain's history as timers fire. A non-tail timer re-arms instead; if the
   * tail is ever retired away (a failed RPC), the next re-armed timer to find
   * itself the tail takes over, at most one TTL later. A sibling's failure or
   * landing never needs to reschedule anything for the same reason.
   */
  function scheduleLandedExpiry(requestId: string): RuntimeTimer {
    landedExpiryByRequestId.get(requestId)?.cancel();
    const timer: RuntimeTimer = environment.scheduler.schedule(
      LANDED_MUTATION_TTL_MS,
      () => {
        if (landedExpiryByRequestId.get(requestId) !== timer) return;
        landedExpiryByRequestId.delete(requestId);
        if (isDisposed()) return;
        const entry = pending.get(requestId);
        if (entry === undefined) return;
        const nodeId = entry.kind === "epic-title" ? null : entry.nodeId;
        const chainRequestIds: string[] = [];
        let chainHasUnsettled = false;
        for (const [id, other] of pending) {
          if (other.kind !== entry.kind) continue;
          const otherId = other.kind === "epic-title" ? null : other.nodeId;
          if (otherId !== nodeId) continue;
          chainRequestIds.push(id);
          if (!other.landed) chainHasUnsettled = true;
        }
        const isTail =
          chainRequestIds[chainRequestIds.length - 1] === requestId;
        if (chainHasUnsettled || !isTail) {
          scheduleLandedExpiry(requestId);
          return;
        }
        for (const id of chainRequestIds) {
          expireLandedMutation(id);
        }
        republish();
      },
    );
    landedExpiryByRequestId.set(requestId, timer);
    return timer;
  }

  return {
    beginWriteSend(requestId, sentTitle) {
      const mutation = pending.get(requestId);
      // A title can only hold if its normalized stamp and wire intent agree.
      // The projection still has to match that same value before we defer.
      writeSend =
        mutation !== undefined &&
        !mutation.landed &&
        (sentTitle === null || mutationTarget(mutation) === sentTitle)
          ? { mutation, phase: "sending" }
          : null;
    },

    finishWriteSend,
    beginDelete,
    finishDelete,
    invalidateDeleteAssociations() {
      for (const [requestId, association] of deleteAssociations) {
        if (association.expiryDue) {
          settleMutation(requestId, "superseded", "landed-overlay-ttl");
        }
      }
      deleteAssociations.clear();
    },
    interruptWriteSend,
    hasHeldWrite: () => writeSend !== null && writeSend.phase !== "sending",
    overlay: () => pending,
    acknowledgedReparents: () =>
      new Map(
        [...pending.entries()].filter(
          ([id, entry]) =>
            entry.kind === "reparent" &&
            entry.landed &&
            !unknownOutcomeRequestIds.has(id),
        ),
      ),
    retainedSize,

    markRegistryBacked,

    stamp(mutation) {
      pending.set(mutation.requestId, mutation);
      // Provenance is captured while the record row exists - a node the record
      // plane serves right now marks its chain registry-backed for the dead
      // sweep's plane-aware gate, stickily.
      markRegistryBacked();
      republish();
      return mutation.requestId;
    },

    markUnknownOutcome(requestId) {
      if (finishWriteSend(requestId) === "transferred") {
        // The transfer removed the predecessor's stamp but retained its
        // matching raw observation. collectDead and control events invalidate
        // that hold if the observation stops matching or loses authority.
        onReconciled(requestId, "echo", "authoritative-projection");
        return true;
      }
      const entry = pending.get(requestId);
      if (entry === undefined || entry.landed) return false;
      // This is NOT an ACK. The target becomes a provisional causal anchor so
      // an authoritative value equal to it can close the ambiguous command,
      // while the same retained 30s bound prevents a stale overlay from
      // outranking the row indefinitely when no echo arrives.
      unknownOutcomeRequestIds.add(requestId);
      pending.set(requestId, { ...entry, landed: true });
      scheduleLandedExpiry(requestId);
      republish();
      return true;
    },

    markUnknownOutcomeRetrying(requestId) {
      const entry = pending.get(requestId);
      if (
        entry === undefined ||
        !entry.landed ||
        !unknownOutcomeRequestIds.delete(requestId)
      ) {
        return false;
      }
      landedExpiryByRequestId.get(requestId)?.cancel();
      landedExpiryByRequestId.delete(requestId);
      pending.set(requestId, { ...entry, landed: false });
      republish();
      return true;
    },

    /**
     * `"failed"` is the simple half: the patch is layered over the
     * authoritative value, so deleting the entry reveals whatever the host
     * actually has. Nothing is written back - see the module doc on
     * `pending-metadata-overlay.ts`, and do not reintroduce a restore path.
     * Only TERMINAL failures; a retryable transport error must leave the row
     * pending, or the title flaps for the length of the retry.
     *
     * `"landed"` does NOT delete: the ack is causal proof the host holds this
     * value, which the row-wins rule needs to tell our own echo from a peer's
     * write, and which keeps the display honest while the record slice is still
     * stale (deleting here would snap a successful rename back to the old title
     * until the refetch landed). The projection's dead sweep forgets the entry
     * once the row catches up or a peer overwrites it.
     */
    retire(requestId, outcome) {
      const entry = pending.get(requestId);
      if (entry === undefined) return false;
      unknownOutcomeRequestIds.delete(requestId);
      // A landed outcome is only worth KEEPING while the projector can still
      // observe the echo that sweeps it. Detached (a retained buffer), the
      // display is frozen and no projection will ever run again - a kept entry
      // would just sit in the map for the handle's life, so delete on both
      // outcomes there.
      if (outcome === "failed" || !isProjectorAttached()) {
        landedExpiryByRequestId.get(requestId)?.cancel();
        landedExpiryByRequestId.delete(requestId);
        pending.delete(requestId);
        deleteAssociations.delete(requestId);
        registryBackedRequestIds.delete(requestId);
      } else {
        pending.set(requestId, { ...entry, landed: true });
        // The bounded half of the landed contract. The ack proves the host HELD
        // this value, but value equality is the only reconciliation the sweep
        // has, and it cannot tell "the slice has not caught up to our write
        // yet" from "a peer moved the row BACK to the baseline value after our
        // write" - both read as authoritative === baseline. Unbounded, the
        // wrong guess hides the peer's write for the rest of the session. So a
        // landed entry outranks a baseline-valued row only while our own echo
        // could still plausibly be in flight - one full record-poll interval
        // (20s) plus refetch slack - and past that the row wins. If the slice
        // was merely stale (a run of failed polls), the brief regression is
        // honest and the next successful poll re-serves our value anyway.
        // Expiry is CHAIN-SCOPED (see `scheduleLandedExpiry`).
        scheduleLandedExpiry(requestId);
      }
      republish();
      return true;
    },

    baselineFor<Value extends PendingMetadataValue>(
      kind: PendingMetadataMutation["kind"],
      nodeId: string | null,
      projected: Value,
      source: MetadataMutationSource,
    ): Value {
      const sending = writeSend;
      if (
        sending !== null &&
        sending.phase !== "sending" &&
        sending.mutation.kind === kind &&
        mutationNodeId(sending.mutation) === nodeId
      ) {
        if (
          sending.phase === "held" &&
          source === "queue" &&
          pending.delete(sending.mutation.requestId)
        ) {
          registryBackedRequestIds.delete(sending.mutation.requestId);
          // The raw observation already covers this entry. The send still
          // owns its outcome even after the successor takes its baseline.
          sending.phase = "transferred";
          return mutationTarget(sending.mutation) as Value;
        }
        // A standalone write or a second successor ends this transfer.
        interruptWriteSend();
      }
      for (const mutation of pending.values()) {
        if (mutation.kind !== kind) continue;
        if (mutationNodeId(mutation) !== nodeId) continue;
        return mutation.baseline as Value;
      }
      return projected;
    },

    recordRenameStamp(nodeId, requestId) {
      latestRenameStampByNode.set(nodeId, requestId);
    },

    isLatestRenameStamp: (nodeId, requestId) =>
      latestRenameStampByNode.get(nodeId) === requestId,

    /**
     * The dead sweep: a full projection proved these chains finished (row
     * caught up to the acked value, or a peer overwrote it). Deletion only - NO
     * republish - a dead chain already displays the authoritative value, and a
     * republish here would recurse into the projection that reported it.
     *
     * Gated on the open cycle's root snapshot, because a projection can run
     * against a replica that holds no authority yet: a fresh-snapshot request
     * swaps in a brand-new EMPTY `Y.Doc` and the projector full-projects it
     * before the replacement snapshot lands, and record ingests can force full
     * projections inside that same window. Against that state every doc-backed
     * row reads as deleted and the epic title as "", so honoring the report
     * would terminally retire chains whose RPCs are alive and retryable. While
     * the flag is down the report is ignored; the snapshot's own full
     * projection re-runs the sweep against real state the moment it lands, and
     * the landed-entry TTL bounds the map meanwhile.
     *
     * The gate is PLANE-AWARE: it protects only chains whose authority rides
     * the doc (artifact rows, the epic title, a doc-only legacy chat). A
     * registry-backed chat is judged against record rows the
     * reconnect never touched, and its record plane keeps moving through the
     * window - suppressing ITS death lets a supersession verdict (row moved
     * off-anchor) sit retained until a later record revisits the chain's
     * baseline value, where the stale intent would resurrect. A deadness
     * computed entirely from live registry state is honored regardless of the
     * flag. Which plane a chain rides is the STICKY, owner-selected provenance
     * above, not a bare-id scan of the raw tables.
     *
     * Classification runs to completion BEFORE any deletion: the plane lookup
     * is chain-level, so deleting one member (and its provenance mark)
     * mid-batch would change a later sibling's verdict - honoring half a chain
     * and suppressing the rest, leaving a remainder whose baseline no longer
     * means anything.
     */
    collectDead(outcomes, state) {
      const rootFresh = hasFreshRootSnapshotForOpenCycle();
      if (
        writeSend !== null &&
        writeSend.phase !== "sending" &&
        (!rootFresh || !observesWriteTarget(state, writeSend.mutation))
      ) {
        interruptWriteSend();
      }
      const honored: DeadPendingMutation[] = [];
      for (const outcome of outcomes) {
        const mutation = pending.get(outcome.requestId);
        if (mutation === undefined) continue;
        if (!rootFresh && !isRegistryBackedMutation(mutation)) {
          continue;
        }
        const reconciled = reconcileDeadMutation(
          outcome,
          mutation,
          state,
          rootFresh,
        );
        if (reconciled !== null) honored.push(reconciled);
      }
      for (const outcome of honored) {
        settleMutation(
          outcome.requestId,
          outcome.outcome,
          "authoritative-projection",
        );
      }
      if (rootFresh) releaseSurvivingDeleteMembers(state);
    },

    dropLandedOnDetach() {
      deleteAssociations.clear();
      for (const [requestId, entry] of pending) {
        if (entry.landed && !unknownOutcomeRequestIds.has(requestId)) {
          landedExpiryByRequestId.get(requestId)?.cancel();
          landedExpiryByRequestId.delete(requestId);
          pending.delete(requestId);
          registryBackedRequestIds.delete(requestId);
        }
      }
    },

    clear() {
      writeSend = null;
      deleteAssociations.clear();
      for (const timer of landedExpiryByRequestId.values()) timer.cancel();
      landedExpiryByRequestId.clear();
      pending.clear();
      registryBackedRequestIds.clear();
      unknownOutcomeRequestIds.clear();
      latestRenameStampByNode.clear();
    },
  };
}
