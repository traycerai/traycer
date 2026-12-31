import type {
  BudgetHolderId,
  EvictionOutcome,
  MemoryAccountant,
  ProtectedBytes,
} from "@traycer-clients/shared/replica-runtime";
import {
  BUDGET_PLANE_IDS,
  sessionKeyOf,
} from "@traycer-clients/shared/replica-runtime";
import type { ArtifactIndexMemory } from "@/stores/epics/artifact-index/artifact-index-memory";

/**
 * Projection-row telemetry for one epic replica. These counts describe the
 * worker's retained rows; the main-thread structured-cloned projection is a
 * separate retained graph with its own holder. The six whole-set *chat*
 * snapshot slices (queue / approvals / interviews / background / commands)
 * live on the chat-windows plane.
 */
export interface EpicReplicaProjectionCounts {
  readonly artifacts: number;
  readonly chats: number;
  readonly deletedArtifacts: number;
  readonly treeNodes: number;
}

/**
 * One live epic's replica as the epic-replicas plane sees it.
 *
 * While `@1` is the wire the root Y.Doc must stay resident (it is the only
 * record source). The eviction hook therefore reports the root as
 * `"required"` and reclaims nothing from it.
 */
export interface EpicReplicaBudgetSession {
  readonly key: string;
  measure(): number;
  projectionCounts(): EpicReplicaProjectionCounts;
}

/** What a task's artifact index store (`epic.index.subscribe`) holds and gives back. */
export interface ArtifactIndexMemorySource {
  memory(): ArtifactIndexMemory;
  /** Give back about `bytes` of cache; the bytes freed. */
  shedCache(bytes: number): number;
}

/**
 * A task's artifact index store as the plane's eviction reaches it, through
 * its charge: its cache is the one part of a task this plane can take back,
 * and a shed is settled before it returns.
 */
export interface ArtifactIndexBudgetSource extends ArtifactIndexMemorySource {
  /** Charge what the store holds now, ahead of its batched settle. */
  settle(): void;
}

export interface EpicReplicaBudgetBook {
  attach(session: EpicReplicaBudgetSession): void;
  detach(key: string): void;
  settleRoot(
    accountant: MemoryAccountant,
    holderId: BudgetHolderId,
    bytes: number,
  ): void;
  settleReplicaData(
    accountant: MemoryAccountant,
    size: {
      readonly bookKey: string;
      readonly holderId: BudgetHolderId;
      readonly rawBytes: number;
      readonly estimatedHeapBytes: number;
    },
  ): void;
  settleMainProjection(
    accountant: MemoryAccountant,
    size: {
      readonly bookKey: string;
      readonly holderId: BudgetHolderId;
      readonly rawBytes: number;
      readonly estimatedHeapBytes: number;
    },
  ): void;
  rawReplicaDataBytes(): number;
  estimatedReplicaDataHeapBytes(): number;
  rawMainProjectionBytes(): number;
  estimatedMainProjectionHeapBytes(): number;
  settleColdRoom(
    accountant: MemoryAccountant,
    bookKey: string,
    holderId: BudgetHolderId,
    bytes: number,
  ): void;
  settleCommandOverlay(
    accountant: MemoryAccountant,
    holderId: BudgetHolderId,
    bytes: number,
  ): void;
  settleArtifactIndex(
    accountant: MemoryAccountant,
    charge: {
      readonly bookKey: string;
      readonly holderId: BudgetHolderId;
      readonly source: ArtifactIndexBudgetSource;
      readonly estimatedHeapBytes: number;
    },
  ): void;
  releaseArtifactIndex(accountant: MemoryAccountant, bookKey: string): void;
  estimatedArtifactIndexHeapBytes(): number;
  release(accountant: MemoryAccountant, bookKey: string): void;
  evict(overBytes: number): EvictionOutcome;
  projectionRowCounts(): EpicReplicaProjectionCounts;
}

export function epicReplicaBookKey(
  hostId: string,
  epicId: string,
  runtimeToken: string,
): string {
  return sessionKeyOf([hostId, epicId, runtimeToken]);
}

/**
 * Fixed holder kinds charged against one epic replica. Settle builders
 * and `release` both derive ids from this list so a new kind cannot be
 * added on one side only.
 */
const EPIC_REPLICA_ROOT_KIND = "root";
const EPIC_REPLICA_DATA_KIND = "replica-data";
const EPIC_MAIN_PROJECTION_KIND = "main-projection";
const EPIC_REPLICA_COMMAND_OVERLAY_KIND = "command-overlay";
const EPIC_ARTIFACT_INDEX_KIND = "artifact-index";
const EPIC_REPLICA_FIXED_HOLDER_KINDS = [
  EPIC_REPLICA_ROOT_KIND,
  EPIC_REPLICA_DATA_KIND,
  EPIC_MAIN_PROJECTION_KIND,
  EPIC_REPLICA_COMMAND_OVERLAY_KIND,
  EPIC_ARTIFACT_INDEX_KIND,
] as const;

