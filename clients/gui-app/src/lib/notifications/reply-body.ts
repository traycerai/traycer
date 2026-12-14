import type { HostAgentActivity } from "@/stores/agent-activity-store";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";

// Waiting is reported by the chat's own host. A fleet-only working set
// cannot tell a quiet agent from one still expecting a reply.
export function notificationBody(
  row: Pick<MergedNotificationRow, "body" | "payload">,
  byHost: ReadonlyMap<string, HostAgentActivity>,
): string {
  const chat = row.payload;
  if (
    chat?.kind !== "chat" ||
    chat.personReply === undefined ||
    chat.hostId === undefined ||
    chat.chatId === undefined
  )
    return row.body;
  const host = byHost.get(chat.hostId);
  if (host?.connectionStatus !== "open" || !host.stateFrameSeenThisEpoch)
    return row.body;
  const activity = host.byEpic.get(chat.epicId);
  if (activity?.working.has(chat.chatId)) return `Still working • ${row.body}`;
  if (activity?.awaitingReplies?.has(chat.chatId)) {
    return `Waiting on another agent • ${row.body}`;
  }
  return `Done • ${row.body}`;
}
