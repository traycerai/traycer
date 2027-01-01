import { useMemo } from "react";
import {
  groupInputFromTask,
  type TaskListBadgeColor,
  type TaskListGroupInput,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useTaskListing } from "@/components/layout/tabs/side-strip/task-list-tab-rows";
import { useEpicGetTaskContextsForClient } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useTaskSessionHostId } from "@/hooks/epics/use-task-session-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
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
  /**
   * Whether the task is kept only on that computer, by its answer; until it
   * has answered, by the task list.
   */
  readonly keptLocally: boolean;
  /** Its read is on its way, or refreshing an answer it already gave. */
  readonly reading: boolean;
  /** Its latest read failed. */
  readonly failed: boolean;
  /** The computer the task is read through and a change is written to. */
  readonly hostId: string | null;
}

/** Check kind changes on the same computer that reads and writes the task. */
export function useListedTask(taskId: string): ListedTask {
  const sessionHostId = useTaskSessionHostId(taskId);
  const client = useHostClientForHostId(sessionHostId);
  const { hostId } = useReactiveHostReadiness(client);
  const { viewerId, listed } = useTaskListing();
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
  const homeAnswered = read.homeAnsweredTaskIds.has(taskId);
  const local = homeAnswered && read.localHomedTaskIds.has(taskId);
  return {
    row: row === null ? null : { ...row, homeLocal: local },
    keptLocally: homeAnswered ? local : listed.get(taskId)?.homeLocal === true,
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
