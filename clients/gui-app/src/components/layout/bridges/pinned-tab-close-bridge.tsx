import { useEffect } from "react";
import type {
  ListPinnedTasksResponse,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { registerPinnedTabCloser } from "@/components/layout/dialogs/pinned-tab-close";
import {
  listTaskIdOf,
  pinnedRowHostId,
  useUnpinPinnedTask,
} from "@/components/layout/tabs/side-strip/pinned-task-unpin";
import {
  useEpicListPinned,
  useEpicListPinnedPeerId,
} from "@/hooks/epic/use-epic-list-pinned-query";
import { usePendingSetPinnedChanges } from "@/hooks/epic/use-epic-set-pinned-mutation";

/**
 * Tells the tab close flow which tasks are pinned and unpins the one whose
 * last tab a person closed, the way Unpin does on a pin that is not open: the
 * same address and the same toast with Undo. Undo pins the task again and
 * leaves its tab closed. Mounted once per window, where the host is ready.
 */
export function PinnedTabCloseBridge(): null {
  const pinnedData = useEpicListPinned().data;
  const pinnedPeerId = useEpicListPinnedPeerId();
  const pendingPinChanges = usePendingSetPinnedChanges();
  const unpinPinnedTask = useUnpinPinnedTask();
  useEffect(
    () =>
      registerPinnedTabCloser({
        isPinned: (epicId) =>
          pinnedTaskOf(pinnedData, pendingPinChanges, epicId) !== undefined,
        unpin: (epicId, title) => {
          const task = pinnedTaskOf(pinnedData, pendingPinChanges, epicId);
          if (task === undefined) return;
          const isLocalHome = task.home === "local";
          unpinPinnedTask({
            epicId,
            title,
            isLocalHome,
            dispatchHostId: pinnedRowHostId(isLocalHome, pinnedPeerId),
          });
        },
      }),
    [pendingPinChanges, pinnedData, pinnedPeerId, unpinPinnedTask],
  );
  return null;
}

/**
 * The saved pin of a task, unless an unpin of it is already on its way. A pin
 * still being saved is not in the list yet, so it is not counted.
 */
function pinnedTaskOf(
  pinnedData: ListPinnedTasksResponse | undefined,
  pendingPinChanges: ReadonlyMap<string, boolean>,
  epicId: string,
): ListTaskLight | undefined {
  if (pinnedData === undefined || pendingPinChanges.get(epicId) === false) {
    return undefined;
  }
  return pinnedData.tasks.find((task) => listTaskIdOf(task) === epicId);
}
