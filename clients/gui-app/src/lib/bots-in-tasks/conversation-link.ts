import type { ChatsSlice } from "@/stores/epics/open-epic/types";
import {
  classifiableChat,
  classifyTaskChat,
  type TaskChatCensus,
} from "./classify-task-chat";

/** Where a chat's walk to its conversation stops. */
export interface ConversationLink {
  /**
   * The bot or thread the chat belongs to; or the first chat on the way the
   * task does not hold, or the one met again in a cycle.
   */
  readonly id: string;
  /** How many parents the walk followed to reach `id`. */
  readonly links: number;
}

/**
 * The bot or thread a chat belongs to, by the panel's own classification:
 * an agent's chat answers to its parent, up to the first chat that is not an
 * agent. Where an agent's parent is a chat, the census decides it, so its
 * artifacts are not needed.
 */
export function conversationLinkOf(
  chatId: string,
  chats: ChatsSlice["byId"],
  census: TaskChatCensus,
): ConversationLink {
  const seen = new Set<string>();
  let id = chatId;
  let links = 0;
  while (!seen.has(id)) {
    seen.add(id);
    if (!Object.hasOwn(chats, id)) return { id, links };
    const chat = chats[id];
    const parentId = chat.parentId;
    if (
      parentId === null ||
      classifyTaskChat(classifiableChat(chat), census) !== "agent"
    ) {
      return { id, links };
    }
    id = parentId;
    links += 1;
  }
  return { id, links };
}
