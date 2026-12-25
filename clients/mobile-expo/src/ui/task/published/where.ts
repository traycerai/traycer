import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { isUnlabelledCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { displayTitle } from "@/lib/display-title";
import type { Chat } from "../../../client";
import type { Places } from "../live";

/** Whether a team's computer keeps the chat, rather than one member's. */
export function onTeamComputer(chat: CloudChatSummaryV14): boolean {
  return chat.identity.ownerUserId.startsWith("env_");
}

/** Whether the chat opens on its own computer, which wakes for it if asleep. */
export function opensLive(chat: CloudChatSummaryV14, places: Places): boolean {
  if (!onTeamComputer(chat)) return false;
  const place = places.get(chat.ownerHostId);
  return place !== undefined && place.away !== "Offline";
}

export function kindOf(chat: CloudChatSummaryV14): ChatTitleKind {
  if (isUnlabelledCloudChat(chat)) return "chat";
  return chat.chatKind === "thread" ? "thread" : "bot";
}

/** The chat as its own computer serves it. */
export function liveChat(chat: CloudChatSummaryV14): Chat {
  const thread = chat.chatKind === "thread";
  return {
    id: chat.identity.chatId,
    title: displayTitle(chat.title ?? "", thread ? "thread" : "bot"),
    kind: thread ? "thread" : "bot",
    parentId: chat.parentChatId,
    threadOf: chat.threadOf ?? null,
    createdAt: chat.createdAt,
    updatedAt: chat.metadataUpdatedAt,
    remoteHostId: chat.ownerHostId,
  };
}
