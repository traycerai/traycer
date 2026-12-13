import { useMemo, useSyncExternalStore } from "react";
import type {
  TaskListBadgeColor,
  TaskListGroupInput,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import {
  placedOpenTask,
  readsOnServingHost,
  useTaskListing,
} from "@/components/layout/tabs/side-strip/task-list-tab-rows";
import { useEpicGetTaskContextsForClient } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import type { HostTaskRead } from "@/lib/epics/host-task-reads";
import {
  getEpicSessionHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  cloudTaskIdsForAccount,
  useHostLocalTasksStore,
} from "@/stores/layout/host-local-tasks-store";
import { nextFactoryBadgeColor } from "./intro-draft-list";

const NO_TASK_IDS: readonly string[] = [];

/** A task as the task list reads it. */
export interface ListedTask {
  /** `null` until a read names the task. */
  readonly row: TaskListGroupInput | null;
  /** Its read by id is still on its way. */
  readonly reading: boolean;
  /**
   * The host the task was read through, which a change of its kind is sent
   * to; `null` while there is none.
   */
  readonly hostId: string | null;
}

function subscribeTaskSessions(listener: () => void): () => void {
  return getOpenEpicRegistry().subscribe(listener);
}

/** The host serving `taskId`'s open session; `null` while it names none. */
function useTaskSessionHostId(taskId: string): string | null {
  return useSyncExternalStore(
    subscribeTaskSessions,
    () => getEpicSessionHostId(taskId),
    () => null,
  );
}

/**
 * `taskId` as the task list reads it (`placedOpenTask`), read through the
 * host serving its session, which is the host a change of its kind is sent
 * to; the app's host while the session names none. Another host's row of the
 * same id never stands for it.
 */
export function useListedTask(taskId: string): ListedTask {
  const sessionHostId = useTaskSessionHostId(taskId);
  const listing = useTaskListing();
  const viewerId = listing.viewerId;
  const hostId = sessionHostId ?? listing.listHostId;
  const asks = readsOnServingHost(listing, taskId, hostId);
  const taskIds = useMemo(
    () => (asks ? [taskId] : NO_TASK_IDS),
    [asks, taskId],
  );
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const read = useEpicGetTaskContextsForClient(
    useHostClientForHostId(sessionHostId),
    taskIds,
    viewerId,
    { enabled: cloudAuthorized },
  );
  // This read's own answer, and no other read's.
  const own: HostTaskRead | undefined = read.resolutionsById.has(taskId)
    ? {
        row: read.tasksById.get(taskId) ?? null,
        local: read.homeAnsweredTaskIds.has(taskId)
          ? read.localHomedTaskIds.has(taskId)
          : null,
      }
    : undefined;
  const cloudTaskIds = useHostLocalTasksStore((state) =>
    cloudTaskIdsForAccount(state, viewerId),
  );
  return {
    row: placedOpenTask({
      id: taskId,
      hostId,
      listing,
      read: own,
      cloudTaskIds,
    }).row,
    reading: read.pendingTaskIds.has(taskId),
    hostId,
  };
}

/** The colour a task takes when it is made a factory now. */
export function useNextFactoryBadgeColor(): TaskListBadgeColor {
  const { listed } = useTaskListing();
  return useMemo(
    () =>
      nextFactoryBadgeColor(
        [...listed.values()]
          .filter((row) => row.kind === "factory")
          .map((row) => row.badgeColor),
      ),
    [listed],
  );
}