function epicFixedHolderId(
  bookKey: string,
  kind: (typeof EPIC_REPLICA_FIXED_HOLDER_KINDS)[number],
): BudgetHolderId {
  // `bookKey` is itself NUL-joined, so this appends a fourth segment rather
  // than nesting one encoding inside another.
  return sessionKeyOf([bookKey, kind]);
}

export function epicRootHolderId(
  hostId: string,
  epicId: string,
  runtimeToken: string,
): BudgetHolderId {
  return epicFixedHolderId(
    epicReplicaBookKey(hostId, epicId, runtimeToken),
    EPIC_REPLICA_ROOT_KIND,
  );
}

export function epicReplicaDataHolderId(
  hostId: string,
  epicId: string,
  runtimeToken: string,
): BudgetHolderId {
  return epicFixedHolderId(
    epicReplicaBookKey(hostId, epicId, runtimeToken),
    EPIC_REPLICA_DATA_KIND,
  );
}

export function epicMainProjectionHolderId(
  hostId: string,
  epicId: string,
  runtimeToken: string,
): BudgetHolderId {
  return epicFixedHolderId(
    epicReplicaBookKey(hostId, epicId, runtimeToken),
    EPIC_MAIN_PROJECTION_KIND,
  );
}

export function epicCommandOverlayHolderId(
  hostId: string,
  epicId: string,
  runtimeToken: string,
): BudgetHolderId {
  return epicFixedHolderId(
    epicReplicaBookKey(hostId, epicId, runtimeToken),
    EPIC_REPLICA_COMMAND_OVERLAY_KIND,
  );
}

export function epicArtifactIndexHolderId(
  hostId: string,
  epicId: string,
  runtimeToken: string,
): BudgetHolderId {
  return epicFixedHolderId(
    epicReplicaBookKey(hostId, epicId, runtimeToken),
    EPIC_ARTIFACT_INDEX_KIND,
  );
}

export function epicColdRoomHolderId(
  hostId: string,
  epicId: string,
  runtimeToken: string,
  artifactRoomId: string,
): BudgetHolderId {
  return sessionKeyOf([hostId, epicId, runtimeToken, "cold", artifactRoomId]);
}

