import { courierDayLabel } from "@/components/courier/courier-time-label";
import { botOfChat } from "@/components/courier/use-courier-chat-scope";
import { useNamedChat } from "@/hooks/chats/use-hold-task-chats";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { displayTitle } from "@/lib/display-title";
import { useSampledNowWhen } from "@/lib/relative-time";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/** Thread and activity labels follow their own chat, even when it is closed. */
export function useConversationTabTitle(tab: EpicCanvasTileRef): string | null {
  let chatId: string | null = null;
  if (tab.type === "outside-activity") chatId = tab.chatId;
  else if (tab.type === "chat") chatId = tab.id;
  useNamedChat(chatId, true);
  const now = useSampledNowWhen(tab.type === "outside-activity");
  const name = useMaybeEpicStore((s) => conversationName(s, tab), null);
  if (tab.type !== "outside-activity") return name;
  const day = courierDayLabel(tab.day, now);
  return [name, tab.name, day === "Today" ? "today" : day]
    .filter(Boolean)
    .join(" · ");
}

function conversationName(
  s: OpenEpicState,
  tab: EpicCanvasTileRef,
): string | null {
  if (tab.type !== "outside-activity" && tab.type !== "chat") return null;
  const chatId = tab.type === "outside-activity" ? tab.chatId : tab.id;
  if (!Object.hasOwn(s.chats.byId, chatId)) return null;
  const chat = s.chats.byId[chatId];
  // A record on another host than the tab's is another chat with the same id.
  if (chat.hostId !== null && chat.hostId !== tab.hostId) {
    return null;
  }
  if (tab.type === "chat")
    return chat.threadOf === undefined
      ? null
      : displayTitle(chat.title, "thread");
  if (tab.ownerUserId !== undefined && chat.userId !== tab.ownerUserId)
    return null;
  return botOfChat(s, chatId)?.botName ?? null;
}
