import { createContext } from "react";

/**
 * A chat on another computer that runs an older Traycer: the host its notice
 * names and whose update it offers.
 */
export interface OlderComputerReason {
  readonly hostId: string;
}

/**
 * Why the chat a tile shows takes no person's message: the task's chats are
 * being updated, or it lives on an older computer. `null` when it is not for
 * one of those reasons. Given by the chat tile beside `messageInput`, which
 * says only whether the message box shows: the reason picks what stands in
 * its place.
 */
export type ChatReadOnlyReason = "unchecked" | "updating" | OlderComputerReason;

export const ChatReadOnlyReasonContext =
  createContext<ChatReadOnlyReason | null>(null);
