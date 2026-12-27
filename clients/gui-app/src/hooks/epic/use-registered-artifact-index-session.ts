import { useCallback, useSyncExternalStore } from "react";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

/**
 * The index lane session this window holds for `epicId`, read by epic rather
 * than through a tab's provider: for a surface that shows a task's artifacts
 * outside its tabs (a drag preview, a mention list, the communication graph).
 * `null` with no epic, or while the epic is not read through the lane.
 */
export function useRegisteredArtifactIndexSession(
  epicId: string | null,
): ArtifactIndexSession | null {
  const controller = getEpicSessionController();
  const subscribe = useCallback(
    (listener: () => void) => controller.subscribe(listener),
    [controller],
  );
  const read = useCallback(
    () =>
      epicId === null ? null : controller.readArtifactIndexSession(epicId),
    [controller, epicId],
  );
  return useSyncExternalStore(subscribe, read, () => null);
}

/**
 * {@link useRegisteredArtifactIndexSession}, kept while the task's index is
 * held: for drawing what it last confirmed, never for an action or an answer.
 */
export function useRegisteredArtifactIndexDisplaySession(
  epicId: string | null,
): ArtifactIndexSession | null {
  const controller = getEpicSessionController();
  const subscribe = useCallback(
    (listener: () => void) => controller.subscribe(listener),
    [controller],
  );
  const read = useCallback(
    () =>
      epicId === null
        ? null
        : controller.readArtifactIndexDisplaySession(epicId),
    [controller, epicId],
  );
  return useSyncExternalStore(subscribe, read, () => null);
}
