/**
 * The main-thread half of the accounting seam.
 *
 * The worker reports its bytes as pushes; this turns them back into calls on
 * the real, process-backed {@link EpicRuntimeAccountingPort}, so the books see
 * a worker-resident runtime exactly as they see an in-process one. Everything
 * about identity - the runtime token, the book key, the four holder-id families
 * - stays where it already was, inside the process-backed port. Nothing about
 * it crosses the boundary, which is what keeps the one process-wide minter's
 * monopoly a matter of construction rather than discipline.
 *
 * **The interesting direction is inbound.** The accountant asks
 * {@link EpicRuntimeAccountingSource}'s four questions SYNCHRONOUSLY, mid
 * reconcile, and the runtime that knows the answers is on another thread. This
 * module is what makes that possible without a synchronous main->worker call,
 * which cannot exist:
 *
 * - the three pure reads are answered from the snapshot every settlement
 *   carries, so the cache is never more than one push stale;
 * - `demoteColdestUnpinned` cannot be cached because it DOES something. It is
 *   deferred: answer `reclaimedBytes: 0` with the last known protected
 *   breakdown, dispatch the request, and let what was actually freed arrive as
 *   the settlements that follow. ONCE, though - a deferral is a promise, and
 *   this seam offers only one at a time. See {@link demoteUnanswered} for what
 *   a promise this tier cannot keep does to the pass that believed it.
 *
 * That zero is ambiguous on its own - it is the same answer a tier gives when
 * everything it holds is pinned - and the accountant does NOT read the
 * protected breakdown to tell the two apart. It reads a flag the evicting tier
 * raises for itself, so this bridge raises it (`noteHotDocEvictionDeferred`)
 * from inside the `evict` closure. Without that, every deferred eviction was
 * counted as a REFUSED one and `evictionsDeferred` stayed zero forever. The
 * breakdown is still carried rather than defaulted to empty because it is the
 * honest last-known value, not because it encodes the distinction.
 *
 * `bytesReclaimed` accrues nothing for this plane: the bytes arrive later, as
 * settlements, and attributing them back to the eviction that caused them is a
 * separate design. Out of scope here, and stated so it is not read as an
 * oversight.
 */
