import { useCallback } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { SetTaskKindRequest } from "@traycer/protocol/host/epic/task-kind";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  cloudEpicTasksQueryKeyMatchesScope,
  epicTaskContextsQueryKeyMatchesScope,
} from "@/lib/cloud-epic-tasks-query/cache";
import { isTaskListReadKey } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The request, plus the host that serves the task. */
export interface SetTaskKindVariables extends SetTaskKindRequest {
  readonly hostId: string;
}

/**
 * Refetch every task list the person holds, and every read of `epicId` on
 * its own. A task's kind decides which category it is listed under, and a
 * read before the write still names the old one.
 */
export function invalidateTaskListsAfterKindChange(
  queryClient: QueryClient,
  epicId: string,
): void {
  const userId = useAuthStore.getState().profile?.userId ?? null;
  if (userId === null) return;
  const scope = { hostId: null, userId };
  void queryClient.invalidateQueries({
    predicate: (query) =>
      cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope) ||
      (epicTaskContextsQueryKeyMatchesScope(query.queryKey, scope) &&
        readsTask(query.queryKey, epicId)),
  });
}

/**
 * Whether an `epic.getTaskContexts` key's request names `epicId`. The task
 * list's read of a host names whichever of its tasks are open, so it counts.
 */
function readsTask(queryKey: readonly unknown[], epicId: string): boolean {
  if (isTaskListReadKey(queryKey)) return true;
  const params = queryKey[3];
  return (
    typeof params === "object" &&
    params !== null &&
    "taskIds" in params &&
    Array.isArray(params.taskIds) &&
    params.taskIds.includes(epicId)
  );
}

const SET_TASK_KIND_FAILED = "Couldn't make this task a factory.";

/**
 * `epic.setTaskKind`, sent to the host that serves the task. A write the
 * cloud did not save changed nothing, so its toast asks for the same press
 * again; a task that is gone or the person may no longer change
 * (`FORBIDDEN`) gets the plain message.
 */
export function useEpicSetTaskKind() {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const clientForVariables = useCallback(
    (variables: SetTaskKindVariables) =>
      resolveNamedHostClient(binding, variables.hostId),
    [binding],
  );
  return useHostMutation<
    HostRpcRegistry,
    "epic.setTaskKind",
    unknown,
    SetTaskKindVariables
  >({
    client: clientForVariables,
    method: "epic.setTaskKind",
    mapVariables: ({ epicId, kind, appearance }) => ({
      epicId,
      kind,
      appearance,
    }),
    options: {
      onSuccess: (_data, variables) => {
        invalidateTaskListsAfterKindChange(queryClient, variables.epicId);
      },
      onError: (error) => {
        if (error.code === "FORBIDDEN") {
          toast.error(SET_TASK_KIND_FAILED);
          return;
        }
        if (error.code === "E_WRITE_NOT_APPLIED") {
          toast.error(`${SET_TASK_KIND_FAILED} Try again.`);
          return;
        }
        toastFromHostError(error, SET_TASK_KIND_FAILED);
      },
    },
  });
}
