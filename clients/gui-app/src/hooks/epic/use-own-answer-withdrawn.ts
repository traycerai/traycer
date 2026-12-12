import { unansweredLoss } from "@/lib/epics/open-task-pin-reading";
import {
  taskLossFor,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { subscribeToTaskContextsCaches } from "@/lib/cloud-epic-tasks-query/cache";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

/** A chip can revoke editing after the menu settles. A regrant can have
 * identical fields, so observe the dispatch evidence on the cached response
 * while a loss is outstanding, independently of the projected task. */
export function useOwnAnswerWithdrawn(
  userId: string | null,
  hostId: string | null,
  epicId: string,
): boolean {
  const queryClient = useQueryClient();
  const loss = useTaskLossRegister((state) =>
    taskLossFor(state, userId, hostId, epicId),
  );
  const subscribe = useCallback(
    (notify: () => void) => {
      if (loss === null || loss.loss === "gone" || userId === null)
        return () => undefined;
      return subscribeToTaskContextsCaches(
        queryClient,
        { userId, hostId },
        epicId,
        notify,
      );
    },
    [loss, userId, hostId, epicId, queryClient],
  );
  return useSyncExternalStore(subscribe, () => {
    if (loss === null || userId === null) return false;
    const answer = queryClient.getQueryData(
      hostQueryKeys.epicTaskContexts(hostId, userId, [epicId]),
    );
    return unansweredLoss(answer, loss) !== null;
  });
}
