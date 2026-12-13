import { useShallow } from "zustand/react/shallow";
import { useThreadAnchorText } from "@/components/courier/use-thread-anchor-text";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  liveThreadAnchorId,
  threadDisplayTitle,
} from "@/lib/bots-in-tasks/start-thread";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

interface ThreadTabFacts {
  readonly title: string;
  readonly botChatId: string;
  readonly botHostId: string | null;
  readonly anchorMessageId: string | null;
}

/**
 * A thread's tab is named as its header, chip and panel row name it; `null`
 * for any other tab.
 */
export function useThreadTabTitle(
  epicId: string,
  tab: EpicCanvasTileRef,
): string | null {
  const chatId = tab.type === "chat" ? tab.id : null;
  const hostId = "hostId" in tab ? tab.hostId : null;
  const facts = useEpicStore(
    useShallow((s) => threadTabFacts(s, chatId, hostId)),
  );
  const anchorText = useThreadAnchorText({
    taskId: epicId,
    botChatId: facts?.botChatId ?? "",
    botHostId: facts?.botHostId ?? null,
    anchorMessageId: facts?.anchorMessageId ?? null,
  });
  return facts === null ? null : threadDisplayTitle(facts.title, anchorText);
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
  const bot = Object.hasOwn(s.chats.byId, botChatId)
    ? s.chats.byId[botChatId]
    : null;
  return {
    title: chat.title,
    botChatId,
    botHostId: bot?.hostId ?? hostId,
    anchorMessageId: liveThreadAnchorId(chat),
  };
}
