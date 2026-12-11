import { createContext, use } from "react";
import type { ChatTitleKind } from "./chat-title-kind";

/**
 * The kind of the chat a chat tile shows, for the sentences inside it that
 * name that chat ("This bot is waiting on a question"). The tile provides it;
 * outside one a chat is `chat`, which keeps the word "agent".
 */
export const ChatTitleKindContext = createContext<ChatTitleKind>("chat");

/** The kind of the chat whose tile this is; `chat` outside a chat tile. */
export function useTileChatTitleKind(): ChatTitleKind {
  return use(ChatTitleKindContext);
}
