import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { displayTitle } from "@/lib/display-title";

/** What stands in for a title nothing has named. */
export const UNNAMED_AGENT_LABEL = "Agent";

/**
 * The label an agent chip draws for a known agent: its title, or its kind's
 * untitled name ("New bot", "New thread", "Untitled worker").
 */
export function titleOrUntitled(
  title: string | null,
  kind: ChatTitleKind,
): string {
  return title === null || title.trim().length === 0
    ? displayTitle("", kind)
    : title;
}
