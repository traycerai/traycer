import {
  directHistoryGrant,
  taskContextsAt14,
} from "@/lib/history-composition/test-support/history-wire-fixtures";

const USER_ID = "user-1";

/**
 * A host client that answers `epic.getTaskContexts`, for a strip suite that
 * runs the real task-pin hooks. `pinned` holds the task ids the host reports
 * as pinned, and is read at each request.
 */
export function taskPinHostClient(hostId: string, pinned: ReadonlySet<string>) {
  return {
    getActiveHostId: () => hostId,
    getRequestContextUserId: () => USER_ID,
    requestWithSignal: (
      _method: "epic.getTaskContexts",
      params: { readonly taskIds: ReadonlyArray<string> },
    ) =>
      Promise.resolve(
        taskContextsAt14(
          params.taskIds,
          params.taskIds.map((taskId) => ({
            kind: "cloud-found" as const,
            taskId,
            title: taskId,
            grant: directHistoryGrant("owner", USER_ID),
            recentAt: 10,
            pinned: pinned.has(taskId),
          })),
        ),
      ),
  };
}

/** The signed-in viewer the fixture's client answers for. */
export const TASK_PIN_VIEWER = {
  profile: { userId: USER_ID, userName: "U", email: "u@example.invalid" },
  context: { userId: USER_ID, username: "U" },
};
