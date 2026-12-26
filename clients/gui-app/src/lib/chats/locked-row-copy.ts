import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";

/**
 * What a teammate's chat says on its row: whose it is, and that it opens
 * read-only. Nothing about their computer: it is never in this account's
 * directory, so whether it runs or can be reached is not known here, and a
 * copy to read is how a teammate's chat always opens.
 */
export function teammateChatLine(
  name: string | null,
  kind: ChatTitleKind,
): string {
  return `${name ?? "Another collaborator"}'s ${chatNoun(kind)} · Read-only`;
}

/** Whose computer a team's chat is on, where a member's name would stand. */
export const TEAM_COMPUTER_LABEL = "Team computer";

/** The same for a chat on a team's computer, which no one member owns. */
export function teamChatLockTooltip(): string {
  return "On the team's computer, not reachable from here. Opens read-only from the last published copy.";
}
