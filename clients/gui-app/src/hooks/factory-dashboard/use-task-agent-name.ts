import { useNamedChat } from "@/hooks/chats/use-hold-task-chats";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { displayTitle } from "@/lib/display-title";

/** An agent of the open task by its title there; `null` for one it lacks. */
export function useTaskAgentName(agentId: string | null): string | null {
  const chat = useNamedChat(agentId, false);
  const kind = useMaybeEpicStore(
    (state) => (agentId === null ? "chat" : chatTitleKindIn(state, agentId)),
    "chat",
  );
  return chat === null ? null : displayTitle(chat.title, kind);
}
