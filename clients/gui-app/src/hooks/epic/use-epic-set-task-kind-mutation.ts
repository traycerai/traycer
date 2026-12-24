import { useCallback } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type {
  SetTaskKindRequest,
  TaskKind,
} from "@traycer/protocol/host/epic/task-kind";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  cloudEpicTasksQueryKeyMatchesScope,
  epicListPinnedQueryKeyMatchesScope,
  epicTaskContextsQueryKeyMatchesScope,
  markCloudEpicTasksResettingInvalidationForScope,
} from "@/lib/cloud-epic-tasks-query/cache";
import { isTaskListReadKey } from "@/lib/query-keys/host-query-keys";
import { noteHistoryConfirmedWrite } from "@/lib/view-replica/history-replica";
import { notePinnedConfirmedWrite } from "@/lib/view-replica/pinned-replica";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The kinds a task can be changed to: `assistant` is set only at creation. */
export type ChangeableTaskKind = Exclude<TaskKind, "assistant">;

/** The request, plus the host that serves the task. */
export interface SetTaskKindVariables extends SetTaskKindRequest {
  readonly kind: ChangeableTaskKind;
  readonly hostId: string;
}

/**
 * Refetch every task list the person holds, and every read of `epicId` on
 * its own. A task's kind (or its owner, after a move) decides where it is
 * listed and how it is drawn, and a read before the write still names the
 * old one.
 */
export function invalidateTaskListsAfterTaskChange(
  queryClient: QueryClient,
  userId: string | null,
  epicId: string,
): void {
  if (userId === null) return;
  noteHistoryConfirmedWrite(userId);
  notePinnedConfirmedWrite(userId);
  const scope = { hostId: null, userId };
  markCloudEpicTasksResettingInvalidationForScope(queryClient, scope);
  void queryClient.invalidateQueries({
    predicate: (query) =>
      cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope) ||
      epicListPinnedQueryKeyMatchesScope(query.queryKey, scope) ||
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

/** What a failed change of kind says, by the kind asked for. */
function setTaskKindFailed(kind: ChangeableTaskKind): string {
  return kind === "factory"
    ? "Couldn't make this task a factory."
    : "Couldn't make this factory a task.";
}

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
    string | null,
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
      onMutate: () => {
        const auth = useAuthStore.getState();
        return auth.profile?.userId ?? auth.contextMetadata?.userId ?? null;
      },
      onSuccess: (_data, variables, userId) => {
        invalidateTaskListsAfterTaskChange(
          queryClient,
          userId,
          variables.epicId,
        );
      },
      onError: (error, variables) => {
        const failed = setTaskKindFailed(variables.kind);
        if (error.code === "FORBIDDEN") {
          toast.error(failed);
          return;
        }
        if (error.code === "E_WRITE_NOT_APPLIED") {
          toast.error(`${failed} Try again.`);
          return;
        }
        toastFromHostError(error, failed);
      },
    },
  });
}
