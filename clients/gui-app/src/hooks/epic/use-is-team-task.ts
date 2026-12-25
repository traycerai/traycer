import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  findCachedTaskContext,
  subscribeToTaskContextsCaches,
} from "@/lib/cloud-epic-tasks-query/cache";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

/**
 * Whether a task stands in a team, for any member of it. A member's own role
 * on a team's task is editor, so the role does not say. Read from the answers
 * the app holds about its open tasks: false while none names the task.
 */
export function useIsTeamTask(
  taskId: string,
  personalEnvironmentId: string,
): boolean {
  const queryClient = useQueryClient();
  const userId = useAuthStore(signedInUserId);
  const subscribe = useCallback(
    (onChange: () => void) =>
      userId === null
        ? () => undefined
        : subscribeToTaskContextsCaches(
            queryClient,
            { hostId: null, userId },
            onChange,
          ),
    [queryClient, userId],
  );
  return useSyncExternalStore(subscribe, () => {
    if (userId === null) return false;
    const context = findCachedTaskContext(
      queryClient,
      { hostId: null, userId },
      taskId,
    );
    if (context === null) return false;
    const { task, ownerEnvironmentId } = context;
    return ownerEnvironmentId === undefined
      ? task.epic?.permission?.accessType === "organization"
      : ownerEnvironmentId !== personalEnvironmentId;
  });
}
