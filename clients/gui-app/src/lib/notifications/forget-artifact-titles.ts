import type { QueryClient } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { knownFeedPayload } from "@/lib/notifications/feed-payload";
import { artifactTitleQueryKeys } from "@/lib/query-keys/artifact-title-query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
  type AuthState,
} from "@/stores/auth/auth-store";
import {
  taskLossFor,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";

/**
 * Forgets artifact titles, and ends the reads on their way, as soon as this
 * window learns that the viewer may not see them any more: all of them with
 * their verified session, and a task's when the cloud refused it or a new
 * notification says that somebody took their access away. Those on screen are
 * then read again. What one computer said about a task is about its own copy.
 */
export function forgetLostArtifactTitles(queryClient: QueryClient): () => void {
  const forgetTask = (viewerUserId: string, epicId: string): void => {
    void queryClient.resetQueries({
      queryKey: artifactTitleQueryKeys.task(viewerUserId, epicId),
    });
  };
  const stops = [
    useAuthStore.subscribe((state, previous) => {
      if (verifiedViewerOf(state) !== verifiedViewerOf(previous)) {
        queryClient.removeQueries({ queryKey: artifactTitleQueryKeys.all() });
      }
    }),
    useTaskLossRegister.subscribe((state, previous) => {
      const viewerUserId = verifiedViewerOf(useAuthStore.getState());
      if (viewerUserId === null) return;
      for (const epicId of Object.keys(state.byUserId[viewerUserId] ?? {})) {
        const [learned, known] = [state, previous].map(
          (register) =>
            taskLossFor(register, viewerUserId, POOL_HOST_ID, epicId)
              ?.sequence ?? 0,
        );
        if (learned > known) forgetTask(viewerUserId, epicId);
      }
    }),
    useCloudNotificationsStore.subscribe((state, previous) => {
      const viewerUserId = verifiedViewerOf(useAuthStore.getState());
      if (viewerUserId === null || state.rows === previous.rows) return;
      for (const [entryId, row] of Object.entries(state.rows)) {
        if (
          row === undefined ||
          row.entry.updatedAt === previous.rows[entryId]?.entry.updatedAt
        ) {
          continue;
        }
        const known = knownFeedPayload(row.entry);
        if (known?.kind === "collab_revoked") {
          forgetTask(viewerUserId, known.epicId);
        }
      }
    }),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

function verifiedViewerOf(state: AuthState): string | null {
  return authorizesCloudCapability(state.status)
    ? (state.contextMetadata?.userId ?? null)
    : null;
}
