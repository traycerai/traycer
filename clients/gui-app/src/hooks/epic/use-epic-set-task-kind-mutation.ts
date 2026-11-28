import { useCallback } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { SetTaskKindRequest } from "@traycer/protocol/host/epic/task-kind";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { toastFromHostError } from "@/lib/host-error-toast";
import { cloudEpicTasksQueryKeyMatchesScope } from "@/lib/cloud-epic-tasks-query/cache";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The request, plus the host that serves the task. */
export interface SetTaskKindVariables extends SetTaskKindRequest {
  readonly hostId: string;
}

const SET_TASK_KIND_FAILED = "Couldn't make this task a factory.";

/**
 * Refetch every task list the person holds. A task's kind decides which
 * category it is listed under, and a list read before the write still names
 * the old one.
 */
export function invalidateTaskListsAfterKindChange(
  queryClient: QueryClient,
): void {
  const userId = useAuthStore.getState().profile?.userId ?? null;
  if (userId === null) return;
  void queryClient.invalidateQueries({
    predicate: (query) =>
      cloudEpicTasksQueryKeyMatchesScope(query.queryKey, {
        hostId: null,
        userId,
      }),
  });
}

/** `epic.setTaskKind`, sent to the host that serves the task. */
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
    mapVariables: ({ epicId, kind, badgeColor, contactChatId }) => ({
      epicId,
      kind,
      badgeColor,
      contactChatId,
    }),
    options: {
      onSuccess: () => {
        invalidateTaskListsAfterKindChange(queryClient);
      },
      onError: (error) => {
        toastFromHostError(error, SET_TASK_KIND_FAILED);
      },
    },
  });
}
