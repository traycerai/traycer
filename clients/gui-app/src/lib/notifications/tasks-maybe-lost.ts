import { knownFeedPayload } from "@/lib/notifications/feed-payload";
import {
  taskLossFor,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";

/**
 * Calls `onMaybeLost` for a task each time this window learns that the viewer
 * may have lost it: from the register of lost tasks, or from a new
 * notification that somebody took their access away.
 */
export function watchTasksMaybeLost(
  viewerUserId: string,
  onMaybeLost: (epicId: string) => void,
): () => void {
  const stopRegister = useTaskLossRegister.subscribe((state, previous) => {
    const tasks = state.byUserId[viewerUserId] ?? {};
    const before = previous.byUserId[viewerUserId] ?? {};
    for (const epicId of Object.keys(tasks)) {
      if (tasks[epicId] === before[epicId]) continue;
      const learned = taskLossFor(state, viewerUserId, null, epicId);
      const known = taskLossFor(previous, viewerUserId, null, epicId);
      if (learned !== null && learned.sequence > (known?.sequence ?? 0)) {
        onMaybeLost(epicId);
      }
    }
  });
  const stopFeed = useCloudNotificationsStore.subscribe((state, previous) => {
    if (state.rows === previous.rows) return;
    for (const [entryId, row] of Object.entries(state.rows)) {
      if (
        row === undefined ||
        row.entry.updatedAt === previous.rows[entryId]?.entry.updatedAt
      ) {
        continue;
      }
      const known = knownFeedPayload(row.entry);
      if (known?.kind === "collab_revoked") onMaybeLost(known.epicId);
    }
  });
  return () => {
    stopRegister();
    stopFeed();
  };
}
