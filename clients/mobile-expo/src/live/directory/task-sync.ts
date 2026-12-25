import {
  deriveEpicSyncPillState,
  NO_OUTSTANDING_WRITE_COMMANDS,
  type ArtifactSyncReading,
  type EpicSyncPillState,
} from "@/lib/epic-sync-pill-state";
import { NO_REFUSED_CHANGES } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import { keepHeldValues } from "@/stores/epics/open-epic/runtime/keep-held-values";
import type { EpicCloudSyncDurability } from "@traycer-clients/shared/epic/epic-status";
import type {
  EpicStatusSnapshotFrame,
  EpicStatusTransitionFrame,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type {
  StreamConnectionStatus,
  StreamContinuity,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { RefusedChange } from "@traycer/protocol/host/epic/refused-changes";
import type { EpicCloudSyncStatus } from "@traycer/protocol/host/epic/subscribe";

export interface TaskSync {
  readonly connection: StreamConnectionStatus;
  /** True from the first cloud status of "connected". A later drop keeps it. */
  readonly connectedOnce: boolean;
  /** What this connection last said, or null until it has. */
  readonly cloud: {
    readonly status: EpicCloudSyncStatus;
    readonly durability: EpicCloudSyncDurability;
  } | null;
  /** Null until this connection has said. */
  readonly dirty: boolean | null;
  /** Kept while the connection is down. */
  readonly refusedChanges: readonly RefusedChange[];
}

export const UNKNOWN_SYNC: TaskSync = {
  connection: "connecting",
  connectedOnce: false,
  cloud: null,
  dirty: null,
  refusedChanges: NO_REFUSED_CHANGES,
};

/** What a connection said does not hold for the one after it. */
export function reconnectingSync(sync: TaskSync): TaskSync {
  return { ...sync, connection: "connecting", cloud: null, dirty: null };
}

export function syncOnConnection(
  sync: TaskSync,
  connection: StreamConnectionStatus,
  continuity: StreamContinuity,
): TaskSync {
  if (sync.connection === connection) return sync;
  const next =
    connection === "open" && continuity !== "continued"
      ? reconnectingSync(sync)
      : sync;
  return { ...next, connection };
}

export function syncOnCloud(
  sync: TaskSync,
  status: EpicCloudSyncStatus,
  frame:
    | EpicStatusSnapshotFrame
    | Extract<EpicStatusTransitionFrame, { readonly kind: "cloudSyncStatus" }>,
  peerSpeaksDurabilityLegs: boolean,
): TaskSync {
  return keepHeldValues(sync, {
    ...sync,
    connectedOnce: sync.connectedOnce || status === "connected",
    cloud: {
      status,
      durability: {
        durability: frame.durability,
        pauseReason: frame.pauseReason,
        promotionState: frame.promotionState,
        localProtection: frame.localProtection,
        freshness: frame.freshness,
        peerSpeaksDurabilityLegs,
        artifactSync: frame.artifactSync,
        liveUpdatesDelayed: frame.liveUpdatesDelayed,
        outboundSyncBlocked: frame.outboundSyncBlocked,
        refusedChanges: frame.refusedChanges,
      },
    },
    refusedChanges: frame.refusedChanges ?? NO_REFUSED_CHANGES,
  });
}

/** `dirty` is null while the computer cannot say yet. */
export function syncOnDirty(sync: TaskSync, dirty: boolean | null): TaskSync {
  return dirty === null || dirty === sync.dirty ? sync : { ...sync, dirty };
}

/**
 * The reference's verdict on whether the task is synced, from what the
 * computer says. The reader's own unsent changes are not in it.
 */
export function syncPillState(
  sync: TaskSync,
  servedByPool: boolean,
  migrating: boolean,
): EpicSyncPillState {
  const said = sync.cloud?.durability;
  return deriveEpicSyncPillState({
    servedByPool,
    hasPendingPoolCommentWrite: false,
    hostTransportStatus: sync.connection,
    cloudSyncStatus: sync.cloud?.status ?? "connected",
    // Until a task is converted its cloud sync is not stated, only the link.
    hasFreshCloudSyncStatus: sync.cloud !== null && !migrating,
    hostDirtyState:
      sync.dirty === null ? "unknown" : sync.dirty ? "dirty" : "clean",
    hasUnsyncedDocClassChanges: false,
    writeCommands: NO_OUTSTANDING_WRITE_COMMANDS,
    hasConnectedOnce: sync.connectedOnce,
    durability: said?.durability,
    localProtection: said?.localProtection,
    durabilityLegsNegotiated: said?.peerSpeaksDurabilityLegs ?? false,
    cloudFreshness: said?.freshness,
    artifactSync: said?.artifactSync,
    outboundSyncBlocked: said?.outboundSyncBlocked === true,
    hasRefusedChanges: sync.refusedChanges.length > 0,
  });
}

/** Null until this connection has said, or from a computer that never does. */
export function artifactSyncReading(
  sync: TaskSync,
  servedByPool: boolean,
  migrating: boolean,
): ArtifactSyncReading | null {
  const said = sync.cloud?.durability.artifactSync;
  if (said === undefined) return null;
  return {
    rooms: said.rooms,
    waitingNewArtifacts: said.waitingNewArtifacts,
    pillState: syncPillState(sync, servedByPool, migrating),
  };
}
