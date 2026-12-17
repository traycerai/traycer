import { useShallow } from "zustand/react/shallow";
import { displayTitle } from "@/lib/display-title";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

interface ThreadTabFacts {
  readonly title: string;
}

/**
 * A thread's tab is named as its header, chip and panel row name it; `null`
 * for any other tab.
 */
export function useThreadTabTitle(tab: EpicCanvasTileRef): string | null {
  const chatId = tab.type === "chat" ? tab.id : null;
  const hostId = "hostId" in tab ? tab.hostId : null;
  const facts = useMaybeEpicStore(
    useShallow((s) => threadTabFacts(s, chatId, hostId)),
    null,
  );
  return facts === null ? null : displayTitle(facts.title, "thread");
}

function threadTabFacts(
  s: OpenEpicState,
  chatId: string | null,
  hostId: string | null,
): ThreadTabFacts | null {
  if (chatId === null || !Object.hasOwn(s.chats.byId, chatId)) return null;
  const chat = s.chats.byId[chatId];
  const botChatId = chat.threadOf;
  if (botChatId === undefined) return null;
  // A record on another host than the tab's is another chat with the same id.
  if (hostId !== null && chat.hostId !== null && chat.hostId !== hostId) {
    return null;
  }
  return {
    title: chat.title,
  };
}
