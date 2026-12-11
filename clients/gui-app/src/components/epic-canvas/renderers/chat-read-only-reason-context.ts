import { createContext } from "react";
import { CHAT_NOT_CHECKED_CODE } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatPowers } from "@/lib/bots-in-tasks/chat-powers";
import type { ChatPersonWriteAnswer } from "@/stores/chats/chat-session-store";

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
 * the reason picks what stands in its place. The `-elsewhere` forms are a
 * chat on a host other than the task's own, whose Try again asks the task's
 * own host, so it is not offered there.
 */
export type ChatReadOnlyReason =
  | "unchecked"
  | "unchecked-elsewhere"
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

/**
 * {@link chatReadOnlyReason}, with what the chat's own host says of a person's
 * write on its stream (`null`: it has not said). That answer wins over the
 * task's view of the chat, short of a chat the task's host set aside. An
 * agent's chat is closed by the agent rule ({@link answersAsAgent}), not here;
 * a refusal this app cannot name is read as unknown, never as open.
 */
export function chatReadOnlyReasonAnswered(
  powers: ChatPowers,
  answer: ChatPersonWriteAnswer | null,
  view: {
    readonly live: boolean;
    readonly mayAct: boolean;
    readonly hostId: string;
    readonly onLaneHost: boolean;
  },
): ChatReadOnlyReason | null {
  if (answer === null || powers === "set-aside")
    return chatReadOnlyReason(powers, view);
  const { refusal } = answer;
  if (refusal === null) return null;
  switch (refusal.code) {
    case AGENT_CHAT_READ_ONLY_CODE:
      return null;
    case CHAT_BEING_UPDATED_CODE:
      return "updating";
    case CHAT_NOT_CHECKED_CODE:
      return view.onLaneHost ? "unchecked" : "unchecked-elsewhere";
    default:
      return chatReadOnlyReason("unknown", view);
  }
}

/** Whether the chat's own host answers it as an agent's chat. */
export function answersAsAgent(answer: ChatPersonWriteAnswer | null): boolean {
  return (
    answer !== null &&
    (answer.chatKind === "agent" ||
      answer.refusal?.code === AGENT_CHAT_READ_ONLY_CODE)
  );
}

/** The refusal codes a chat's host gives a person's write, beside {@link CHAT_NOT_CHECKED_CODE}. */
const AGENT_CHAT_READ_ONLY_CODE = "AGENT_CHAT_READ_ONLY";
const CHAT_BEING_UPDATED_CODE = "CHAT_BEING_UPDATED";
