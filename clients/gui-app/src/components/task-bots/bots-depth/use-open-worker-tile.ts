import { useCallback, type MouseEvent } from "react";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";
import { displayTitle } from "@/lib/display-title";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";

/** Opens a worker's chat as a tile. */
export type OpenWorkerTile = (
  worker: TaskChatRow,
  event: MouseEvent<HTMLButtonElement>,
) => void;

/**
 * Opens a worker's chat from the view tab `viewTabId` as the composer's
 * worker list opens one: focused where it is already open, else placed by
 * the placement setting and the press's modifiers. Another person's worker
 * opens as the task's chats do, live or as its published copy. Opens nothing
 * while the task is not open.
 */
export function useOpenWorkerTile(
  epicId: string,
  viewTabId: string,
): OpenWorkerTile {
  const { openTile } = useEpicTileNavigation();
  return useCallback(
    (worker, event) => {
      const handle = getOpenEpicRegistry().peek(epicId);
      if (handle === null) return;
      openTile(
        {
          ...taskChatTileRef({
            taskId: epicId,
            chatId: worker.id,
            name: displayTitle(worker.title, "agent"),
            ownerHostId: worker.hostId,
            ownerUserId: worker.userId,
            ownerFromHostList: true,
            sessionHostId: handle.hostId,
          }),
          target: { tabId: viewTabId },
          gesture: "explicit",
          modifiers: modifiersFromMouseEvent(event),
          placement: null,
          dedupe: true,
          source: "direct_ui",
        },
        "user",
      );
    },
    [epicId, viewTabId, openTile],
  );
}
