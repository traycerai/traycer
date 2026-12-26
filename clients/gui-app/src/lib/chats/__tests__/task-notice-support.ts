/** Rows of the cloud's notification feed about a task's chats. */
import type { HostNotificationsCloudFeedRowV114 } from "@traycer/protocol/host/notifications/contracts";
import { LOOKUP_HOST_ID } from "./chat-lookup-fixture";

export function failureRow(
  chatId: string,
  epicId: string,
): HostNotificationsCloudFeedRowV114 {
  const id = `failed-${chatId}`;
  return cloudRow(id, {
    id,
    updatedAt: 10,
    readAt: null,
    kind: "agent.stopped",
    sourceRef: id,
    severity: "failure",
    outcome: "errored",
    epicId,
    chatId,
    payload: {
      kind: "chat",
      epicId,
      chatId,
      agentName: "Agent",
      taskTitle: "Task",
      outcome: "errored",
    },
  });
}

export function cloudRow(
  entryId: string,
  entry: HostNotificationsCloudFeedRowV114["entry"],
): HostNotificationsCloudFeedRowV114 {
  return {
    entryId,
    originHostId: LOOKUP_HOST_ID,
    coalesceKey: entryId,
    entry,
    presentation: { epicTitle: "Task", chatTitle: "Chat" },
  };
}
