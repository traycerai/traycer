import { createContext } from "react";

/**
 * Why the chat a tile shows takes no person's message while the task's chats
 * are updated, or `null` when it is not for that reason. Given by the chat
 * tile beside `messageInput`, which says only whether the message box shows:
 * the reason picks what stands in its place.
 */
export const ChatReadOnlyReasonContext = createContext<
  "unchecked" | "updating" | null
>(null);
