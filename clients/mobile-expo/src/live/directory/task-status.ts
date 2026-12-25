import {
  applyChatMigrationChange,
  EMPTY_CHAT_MIGRATION_SLICE,
  type ChatMigrationSlice,
} from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import {
  IDLE_MIGRATION_SLICE,
  type EpicMigrationSlice,
  type SnapshotFetchError,
} from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import {
  EpicStatusStreamClient,
  type EpicStatusSnapshotFrame,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  grantedRole,
  type GrantedPermissionRole,
} from "@traycer/protocol/common/permission-role";
import type { EpicMigrationStatus } from "@traycer/protocol/host/epic/status-subscribe";
import type { EpicCloudSyncStatus } from "@traycer/protocol/host/epic/subscribe";
import { remember } from "../remember";
import { openLane } from "./lane";
import { createPlane, type Readable } from "./plane";
import type { Remote } from "./rpc";
import { migrationIn, migrationSlice } from "./task-migration";
import {
  reconnectingSync,
  syncOnCloud,
  syncOnConnection,
  syncOnDirty,
  UNKNOWN_SYNC,
  type TaskSync,
} from "./task-sync";

export interface TaskStatus {
  /** The person's role on the task. Null until the computer says. */
  readonly role: GrantedPermissionRole | null;
  /** The computer said the person may no longer open the task. */
  readonly accessLost: boolean;
  readonly deleted: boolean;
  /** Who deleted it, when that is known. */
  readonly deletedBy: string | null;
  /** Why the computer refused to open the task. Null once it answers. */
  readonly refusal: SnapshotFetchError | null;
  readonly chatMigration: ChatMigrationSlice;
  /** The task's own conversion. Its chats cannot be read until it is over. */
  readonly migration: EpicMigrationSlice;
  /** How the task is reaching the computer and the cloud. */
  readonly sync: TaskSync;
}

const UNKNOWN: TaskStatus = {
  role: null,
  accessLost: false,
  deleted: false,
  deletedBy: null,
  refusal: null,
  chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
  migration: IDLE_MIGRATION_SLICE,
  sync: UNKNOWN_SYNC,
};

/** The reference's words for a stream the computer ended for good. */
function refusalIn(
  reason: StreamCloseReason | null,
): SnapshotFetchError | null {
  if (reason?.kind !== "fatalError") return null;
  const { code, upgradeGuidance, localStoreRemedy } = reason.details;
  return {
    code,
    message:
      code === "ROOM_UNINITIALIZED"
        ? "This task cannot be opened because its collaboration room was never initialized."
        : reason.details.reason,
    upgradeGuidance,
    localStoreRemedy,
  };
}

/** What a snapshot says of a deletion, or nothing while it cannot say. */
function deletionIn(
  deletion: EpicStatusSnapshotFrame["deletion"],
): Partial<Pick<TaskStatus, "deleted" | "deletedBy">> {
  switch (deletion.state) {
    case "unknown":
      return {};
    case "none":
      return { deleted: false, deletedBy: null };
    case "deleted":
      return {
        deleted: true,
        deletedBy: deletion.attribution.deletedByDisplayName,
      };
  }
}

/** A computer that has not opened the task yet may not know the role. */
function saysNoAccess(frame: EpicStatusSnapshotFrame): boolean {
  return !("artifactPair" in frame) || frame.artifactPair === "none";
}

/**
 * The task's status stream. Holding it is also what keeps the task open on
 * the computer, which only then fetches the chats of other computers.
 */
export function createTaskStatus(
  remote: Remote,
  taskId: string,
): Readable<TaskStatus> & {
  /** Opens the stream again now, if the computer ended it. */
  retry(): void;
} {
  let reopen: () => void = () => undefined;
  const status = createPlane<TaskStatus>(UNKNOWN, (plane) => {
    let converting: EpicMigrationStatus | null = null;
    let cloudSync: EpicCloudSyncStatus = "connected";
    const sliceOf = remember(migrationSlice);
    const patch = (next: Partial<Omit<TaskStatus, "migration">>): void => {
      const status = { ...plane.get(), ...next };
      plane.set({
        ...status,
        migration: sliceOf(
          converting,
          status.sync.connection === "reconnecting",
          cloudSync,
        ),
      });
    };
    const open = () =>
      openLane(
        remote,
        (lane) =>
          new EpicStatusStreamClient({
            wsStreamClient: remote.streamClient,
            epicId: taskId,
            callbacks: {
              onSnapshot(frame, speaksDurabilityLegs) {
                if (!lane.current()) return;
                lane.received();
                const generation =
                  "chatMigrationGeneration" in frame
                    ? (frame.chatMigrationGeneration ?? null)
                    : null;
                converting = frame.migration;
                cloudSync = frame.cloudSyncStatus;
                const role = grantedRole(frame.permissionRole);
                patch({
                  role,
                  accessLost:
                    role === null &&
                    (saysNoAccess(frame) || plane.get().accessLost),
                  ...deletionIn(frame.deletion),
                  refusal: null,
                  chatMigration: applyChatMigrationChange(
                    plane.get().chatMigration,
                    { kind: "snapshot", generation },
                  ),
                  sync: syncOnDirty(
                    syncOnCloud(
                      plane.get().sync,
                      frame.cloudSyncStatus,
                      frame,
                      speaksDurabilityLegs,
                    ),
                    frame.dirty,
                  ),
                });
              },
              onTransition(frame, speaksDurabilityLegs) {
                if (!lane.current()) return;
                lane.received();
                if (frame.kind === "permissionChanged") {
                  const role = grantedRole(frame.permissionRole);
                  patch({ role, accessLost: role === null });
                } else if (frame.kind === "epicDeleted")
                  patch({
                    deleted: true,
                    deletedBy: frame.attribution.deletedByDisplayName,
                  });
                else if (frame.kind === "chatMigrationResult") {
                  const held = plane.get().chatMigration;
                  const chatMigration = applyChatMigrationChange(held, {
                    kind: "result",
                    frame,
                  });
                  if (chatMigration !== held) patch({ chatMigration });
                } else if (frame.kind === "cloudSyncStatus") {
                  const { sync } = plane.get();
                  const next = syncOnCloud(
                    sync,
                    frame.status,
                    frame,
                    speaksDurabilityLegs,
                  );
                  if (next === sync && frame.status === cloudSync) return;
                  cloudSync = frame.status;
                  patch({ sync: next });
                } else if (frame.kind === "dirtyChanged") {
                  const { sync } = plane.get();
                  const next = syncOnDirty(sync, frame.dirty);
                  if (next !== sync) patch({ sync: next });
                } else {
                  const migration = migrationIn(frame);
                  if (migration === undefined) return;
                  converting = migration;
                  patch({});
                }
              },
              onConnectionStatus: lane.resumableStatus,
            },
          }),
        (connection, continuity, reason) => {
          const { sync, refusal } = plane.get();
          const next = syncOnConnection(sync, connection, continuity);
          const refused = refusalIn(reason) ?? refusal;
          if (next !== sync || refused !== refusal)
            patch({ sync: next, refusal: refused });
        },
      );
    let close = open();
    reopen = () => {
      if (plane.get().sync.connection !== "closed") return;
      close();
      patch({ refusal: null, sync: reconnectingSync(plane.get().sync) });
      close = open();
    };
    return () => {
      reopen = () => undefined;
      close();
      // Nobody is reading now. The next reader starts a new connection.
      plane.set({ ...plane.get(), sync: reconnectingSync(plane.get().sync) });
    };
  });
  return {
    get: status.get,
    subscribe: status.subscribe,
    retry: () => reopen(),
  };
}
