import { useEpicStore } from "@/hooks/use-epic-store";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
} from "@/lib/bots-in-tasks";
import { useCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";

/**
 * Whether this task's GUI chat is drawn as a conversation: a bot's chat or a
 * thread of one. A child agent's chat keeps the full transcript.
 */
export function useIsCourierChat(chatId: string): boolean {
  return useEpicStore((s) => {
    if (!Object.hasOwn(s.chats.byId, chatId)) return false;
    const chat = s.chats.byId[chatId];
    const parentId = chat.parentId;
    // Classification reads the census only for this chat's parent, so a
    // census of that one id answers as the whole task's would.
    const census = censusOf({
      chatIds:
        parentId !== null && Object.hasOwn(s.chats.byId, parentId)
          ? [parentId]
          : [],
      terminalAgentIds:
        parentId !== null && Object.hasOwn(s.tuiAgents.byId, parentId)
          ? [parentId]
          : [],
    });
    const role = classifyTaskChat(classifiableChat(chat), census);
    return role === "bot" || role === "thread";
  });
}

/**
 * Whether this chat draws as a conversation: a bot's chat this device does
 * not keep in Detailed view.
 */
export function useCourierChatSkin(chatId: string): boolean {
  const courierChat = useIsCourierChat(chatId);
  const detailed = useCourierDetailedView(chatId);
  return courierChat && !detailed;
}
