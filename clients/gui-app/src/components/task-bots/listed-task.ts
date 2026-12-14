import { useMemo, useSyncExternalStore } from "react";
import {
  groupInputFromTask,
  type TaskListBadgeColor,
  type TaskListGroupInput,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useTaskListing } from "@/components/layout/tabs/side-strip/task-list-tab-rows";
import { useEpicGetTaskContextsForClient } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  getEpicSessionHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { nextFactoryBadgeColor } from "./intro-draft-list";

const NO_TASK_IDS: readonly string[] = [];

/**
 * A task as one computer reads it, to change its kind there: the computer
 * that serves its session, else the one this app follows. The kind is that
 * computer's own answer and no other host's row, and a change is written to
 * the same computer.
 */
export interface ListedTask {
  /** The computer's row for the task; `null` until it has answered with one. */
  readonly row: TaskListGroupInput | null;
  /** Its read is on its way, or refreshing an answer it already gave. */
  readonly reading: boolean;
  /** Its latest read failed. */
  readonly failed: boolean;
  /** The computer the task is read through and a change is written to. */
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
 * `taskId` as one computer reads it (`ListedTask`). The task list's rows,
 * which another computer's listing may have supplied, never stand for it:
 * the read, the check that the computer can change a kind, and the write all
 * name the same computer.
 */
export function useListedTask(taskId: string): ListedTask {
  const sessionHostId = useTaskSessionHostId(taskId);
  const client = useHostClientForHostId(sessionHostId);
  const { hostId } = useReactiveHostReadiness(client);
  const viewerId = useTaskListing().viewerId;
  const taskIds = useMemo(
    () => (hostId === null ? NO_TASK_IDS : [taskId]),
    [hostId, taskId],
  );
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const read = useEpicGetTaskContextsForClient(client, taskIds, viewerId, {
    enabled: cloudAuthorized,
  });
  const answer = read.resolutionsById.has(taskId)
    ? (read.tasksById.get(taskId) ?? null)
    : null;
  const row = answer === null ? null : groupInputFromTask(answer);
  // A computer that said nothing about home is not taken for keeping it
  // only on itself; it refuses the change of kind if it does.
  const local =
    read.homeAnsweredTaskIds.has(taskId) && read.localHomedTaskIds.has(taskId);
  return {
    row: row === null ? null : { ...row, homeLocal: local },
    reading: read.pendingTaskIds.has(taskId) || read.isFetching,
    failed: read.error !== null,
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
