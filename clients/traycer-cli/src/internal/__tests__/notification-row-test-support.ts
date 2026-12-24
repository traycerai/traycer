import {
  hostNotificationsCloudFeedRowSchemaV114 as rowSchema,
  type HostNotificationsCloudFeedRowV114,
} from "@traycer/protocol/host/notifications/contracts";

/**
 * An unread, finished chat's row in task `task-1`, with `entry` over it. Its
 * chat id is `entryId`, so a printed line names its row.
 */
export function notificationRow(
  entryId: string,
  entry: Readonly<Record<string, unknown>>,
  presentation: { epicTitle: string; chatTitle: string },
): HostNotificationsCloudFeedRowV114 {
  return rowSchema.parse({
    entryId,
    originHostId: "host-origin",
    coalesceKey: entryId,
    entry: {
      id: entryId,
      updatedAt: 1_000,
      readAt: null,
      epicId: "task-1",
      chatId: entryId,
      kind: "agent.stopped",
      sourceRef: null,
      severity: "done",
      outcome: "completed",
      payload: {
        kind: "chat",
        epicId: "task-1",
        chatId: entryId,
        agentName: "Fix checkout",
        taskTitle: "Checkout flow",
        outcome: "completed",
      },
      ...entry,
    },
    presentation,
  });
}

export const TITLES = { epicTitle: "Checkout flow", chatTitle: "Fix tests" };
