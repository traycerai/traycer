import { createContext } from "react";
import type { ChatPowers } from "@/lib/bots-in-tasks/chat-powers";

/**
 * A chat on another computer that runs an older Traycer: the host its notice
 * names and whose update it offers.
 */
export interface OlderComputerReason {
  readonly hostId: string;
}

/**
 * Why the chat a tile shows takes no person's message: the task's chats are
 * being updated, nothing has said it is open yet, or it lives on an older
 * computer. `null` when it is not for one of those reasons. Given by the chat
 * tile beside `messageInput`, which says only whether the message box shows:
 * the reason picks what stands in its place.
 */
export type ChatReadOnlyReason =
  | "unchecked"
  | "updating"
  | "unknown"
  | "unknown-elsewhere"
  | OlderComputerReason;

export const ChatReadOnlyReasonContext =
  createContext<ChatReadOnlyReason | null>(null);

/**
 * The reason a chat with `powers` takes no person's message in a tile, or
 * `null`. A chat nothing says is open, or one on an older computer, is closed
 * only for someone whose role may act on it, in a live view: a viewer keeps the
 * viewer's surface, and a published copy its own lock. A set-aside chat draws
 * no tile. A chat nothing says is open on a host other than the task's own is
 * `unknown-elsewhere`: the task's Try again asks the task's own host, so it is
 * not offered there, and opening the chat starts its own host's run.
 */
export function chatReadOnlyReason(
  powers: ChatPowers,
  view: {
    readonly live: boolean;
    readonly mayAct: boolean;
    readonly hostId: string;
    readonly onLaneHost: boolean;
  },
): ChatReadOnlyReason | null {
  switch (powers) {
    case "unchecked":
    case "updating":
      return powers;
    case "unknown":
      if (!view.live || !view.mayAct) return null;
      return view.onLaneHost ? "unknown" : "unknown-elsewhere";
    case "older":
      return view.live && view.mayAct ? { hostId: view.hostId } : null;
    case "full":
    case "set-aside":
      return null;
  }
}
