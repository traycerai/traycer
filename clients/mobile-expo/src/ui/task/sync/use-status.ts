import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useEffect, useMemo, useState } from "react";
import {
  deriveEpicDurabilityPlane,
  viewStatus,
} from "@/components/epic-canvas/panels/epic-durability-plane";
import { useArtifactSyncStatus } from "@/components/epic-canvas/panels/use-artifact-sync-status";
import { useCloudLinkGrace } from "@/components/epic-canvas/panels/use-cloud-link-grace";
import { useLinkDownTooLong } from "@/components/epic-canvas/panels/use-link-down-too-long";
import { useLiveUpdatesDelayed } from "@/components/epic-canvas/panels/use-live-updates-delayed";
import type { AgentActivityPresenceDegradedReason } from "@/hooks/agent/use-agent-activity-presence-degraded";
import { exportIsTheRemedy } from "@/lib/epic-export-remedy";
import {
  chatBackupHasNoCloudTask,
  deriveEpicCloudFreshnessView,
  deriveEpicDurabilityView,
} from "@/lib/epic-selectors";
import type { EpicSyncPillState } from "@/lib/epic-sync-pill-state";
import { useSampledNowForDisplay } from "@/lib/relative-time";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import type { ComputerClient } from "../../../client";
import { call } from "../../../live/directory/rpc";
import { syncPillState } from "../../../live/directory/task-sync";
import { Cell, useCell } from "../../settings/machine/cell";
import type { TaskLive } from "../live";
import { backupWords, type BackupWords } from "./backup";
import { syncWords, type SyncWords } from "./words";

/** `value` once it has held for `after` milliseconds, and null until then. */
function useLasting<T extends string>(
  value: T | null,
  after: number,
): T | null {
  const [lasted, setLasted] = useState<T | null>(null);
  if (lasted !== null && lasted !== value) setLasted(null);
  useEffect(() => {
    if (value === null) return;
    const timer = setTimeout(() => setLasted(value), after);
    return () => clearTimeout(timer);
  }, [value, after]);
  return lasted === value ? value : null;
}

/** Each edit clears "synced" for a moment, so it has to hold before it shows. */
const SYNCED_AFTER_MS = 750;
const BACKUP_EVERY_MS = 45_000;
const PRESENCE_GRACE_MS: Record<AgentActivityPresenceDegradedReason, number> = {
  "stream-down": 2_000,
  "cloud-down": 15_000,
};

function linkState({ sync, migration, sessionHostId }: TaskLive) {
  const converting = migration.status !== "idle";
  // The cloud's word is not used until the task is converted, so a lost link to
  // it is told as the computer's own.
  const cloudLost =
    converting &&
    sync.connection === "open" &&
    sync.cloud?.status === "reconnecting";
  return syncPillState(
    cloudLost ? { ...sync, connection: "reconnecting" } : sync,
    sessionHostId === POOL_HOST_ID,
    converting,
  );
}

/** Where the task is kept, and what to say of that. */
function useDurability({ sync, status, sessionHostId }: TaskLive) {
  const stated = sync.cloud?.durability;
  const view = deriveEpicDurabilityView(
    stated?.durability ?? null,
    stated?.localProtection ?? null,
    stated?.peerSpeaksDurabilityLegs === true,
  );
  const freshness = deriveEpicCloudFreshnessView(stated?.freshness ?? null);
  const pauseReason =
    stated?.durability === "paused" ? (stated.pauseReason ?? null) : null;
  const now = useSampledNowForDisplay(
    freshness.kind === "stated" &&
      freshness.state !== "current" &&
      freshness.reconciledAtEpochMs !== null,
  );
  return {
    plane:
      status === "loading"
        ? null
        : deriveEpicDurabilityPlane({
            view,
            freshness,
            pauseReason,
            promotionState: stated?.promotionState ?? null,
            servedByPool: sessionHostId === POOL_HOST_ID,
            now,
          }),
    exportable: viewStatus(view) === "paused" && exportIsTheRemedy(pauseReason),
  };
}

function useBackup(
  { remote }: ComputerClient,
  taskId: string,
  { sync, migration, census, activity }: TaskLive,
): BackupWords | null {
  const cell = useMemo(
    () =>
      remote === null || !remote.unaryVersion("epic.chatBackupStatus")
        ? null
        : new Cell(
            () =>
              call(remote, "epic.chatBackupStatus", { epicId: taskId }, null),
            BACKUP_EVERY_MS,
          ),
    [remote, taskId],
  );
  const stated = sync.cloud?.durability;
  // A task that is not in the cloud has nowhere to back its chats up to.
  const asks =
    stated !== undefined &&
    migration.status === "idle" &&
    !chatBackupHasNoCloudTask(
      stated.durability ?? null,
      stated.pauseReason ?? null,
    );
  const { data } = useCell(asks ? cell : null);
  const chats = data?.chats ?? [];
  const now = useSampledNowForDisplay(
    chats.some(({ status }) => status === "behind"),
  );
  return backupWords(chats, {
    working: activity.working,
    chatsById: census.chats.byId,
    now,
  });
}

/** Why the working marks may be out of date, once it has lasted. */
function usePresence(
  hostId: string,
): AgentActivityPresenceDegradedReason | null {
  const reason = useAgentActivityStore(
    ({ byHost }): AgentActivityPresenceDegradedReason | null => {
      const stream = byHost.get(hostId);
      if (stream?.connectionStatus !== "open") return "stream-down";
      return stream.cloudSyncStatus === "reconnecting" ||
        stream.cloudSyncStatus === "disconnected"
        ? "cloud-down"
        : null;
    },
  );
  return useLasting(reason, reason === null ? 0 : PRESENCE_GRACE_MS[reason]);
}

export interface SyncStatus {
  readonly words: SyncWords;
  /** The cloud takes nothing more, so getting the work out is what is left. */
  readonly exportable: boolean;
}

/** How the task is syncing, for as long as the caller is mounted. */
export function useSyncStatus(
  computer: ComputerClient,
  taskId: string,
  live: TaskLive,
): SyncStatus {
  const { sync, sessionHostId } = live;
  const derived = linkState(live);
  const graced = useCloudLinkGrace(derived, sync.connection);
  const settled =
    useLasting(graced === "synced" ? graced : null, SYNCED_AFTER_MS) !== null;
  const state: EpicSyncPillState =
    graced === "synced" && !settled ? "syncing" : graced;
  const { plane, exportable } = useDurability(live);
  const stated = sync.cloud?.durability;
  const presence = usePresence(sessionHostId);
  const words = syncWords({
    state,
    downTooLong: useLinkDownTooLong(derived, sync.cloud !== null),
    refusedChanges: sync.refusedChanges,
    outboundBlocked: stated?.outboundSyncBlocked === true,
    artifacts: useArtifactSyncStatus({
      rooms: stated?.artifactSync?.rooms ?? null,
      waitingNewArtifacts: stated?.artifactSync?.waitingNewArtifacts ?? 0,
      pillState: derived,
    }),
    durability: plane,
    backup: useBackup(computer, taskId, live),
    updatesDelayed: useLiveUpdatesDelayed(
      stated?.liveUpdatesDelayed === true,
      derived,
    ),
    presence,
    presenceMayLead:
      sessionHostId !== POOL_HOST_ID || presence !== "stream-down",
  });
  return { words, exportable };
}
