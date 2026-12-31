import { useMemo } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import {
  deleteTaskFacts,
  summarizeTaskDelete,
  worktreeListDescription,
  type DeleteTasksSummary,
} from "@/components/epics/delete-tasks-summary";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { UNNAMED_HOST_LABEL, hostNameFromLabel } from "@/lib/host/host-name";
import { useWorkingEpicIds } from "@/stores/use-working-epic-ids";

/** The tasks a person has asked to delete, before they confirm. */
export interface DeleteTasksRequest {
  readonly ids: readonly string[];
  /** The rows of those tasks. An id without one is counted, not described. */
  readonly tasks: readonly {
    readonly item: HistoryItem;
    /** The computer the delete of this task is sent to. */
    readonly deletingHostId: string | null;
  }[];
  readonly fromSelectAll: boolean;
  /** The computer whose worktrees are offered. */
  readonly worktreeHostId: string | null;
}

export interface DeleteTasksDescription extends DeleteTasksSummary {
  /** The sentence above the worktrees. */
  readonly worktreesDescription: string;
}

/**
 * The words of the delete confirmation, for the desktop dialog and the phone's
 * sheet. Read by the confirmation itself: it follows which agents are working,
 * which the task list behind it has no need to re-render for.
 */
export function useDeleteTasksSummary(
  request: DeleteTasksRequest,
): DeleteTasksDescription {
  const workingIds = useWorkingEpicIds();
  const localHostId = useReactiveLocalHostId();
  const { data: directory } = useHostDirectoryList();
  return useMemo(() => {
    const computers = (directory ?? []).filter(
      (entry) => entry.hostId !== POOL_HOST_ID,
    );
    const computerName = (hostId: string): string | null => {
      if (hostId === localHostId) return "this computer";
      const entry = computers.find((computer) => computer.hostId === hostId);
      const name = hostNameFromLabel(entry?.label ?? null, hostId);
      return name === UNNAMED_HOST_LABEL ? null : name;
    };
    const { worktreeHostId } = request;
    return {
      ...summarizeTaskDelete({
        ids: request.ids,
        facts: request.tasks.map(({ item, deletingHostId }) =>
          deleteTaskFacts(item, {
            working: workingIds.has(item.epicId),
            tellPinned: request.fromSelectAll,
            deletingHostId,
            computerName,
          }),
        ),
      }),
      worktreesDescription: worktreeListDescription(
        computers.length > 1 && worktreeHostId !== null
          ? computerName(worktreeHostId)
          : null,
      ),
    };
  }, [directory, localHostId, request, workingIds]);
}
