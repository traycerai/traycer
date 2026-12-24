import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatTitleKindForTask } from "@/lib/bots-in-tasks/chat-title-kind-for-task";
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

interface TitledChat {
  readonly title: string | null;
}

/**
 * The label a chat's chip draws, `null` while no title is known: the chat's
 * in its task where the task is mounted here (`live`), else the one looked up.
 */
export function chatChipLabel(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly live: TitledChat | null;
  readonly lookedUp: TitledChat | null | undefined;
}): string | null {
  const { taskId, chatId, live, lookedUp } = input;
  // Named as the task's panel names it, the task being mounted here.
  if (live !== null)
    return titleOrUntitled(live.title, chatTitleKindForTask(taskId, chatId));
  return lookedUp === null || lookedUp === undefined
    ? null
    : titleOrUntitled(lookedUp.title, "chat");
}
