import { useEpicStore } from "@/hooks/use-epic-store";
import { useCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";

/**
 * Whether this task's GUI chat is drawn as a bot's conversation: every chat
 * whose parent is not another chat or terminal agent of the same task. A child
 * agent's chat, whose parent is one, keeps the full transcript.
 */
export function useIsCourierChat(chatId: string): boolean {
  return useEpicStore((s) => {
    if (!Object.hasOwn(s.chats.byId, chatId)) return false;
    const parentId = s.chats.byId[chatId].parentId;
    if (parentId === null) return true;
    return (
      !Object.hasOwn(s.chats.byId, parentId) &&
      !Object.hasOwn(s.tuiAgents.byId, parentId)
    );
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
