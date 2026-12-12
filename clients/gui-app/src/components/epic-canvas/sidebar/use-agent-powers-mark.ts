import type { EpicNodeKind } from "@/lib/artifacts/node-display";
import {
  CHAT_POWERS_ROW_LINE,
  type ChatPowers,
} from "@/lib/bots-in-tasks/chat-powers";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";

/** What an Agents-tree row says of its chat while the task's chats are updated. */
export interface AgentPowersMarkState {
  /** Why the chat is read-only or set aside, or `null` for none. */
  readonly powers: Exclude<ChatPowers, "full"> | null;
  /** The Bots tab's own row line for `powers` (`CHAT_POWERS_ROW_LINE`). */
  readonly line: string | null;
}

const NO_MARK: AgentPowersMarkState = { powers: null, line: null };

/**
 * The mark an Agents-tree row carries for its chat, as the Bots tab says it:
 * none for a chat a person may write to, for a row that is not a chat, and
 * for a row whose published-copy lock already says it opens read-only.
 */
export function useAgentPowersMark(
  chatId: string,
  hostId: string | null,
  kind: EpicNodeKind,
  hasCopyLock: boolean,
): AgentPowersMarkState {
  const powers = useChatRowPowers(chatId, hostId);
  if (kind !== "chat" || hasCopyLock || powers === "full") return NO_MARK;
  return { powers, line: CHAT_POWERS_ROW_LINE[powers] };
}
