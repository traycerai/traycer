/**
 * {@link EpicRuntimeAccountingPort} over the process-wide books.
 *
 * **This module is the one that reaches the singleton, and that is the point.**
 * It lives on MAIN and is constructed by whoever composes a runtime, so the
 * import of `process-memory-accountant` — a module-scoped `let processRuntime`
 * that a second thread would COPY rather than share — moves off the runtime's
 * value-import graph and onto main's. The worker-graph ratchet
 * (`worker/__tests__/worker-graph-singletons.test.ts`) is what holds that line.
 *
 * All identity composition lives here: the runtime token, the book key and the
 * four holder-id families are how the accountant names holders, and the runtime
 * has no business knowing them.
 *
 * **The token is minted from the ONE process accountant's sequence**
 * (`memory.nextRuntimeToken()`), not from a second sequence kept "for
 * workers". Both arms — the in-process store and the worker composition —
 * construct this port on main, so both draw from that single minter. It
 * matters at exactly one moment: the merge window, where an old and a new
 * runtime for the same `(hostId, epicId)` are both alive. Two independent
 * sequences would each mint `"1"`, both books would register under an
 * identical `bookKey`, the second `attach` would overwrite the first, and the
 * old runtime's teardown would then deregister the NEW one.
 */
import { BUDGET_PLANE_IDS } from "@traycer-clients/shared/replica-runtime";
import { ensureProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";
import { hotDocHolderId } from "@/stores/replica-memory/hot-doc-budget";
import {
  epicArtifactIndexHolderId,
  epicColdRoomHolderId,
  epicCommandOverlayHolderId,
  epicReplicaBookKey,
  epicReplicaDataHolderId,
  epicMainProjectionHolderId,
  epicRootHolderId,
  type ArtifactIndexBudgetSource,
  type ArtifactIndexMemorySource,
} from "@/stores/replica-memory/epic-replica-budget";
import type {
  EpicRuntimeAccountingIdentity,
  EpicRuntimeAccountingPort,
  EpicRuntimeAccountingSource,
} from "./epic-runtime-accounting-port";
import type { HotDocEvictionOutcome } from "./epic-runtime-accounting-port";
import type { ArtifactIndexMemory } from "@/stores/epics/artifact-index/artifact-index-memory";

/**
 * The eviction answer for a runtime that has not registered its books.
 *
 * Zero freed AND nothing protected, which is the honest pair: there is no tier
 * here, so nothing was reclaimed and nothing is holding bytes down. Contrast
 * the flip's deferred proxy, which reports zero freed with the tier's LAST
 * KNOWN protected breakdown — same `reclaimedBytes`, entirely different claim.
 */
const NOTHING_TO_EVICT: HotDocEvictionOutcome = {
  reclaimedBytes: 0,
  // A REFUSAL, not a deferral - there is no source to dispatch to, so nothing
  // is coming later and the book must go on to the next epic's tier.
  deferredBytes: 0,
  protectedBytesByKind: [],
};

/** A task's artifact index store, charged to its book until released. */
export interface ArtifactIndexCharge {
  /** Charge what the store holds now. */
  settle(): void;
  release(): void;
}

/**
 * Where a task's artifact index store is charged: the task's own book, under
 * its runtime's identity, so the runtime's release covers it. Main-only: the
 * store lives on the main thread, never in the worker.
 */
export interface ArtifactIndexAccount {
  charge(source: ArtifactIndexMemorySource): ArtifactIndexCharge;
}

export interface ProcessBackedAccountingPort extends EpicRuntimeAccountingPort {
  readonly artifactIndex: ArtifactIndexAccount;
}

export function createProcessBackedAccountingPort(
  identity: EpicRuntimeAccountingIdentity,
): ProcessBackedAccountingPort {
  const { hostId, epicId, environment } = identity;
  const memory = ensureProcessMemoryRuntime(environment);
  const runtimeToken = memory.nextRuntimeToken();
  const bookKey = epicReplicaBookKey(hostId, epicId, runtimeToken);

  // Null until `registerBooks`, and null again after `unregisterBooks`. The
  // books hold these closures, so a callback arriving after deregistration is
  // a real ordering (an in-flight reconcile), not a defect - it must answer
  // emptily rather than throw.
  let source: EpicRuntimeAccountingSource | null = null;

  // Every artifact room this runtime currently holds a hot-docs charge for.
  //
  // The hot-docs plane charges PER ROOM, and unlike `epicReplicas` - whose
  // `release` derives every holder id it owns from `bookKey` - a hot-doc
  // holder id is only recoverable from the room id that built it. Nothing else
  // remembers those, and `materializedIds()` cannot stand in: `unregisterBooks`
  // drops `source` before it detaches, deliberately, so by then the tier
  // answers emptily. So the port keeps the list itself.
  const chargedHotRooms = new Set<string>();
  let mainProjectionEstimatedHeapBytes = 0;
  let retired = false;
  const isRetired = (): boolean => retired;

  return {
    registerBooks(next): void {
      retired = false;
      source = next;
      memory.hotDocs.attach({
        key: bookKey,
        materializedIds: () => source?.materializedRoomIds() ?? [],
        demoteColdestUnpinned: (overBytes) =>
          source?.demoteColdestUnpinned(overBytes) ?? NOTHING_TO_EVICT,
      });
      memory.epicReplicas.attach({
        key: bookKey,
        measure: () =>
          (source?.measureRootBytes() ?? 0) +
          (source?.measureReplicaDataBytes().estimatedHeapBytes ?? 0) +
          mainProjectionEstimatedHeapBytes,
        projectionCounts: () =>
          source?.projectionCounts() ?? {
            artifacts: 0,
            chats: 0,
            deletedArtifacts: 0,
            treeNodes: 0,
          },
      });
    },

    unregisterBooks(): void {
      // Source first: the detaches below can be reached from a reconcile that
      // is already walking the books, and an unregistered source answering
      // emptily is safer than one answering from a runtime mid-teardown.
      retired = true;
      source = null;
      mainProjectionEstimatedHeapBytes = 0;
      memory.hotDocs.detach(bookKey);
      // The counterpart of `epicReplicas.release` below, and needed for the
      // same reason: `detach` removes the TIER - the thing eviction walks -
      // while the accountant keeps every charge this runtime made. A worker
      // fatal or a spawner disposal reaches here after event routing is
      // already unsubscribed, so the per-room releases never arrive on their
      // own. Without this, those bytes stay charged to a plane that no longer
      // has a tier able to evict them: permanent phantom usage that pushes
      // live documents out of a budget the dead runtime is still occupying.
      for (const artifactRoomId of chargedHotRooms) {
        memory.hotDocs.release(
          memory.accountant,
          hotDocHolderId(hostId, epicId, runtimeToken, artifactRoomId),
        );
      }
      chargedHotRooms.clear();
      memory.epicReplicas.detach(bookKey);
      memory.epicReplicas.release(memory.accountant, bookKey);
    },

    // ── Reporting ─────────────────────────────────────────────────────────
    //
    // Which of these reconcile is preserved EXACTLY from the pre-4e call
    // sites, and the asymmetry is deliberate rather than an oversight:
    // a settle is a new floor and can put a plane over its limit, while a
    // provisional charge is an increment the tier will settle shortly and a
    // release only ever frees. The command overlay does not reconcile because
    // it is republished on every queue change and reconciling there would walk
    // the plane on every keystroke-driven write.

    settleRootBytes(bytes): void {
      if (isRetired()) return;
      memory.epicReplicas.settleRoot(
        memory.accountant,
        epicRootHolderId(hostId, epicId, runtimeToken),
        bytes,
      );
      memory.accountant.reconcile(BUDGET_PLANE_IDS.epicReplicas);
    },

    chargeRootProvisional(bytes): void {
      if (isRetired()) return;
      memory.accountant.chargeProvisional(
        BUDGET_PLANE_IDS.epicReplicas,
        epicRootHolderId(hostId, epicId, runtimeToken),
        bytes,
      );
    },

    settleReplicaDataBytes(rawBytes, estimatedHeapBytes): void {
      if (isRetired()) return;
      memory.epicReplicas.settleReplicaData(memory.accountant, {
        bookKey,
        holderId: epicReplicaDataHolderId(hostId, epicId, runtimeToken),
        rawBytes,
        estimatedHeapBytes,
      });
      memory.accountant.reconcile(BUDGET_PLANE_IDS.epicReplicas);
    },

    settleMainProjectionBytes(rawBytes, estimatedHeapBytes): void {
      // A synchronous store listener can retire this port during publication;
      // a late continuation must not recreate a holder after release.
      if (isRetired()) return;
      mainProjectionEstimatedHeapBytes = estimatedHeapBytes;
      memory.epicReplicas.settleMainProjection(memory.accountant, {
        bookKey,
        holderId: epicMainProjectionHolderId(hostId, epicId, runtimeToken),
        rawBytes,
        estimatedHeapBytes,
      });
      if (isRetired()) return;
      memory.accountant.reconcile(BUDGET_PLANE_IDS.epicReplicas);
    },

    settleColdRoomBytes(artifactRoomId, bytes): void {
      if (isRetired()) return;
      memory.epicReplicas.settleColdRoom(
        memory.accountant,
        bookKey,
        epicColdRoomHolderId(hostId, epicId, runtimeToken, artifactRoomId),
        bytes,
      );
      memory.accountant.reconcile(BUDGET_PLANE_IDS.epicReplicas);
    },

    settleCommandOverlayBytes(bytes): void {
      if (isRetired()) return;
      memory.epicReplicas.settleCommandOverlay(
        memory.accountant,
        epicCommandOverlayHolderId(hostId, epicId, runtimeToken),
        bytes,
      );
    },

    settleHotDocBytes(artifactRoomId, bytes): void {
      if (isRetired()) return;
      chargedHotRooms.add(artifactRoomId);
      memory.hotDocs.settle(
        memory.accountant,
        hotDocHolderId(hostId, epicId, runtimeToken, artifactRoomId),
        bytes,
      );
      memory.accountant.reconcile(BUDGET_PLANE_IDS.hotDocs);
    },

    chargeHotDocProvisional(artifactRoomId, bytes): void {
      if (isRetired()) return;
      chargedHotRooms.add(artifactRoomId);
      memory.hotDocs.chargeProvisional(
        memory.accountant,
        hotDocHolderId(hostId, epicId, runtimeToken, artifactRoomId),
        bytes,
      );
    },

    releaseHotDoc(artifactRoomId): void {
      if (isRetired()) return;
      chargedHotRooms.delete(artifactRoomId);
      memory.hotDocs.release(
        memory.accountant,
        hotDocHolderId(hostId, epicId, runtimeToken, artifactRoomId),
      );
      // RECONCILED, symmetrically with `settleHotDocBytes` above, because a
      // release is how a WORKER-resident tier reports what an eviction freed.
      // `demote()` deliberately emits no completion event - the freed bytes
      // travel as the tier's own settlements - and a demoted doc is dropped
      // rather than re-settled, so on that path these releases are the only
      // thing main hears. `accountant.release` deletes the holder and clears
      // `protectedLatch` but does not re-examine the plane, so a demotion that
      // freed SOME but fewer bytes than were asked for left the remaining
      // overage uncharged to any later tier until unrelated hot-doc activity
      // happened to reconcile. That is the partial-reclaim sibling of the
      // deferred-eviction hole, and it needs the same one driver.
      //
      // Free on the in-process path rather than merely harmless: a release
      // raised from inside `evict` re-enters `reconcile`, which returns early
      // on `plane.reconciling` and leaves the outer pass to finish its own
      // re-evaluation. The bridge path is the one that is not nested, and it
      // is exactly the one that was silent.
      memory.accountant.reconcile(BUDGET_PLANE_IDS.hotDocs);
    },

    noteHotDocEvictionDeferred(): void {
      if (isRetired()) return;
      memory.accountant.noteEvictionDeferred(BUDGET_PLANE_IDS.hotDocs);
    },

    artifactIndex: {
      charge(source): ArtifactIndexCharge {
        const holderId = epicArtifactIndexHolderId(
          hostId,
          epicId,
          runtimeToken,
        );
        let released = false;
        let last: ArtifactIndexMemory | null = null;
        // What the plane's eviction reaches: a shed is settled before it
        // returns, so the accountant sees what it freed before it decides
        // whether the plane is still over.
        const shedding: ArtifactIndexBudgetSource = {
          memory: () => source.memory(),
          settle,
          shedCache: (bytes) => {
            const freed = source.shedCache(bytes);
            settle();
            return freed;
          },
        };
        function settle(): void {
          if (released || isRetired()) return;
          const current = source.memory();
          const previous = last;
          last = current;
          // The plane holds this figure already. It needs settling again only
          // when more of it became cache: a plane that found nothing more to
          // take back looks again only after a settle.
          if (
            previous !== null &&
            current.heapBytes === previous.heapBytes &&
            current.cacheBytes <= previous.cacheBytes
          ) {
            return;
          }
          memory.epicReplicas.settleArtifactIndex(memory.accountant, {
            bookKey,
            holderId,
            source: shedding,
            estimatedHeapBytes: current.heapBytes,
          });
          if (isRetired()) return;
          memory.accountant.reconcile(BUDGET_PLANE_IDS.epicReplicas);
        }
        return {
          settle,
          release(): void {
            if (released) return;
            released = true;
            // A retired runtime's release already let the holder go.
            if (isRetired()) return;
            memory.epicReplicas.releaseArtifactIndex(
              memory.accountant,
              bookKey,
            );
          },
        };
      },
    },
  };
}
