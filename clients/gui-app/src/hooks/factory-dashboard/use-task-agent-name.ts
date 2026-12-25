import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { displayTitle } from "@/lib/display-title";

/** An agent of the open task by its title there; `null` for one it lacks. */
export function useTaskAgentName(agentId: string | null): string | null {
  return useMaybeEpicStore((state) => {
    if (agentId === null || !Object.hasOwn(state.chats.byId, agentId))
      return null;
    return displayTitle(
      state.chats.byId[agentId].title,
      chatTitleKindIn(state, agentId),
    );
  }, null);
}