import type {
  RuntimeAccountingSnapshot,
  WorkerToMainEvent,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { EpicReplicaProjectionCounts } from "@/stores/replica-memory/epic-replica-budget";
import type {
  EpicRuntimeAccountingPort,
  HotDocEvictionOutcome,
} from "../epic-runtime-accounting-port";

const EMPTY_PROJECTION_COUNTS: EpicReplicaProjectionCounts = {
  artifacts: 0,
  chats: 0,
  deletedArtifacts: 0,
  treeNodes: 0,
};

const NO_SNAPSHOT: RuntimeAccountingSnapshot = {
  materializedRoomIds: [],
  rootBytes: 0,
  replicaDataRawBytes: 0,
  replicaDataEstimatedHeapBytes: 0,
  protectedBytesByKind: [],
  projectionCounts: null,
};

export interface MainAccountingBridge {
  /**
   * Feed one worker->main event. Returns `true` if it was an accounting event
   * and was consumed, so the caller's switch can stay exhaustive without this
   * module knowing about the rest of the vocabulary.
   */
  handle(event: WorkerToMainEvent): boolean;
  /**
   * Retire the port, for a worker that died without saying so or is being
   * torn down: deregister its books, and end what the main thread charges
   * through it, whether or not the worker ever registered. Idempotent.
   */
  dispose(): void;
}

export function createMainAccountingBridge(options: {
  readonly port: EpicRuntimeAccountingPort;
  /** Sends `accounting/demote` to the worker. */
  readonly dispatchDemote: (overBytes: number) => void;
}): MainAccountingBridge {
  let cache: RuntimeAccountingSnapshot = NO_SNAPSHOT;
  let registered = false;
  /**
   * Whether the port is retired: by the worker's own deregistration or by
   * `dispose`, and not since registered again. Retired once per registration,
   * so neither teardown repeats the other.
   */
  let portRetired = false;
  /**
   * A demote was dispatched and this runtime has reported NOTHING since.
   *
   * The deferral above is a promise, and a tier holding only pinned documents
   * cannot keep it: `worker-accounting-port`'s `demote` deliberately emits no
   * settlement of its own ("what the eviction actually freed travels as the
   * tier's own settles"), so a demotion that frees nothing is indistinguishable
   * from one still in flight - and produces no event at all.
   *
   * That is only a stall because the deferral claims the WHOLE ask. Bounding
   * the ask (`HotDocBudgetBook.evict` subtracts `deferredBytes`) means this
   * tier ends the pass, so a promise it cannot keep also guarantees no tier
   * after it is reached. And `reconcile` for this plane has exactly one driver
   * - `settleHotDocBytes` - so the pass that dispatched an empty demote is also
   * the pass with no successor: the plane sits over budget until some unrelated
   * hot-doc settlement happens to drive another one.
   *
   * So a second deferral is not offered while the first is unanswered. The
   * proxy DECLINES instead - `reclaimedBytes: 0, deferredBytes: 0` - which
   * leaves `remaining` untouched and lets the walk reach a tier that may
   * actually have cold documents. One dispatch per tier per answer, and the
   * rotation only chooses where the walk starts; it cannot by itself get past a
   * tier that keeps absorbing the ask.
   *
   * Cleared by ANY settlement from this runtime, not only by the demotion's
   * own: a settle means this epic's composition moved, so the previous "there
   * is nothing here to free" is no longer a fact about the tier as it now is.
   */
  let demoteUnanswered = false;

  return {
    handle(event): boolean {
      switch (event.kind) {
        case "accounting/books": {
          // Both arms. A registration is a runtime that has answered nothing
          // yet, and a deregistration retires the runtime the outstanding
          // demote was sent to - carrying the flag across either one would
          // decline the first ask a fresh source ever receives.
          demoteUnanswered = false;
          if (event.registered) {
            cache = event.snapshot ?? NO_SNAPSHOT;
            registered = true;
            portRetired = false;
            options.port.registerBooks({
              materializedRoomIds: () => cache.materializedRoomIds,
              measureRootBytes: () => cache.rootBytes,
              measureReplicaDataBytes: () => ({
                rawBytes: cache.replicaDataRawBytes,
                estimatedHeapBytes: cache.replicaDataEstimatedHeapBytes,
              }),
              projectionCounts: () =>
                narrowProjectionCounts(cache.projectionCounts),
              demoteColdestUnpinned: (overBytes): HotDocEvictionOutcome => {
                // A REFUSAL, not a deferral - see {@link demoteUnanswered}.
                // Both zeros are load-bearing: `deferredBytes: 0` is what lets
                // the book's `remaining` survive this tier and reach the next
                // one, and NOT raising the deferral flag is what makes the
                // accountant count this pass as `evictionsRefused`, which is
                // now the accurate half of a distinction its own comment
                // insists on ("exactly one of the two, never both") - nothing
                // was dispatched to defer.
                if (demoteUnanswered) {
                  return {
                    deferredBytes: 0,
                    reclaimedBytes: 0,
                    protectedBytesByKind: cache.protectedBytesByKind,
                  };
                }
                demoteUnanswered = true;
                // BEFORE the dispatch and INSIDE this closure, both required:
                // `reconcile` clears the flag immediately before calling
                // `evict`, so a call made anywhere earlier is erased, and this
                // zero return is the only thing that would otherwise be read as
                // a refusal.
                options.port.noteHotDocEvictionDeferred();
                options.dispatchDemote(overBytes);
                // Zero freed HERE, with what the tier last refused to give up.
                // The eviction is real and is happening on the other thread;
                // its bytes arrive as settlements and the next reconcile sees
                // them.
                //
                // `deferredBytes` says the same thing to the BOOK, which the
                // side-channel flag above cannot reach: the flag is raised on
                // the accountant, and `HotDocBudgetBook.evict` loops over every
                // epic's tier reading only this outcome. It saw a zero, left
                // its running total untouched, and asked the next epic for the
                // same full overage - so a 1 MiB overage with five open epics
                // dispatched five demotions of 1 MiB each.
                return {
                  deferredBytes: overBytes,
                  reclaimedBytes: 0,
                  protectedBytesByKind: cache.protectedBytesByKind,
                };
              },
            });
            return true;
          }
          // Cache cleared BEFORE deregistering, so a reconcile that reaches
          // the source between these two lines reads emptiness rather than a
          // dead runtime's numbers.
          cache = NO_SNAPSHOT;
          if (registered) {
            registered = false;
            portRetired = true;
            options.port.unregisterBooks();
          }
          return true;
        }
        case "accounting/settle": {
          // Cache FIRST. The settle below can drive a reconcile, and a
          // reconcile reading the pre-settlement snapshot would evict against
          // facts the runtime has already superseded.
          cache = event.snapshot;
          // Re-armed here for the same reason and in the same window: the
          // settle below can drive the reconcile that asks this tier again,
          // and it must see a runtime that has answered.
          demoteUnanswered = false;
          const settlement = event.settlement;
          switch (settlement.kind) {
            case "root":
              options.port.settleRootBytes(settlement.bytes);
              return true;
            case "root-provisional":
              options.port.chargeRootProvisional(settlement.bytes);
              return true;
            case "replica-data":
              options.port.settleReplicaDataBytes(
                settlement.rawBytes,
                settlement.estimatedHeapBytes,
              );
              return true;
            case "cold-room":
              options.port.settleColdRoomBytes(
                settlement.artifactRoomId,
                settlement.bytes,
              );
              return true;
            case "command-overlay":
              options.port.settleCommandOverlayBytes(settlement.bytes);
              return true;
            case "hot-doc":
              options.port.settleHotDocBytes(
                settlement.artifactRoomId,
                settlement.bytes,
              );
              return true;
            case "hot-doc-provisional":
              options.port.chargeHotDocProvisional(
                settlement.artifactRoomId,
                settlement.bytes,
              );
              return true;
            case "hot-doc-release":
              options.port.releaseHotDoc(settlement.artifactRoomId);
              return true;
          }
        }
      }
      return false;
    },

    dispose(): void {
      cache = NO_SNAPSHOT;
      if (portRetired) return;
      portRetired = true;
      registered = false;
      // Even with no books registered: the main thread charges the task's
      // artifact index store through this port from the moment the handle is
      // published, before the worker has said anything, and a worker that
      // dies first must still end that charge.
      options.port.unregisterBooks();
    },
  };
}

/**
 * The snapshot's counts, narrowed.
 *
 * They cross as `unknown` because their shape belongs to
 * `epic-replica-budget` and a copy of it in the protocol would rot against the
 * original. Building the result as a literal means a field added to
 * {@link EpicReplicaProjectionCounts} fails to compile HERE, which is the
 * anti-rot property a cast would have thrown away.
 */
function narrowProjectionCounts(value: unknown): EpicReplicaProjectionCounts {
  if (typeof value !== "object" || value === null) {
    return EMPTY_PROJECTION_COUNTS;
  }
  return {
    artifacts: readCount(value, "artifacts"),
    chats: readCount(value, "chats"),
    deletedArtifacts: readCount(value, "deletedArtifacts"),
    treeNodes: readCount(value, "treeNodes"),
  };
}

function readCount(value: object, key: string): number {
  const read: unknown = Reflect.get(value, key);
  return typeof read === "number" && Number.isFinite(read) ? read : 0;
}
