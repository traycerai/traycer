import type { HostAgentActivity } from "@/stores/agent-activity-store";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";

// Prefer the chat host's own activity when it is available. A connected
// fleet stream can also report positive activity for a remote chat.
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
  const own = byHost.get(chat.hostId);
  if (own?.connectionStatus === "open" && own.stateFrameSeenThisEpoch) {
    const activity = own.byEpic.get(chat.epicId);
    if (activity?.working.has(chat.chatId))
      return `Still working • ${row.body}`;
    if (activity?.awaitingReplies?.has(chat.chatId)) {
      return `Waiting on another agent • ${row.body}`;
    }
    return `Done • ${row.body}`;
  }

  return fleetReplyBody(row.body, chat.epicId, chat.chatId, byHost);
}

function fleetReplyBody(
  preview: string,
  epicId: string,
  chatId: string,
  byHost: ReadonlyMap<string, HostAgentActivity>,
): string {
  let waiting = false;
  for (const host of byHost.values()) {
    if (
      host.connectionStatus !== "open" ||
      !host.stateFrameSeenThisEpoch ||
      host.servedBy !== "cloud" ||
      host.cloudSyncStatus !== "connected"
    )
      continue;
    const activity = host.byEpic.get(epicId);
    if (activity?.working.has(chatId)) return `Still working • ${preview}`;
    waiting ||= activity?.awaitingReplies?.has(chatId) === true;
  }
  return waiting ? `Waiting on another agent • ${preview}` : preview;
}
