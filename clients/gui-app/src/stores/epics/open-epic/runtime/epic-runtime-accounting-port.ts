/**
 * A worker import would create a second accountant. Keep the process-wide
 * books, holder IDs and runtime token on main. The runtime reports what it
 * holds without naming holders or sending the token across threads.
 */
import type {
  EvictionOutcome,
  RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import type { EpicReplicaProjectionCounts } from "@/stores/replica-memory/epic-replica-budget";

/**
 * An {@link EvictionOutcome} that can also say "accepted, not yet performed".
 *
 * Zero reclaimed bytes can mean that everything is pinned or that the worker
 * has yet to demote a document. Report deferred bytes here so the book does
 * not request the same overage from the next epic. Other tiers need no
 * deferral field.
 */
export interface HotDocEvictionOutcome extends EvictionOutcome {
  /**
   * Bytes whose demotion was ACCEPTED and dispatched, but whose freeing has
   * not happened yet. Zero for an in-process tier, which does the work before
   * it returns and reports it as `reclaimedBytes`.
   *
   * Not a subset of `reclaimedBytes` and not added to it: these bytes are a
   * promise, and the settlements that follow are what make them real. A caller
   * may treat them as spoken for when deciding whom ELSE to ask, and must not
   * treat them as recovered.
   */
  readonly deferredBytes: number;
}

/**
 * Reconciliation is synchronous, so the main-thread proxy reads cached
 * worker reports. It requests demotion in the worker and reports zero bytes
 * reclaimed. Later settlements update the accounting books.
 */
export interface EpicRuntimeAccountingSource {
  /** Rooms currently resident as live `Y.Doc`s. */
  materializedRoomIds(): readonly string[];
  /**
   * Evict cold-first until `overBytes` is recovered, and report what was
   * freed and what refused to be.
   *
   * The `protectedBytesByKind` half is not decoration: it is the only
   * explanation the accountant ever receives for why a plane is still over its
   * limit, and it is what distinguishes "everything here is pinned" from
   * "there was nothing to free".
   */
  demoteColdestUnpinned(overBytes: number): HotDocEvictionOutcome;
  /** The root replica's settled wire bytes. */
  measureRootBytes(): number;
  /** Raw serialized rows and estimated live heap in this runtime. */
  measureReplicaDataBytes(): {
    readonly rawBytes: number;
    readonly estimatedHeapBytes: number;
  };
  /** Projection row counts, for the memory telemetry surface. */
  projectionCounts(): EpicReplicaProjectionCounts;
}

/**
 * Where the runtime reports its bytes.
 *
 * Keep reports void so workers can push them without waiting for a reply. The
 * books reconcile after root, replica data, projection, cold room and hot
 * document settlements. Hot document releases also trigger reconciliation
 * because they report eviction progress. Provisional charges and command
 * overlay updates skip that work.
 */
export interface EpicRuntimeAccountingPort {
  /**
   * Register the runtime's books and start answering
   * {@link EpicRuntimeAccountingSource} queries. Called once, after the
   * runtime's own state is constructed.
   */
  registerBooks(source: EpicRuntimeAccountingSource): void;
  /**
   * Deregister and release every holder this runtime owns.
   *
   * Detach both tiers and release the book together to prevent leaks.
   */
  unregisterBooks(): void;

  settleRootBytes(bytes: number): void;
  chargeRootProvisional(bytes: number): void;
  settleReplicaDataBytes(rawBytes: number, estimatedHeapBytes: number): void;
  settleMainProjectionBytes(rawBytes: number, estimatedHeapBytes: number): void;
  settleColdRoomBytes(artifactRoomId: string, bytes: number): void;
  settleCommandOverlayBytes(bytes: number): void;
  settleHotDocBytes(artifactRoomId: string, bytes: number): void;
  chargeHotDocProvisional(artifactRoomId: string, bytes: number): void;
  releaseHotDoc(artifactRoomId: string): void;

  /**
   * This tier is about to DISPATCH an eviction rather than perform one, so the
   * zero it is about to return means "later", not "refused".
   *
   * The main-thread accounting bridge must call this from
   * INSIDE its `evict` closure - `reconcile` clears the flag immediately before
   * invoking `evict`, so anything set earlier is erased.
   */
  noteHotDocEvictionDeferred(): void;
}

/** What an implementation needs to name this runtime's holders. */
export interface EpicRuntimeAccountingIdentity {
  readonly hostId: string;
  readonly epicId: string;
  readonly environment: RuntimeEnvironment;
}