export function createEpicReplicaBudgetBook(): EpicReplicaBudgetBook {
  const sessions = new Map<string, EpicReplicaBudgetSession>();
  const coldRoomsByKey = new Map<string, Set<BudgetHolderId>>();
  const dataSizeByKey = new Map<
    string,
    { readonly rawBytes: number; readonly estimatedHeapBytes: number }
  >();
  const mainProjectionSizeByKey = new Map<
    string,
    { readonly rawBytes: number; readonly estimatedHeapBytes: number }
  >();
  const artifactIndexByKey = new Map<
    string,
    {
      readonly source: ArtifactIndexBudgetSource;
      readonly estimatedHeapBytes: number;
    }
  >();
  /** Each holder's settled bytes, so a task's whole charge can be read. */
  const settledByHolder = new Map<BudgetHolderId, number>();
  const settle = (
    accountant: MemoryAccountant,
    holderId: BudgetHolderId,
    bytes: number,
  ): void => {
    settledByHolder.set(holderId, bytes);
    accountant.settle(BUDGET_PLANE_IDS.epicReplicas, holderId, bytes);
  };
  const forget = (
    accountant: MemoryAccountant,
    holderId: BudgetHolderId,
  ): void => {
    settledByHolder.delete(holderId);
    accountant.release(BUDGET_PLANE_IDS.epicReplicas, holderId);
  };
  /** What the task under `bookKey` has settled on this plane, every holder. */
  const taskBytes = (bookKey: string): number => {
    let bytes = 0;
    for (const kind of EPIC_REPLICA_FIXED_HOLDER_KINDS) {
      bytes += settledByHolder.get(epicFixedHolderId(bookKey, kind)) ?? 0;
    }
    for (const holderId of coldRoomsByKey.get(bookKey) ?? []) {
      bytes += settledByHolder.get(holderId) ?? 0;
    }
    return bytes;
  };

  return {
    attach(session: EpicReplicaBudgetSession): void {
      sessions.set(session.key, session);
    },

    detach(key: string): void {
      sessions.delete(key);
    },

    settleRoot(
      accountant: MemoryAccountant,
      holderId: BudgetHolderId,
      bytes: number,
    ): void {
      settle(accountant, holderId, bytes);
    },

    settleReplicaData(accountant, size): void {
      const { bookKey, holderId, rawBytes, estimatedHeapBytes } = size;
      if (estimatedHeapBytes === 0) {
        dataSizeByKey.delete(bookKey);
        forget(accountant, holderId);
        return;
      }
      dataSizeByKey.set(bookKey, { rawBytes, estimatedHeapBytes });
      settle(accountant, holderId, estimatedHeapBytes);
    },

    settleMainProjection(accountant, size): void {
      const { bookKey, holderId, rawBytes, estimatedHeapBytes } = size;
      if (estimatedHeapBytes === 0) {
        mainProjectionSizeByKey.delete(bookKey);
        forget(accountant, holderId);
        return;
      }
      mainProjectionSizeByKey.set(bookKey, { rawBytes, estimatedHeapBytes });
      settle(accountant, holderId, estimatedHeapBytes);
    },

    rawReplicaDataBytes(): number {
      let total = 0;
      for (const size of dataSizeByKey.values()) total += size.rawBytes;
      return total;
    },

    estimatedReplicaDataHeapBytes(): number {
      let total = 0;
      for (const size of dataSizeByKey.values()) {
        total += size.estimatedHeapBytes;
      }
      return total;
    },

    rawMainProjectionBytes(): number {
      let total = 0;
      for (const size of mainProjectionSizeByKey.values())
        total += size.rawBytes;
      return total;
    },

    estimatedMainProjectionHeapBytes(): number {
      let total = 0;
      for (const size of mainProjectionSizeByKey.values()) {
        total += size.estimatedHeapBytes;
      }
      return total;
    },

    settleColdRoom(
      accountant: MemoryAccountant,
      bookKey: string,
      holderId: BudgetHolderId,
      bytes: number,
    ): void {
      if (bytes === 0) {
        forget(accountant, holderId);
        coldRoomsByKey.get(bookKey)?.delete(holderId);
        return;
      }
      let rooms = coldRoomsByKey.get(bookKey);
      if (rooms === undefined) {
        rooms = new Set();
        coldRoomsByKey.set(bookKey, rooms);
      }
      rooms.add(holderId);
      settle(accountant, holderId, bytes);
    },

    settleCommandOverlay(
      accountant: MemoryAccountant,
      holderId: BudgetHolderId,
      bytes: number,
    ): void {
      settle(accountant, holderId, bytes);
    },

    settleArtifactIndex(accountant, charge): void {
      const { bookKey, holderId, source, estimatedHeapBytes } = charge;
      artifactIndexByKey.set(bookKey, { source, estimatedHeapBytes });
      settle(accountant, holderId, estimatedHeapBytes);
    },

    releaseArtifactIndex(accountant, bookKey): void {
      artifactIndexByKey.delete(bookKey);
      forget(accountant, epicFixedHolderId(bookKey, EPIC_ARTIFACT_INDEX_KIND));
    },

    estimatedArtifactIndexHeapBytes(): number {
      let total = 0;
      for (const index of artifactIndexByKey.values()) {
        total += index.estimatedHeapBytes;
      }
      return total;
    },

    release(accountant: MemoryAccountant, bookKey: string): void {
      dataSizeByKey.delete(bookKey);
      mainProjectionSizeByKey.delete(bookKey);
      artifactIndexByKey.delete(bookKey);
      for (const kind of EPIC_REPLICA_FIXED_HOLDER_KINDS) {
        forget(accountant, epicFixedHolderId(bookKey, kind));
      }
      const coldRooms = coldRoomsByKey.get(bookKey);
      if (coldRooms !== undefined) {
        for (const holderId of coldRooms) {
          forget(accountant, holderId);
        }
        coldRoomsByKey.delete(bookKey);
      }
    },

    evict(overBytes: number): EvictionOutcome {
      // Index cache is the only thing this plane takes back. Any task's store
      // can hold a change its batched settle has not charged yet: every
      // index charge is brought up to date first, so the overage and the
      // order are read from what is held, and a shed's fall in the charge is
      // what it freed.
      let over = overBytes;
      for (const [bookKey, index] of [...artifactIndexByKey]) {
        index.source.settle();
        over +=
          (artifactIndexByKey.get(bookKey)?.estimatedHeapBytes ?? 0) -
          index.estimatedHeapBytes;
      }
      // Every task has the same allowance, so the largest task is the one
      // furthest over it, and gives first.
      const indexes = [...artifactIndexByKey].sort(
        ([a], [b]) => taskBytes(b) - taskBytes(a),
      );
      let reclaimedBytes = 0;
      for (const [, index] of indexes) {
        if (reclaimedBytes >= over) break;
        reclaimedBytes += index.source.shedCache(over - reclaimedBytes);
      }
      let requiredBytes = 0;
      for (const session of sessions.values()) {
        requiredBytes += session.measure();
      }
      let visibleBytes = 0;
      let leasedBytes = 0;
      for (const index of artifactIndexByKey.values()) {
        const memory = index.source.memory();
        leasedBytes += memory.pinBytes;
        visibleBytes += memory.heapBytes - memory.cacheBytes - memory.pinBytes;
      }
      const protectedBytes: ProtectedBytes[] = [
        { kind: "required", bytes: requiredBytes },
        { kind: "visible", bytes: visibleBytes },
        { kind: "leased", bytes: leasedBytes },
      ];
      return {
        reclaimedBytes,
        protectedBytesByKind: protectedBytes.filter(({ bytes }) => bytes > 0),
      };
    },

    projectionRowCounts(): EpicReplicaProjectionCounts {
      const totals = {
        artifacts: 0,
        chats: 0,
        deletedArtifacts: 0,
        treeNodes: 0,
      };
      for (const session of sessions.values()) {
        const counts = session.projectionCounts();
        totals.artifacts += counts.artifacts;
        totals.chats += counts.chats;
        totals.deletedArtifacts += counts.deletedArtifacts;
        totals.treeNodes += counts.treeNodes;
      }
      return totals;
    },
  };
}
