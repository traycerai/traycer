import { useEffect } from "react";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
  type TaskChatRole,
} from "@/lib/bots-in-tasks";
import { useCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";

/** This task chat's role, or `null` when the task holds no such chat. */
function taskChatRoleOf(s: OpenEpicState, chatId: string): TaskChatRole | null {
  if (!Object.hasOwn(s.chats.byId, chatId)) return null;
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
  return classifyTaskChat(classifiableChat(chat), census);
}

/**
 * Whether this task's GUI chat is drawn as a conversation: a bot's chat or a
 * thread of one. A child agent's chat keeps the full transcript.
 */
export function useIsCourierChat(chatId: string): boolean {
  return useEpicStore((s) => {
    const role = taskChatRoleOf(s, chatId);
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

/**
 * While a bot's chat is on screen, in either view, the person has seen it up
 * to its newest change. A thread's header records its own.
 */
export function useMarkCourierBotSeen(chatId: string, visible: boolean): void {
  const updatedAt = useEpicStore((s) =>
    taskChatRoleOf(s, chatId) === "bot" ? s.chats.byId[chatId].updatedAt : null,
  );
  const markThreadSeen = useThreadReadStore((state) => state.markThreadSeen);
  useEffect(() => {
    if (!visible || updatedAt === null) return;
    markThreadSeen(chatId, updatedAt);
  }, [chatId, markThreadSeen, updatedAt, visible]);
}
