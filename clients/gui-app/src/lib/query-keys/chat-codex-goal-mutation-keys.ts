import type { MutationScope } from "@tanstack/react-query";

/**
 * Mutation key for a person's control over a Codex chat's goal. Keyed per
 * chat in its task: two chats' goals are controlled independently.
 */
export const chatCodexGoalMutationKeys = {
  control: (epicId: string, chatId: string) =>
    ["chat.codexGoal", epicId, chatId] as const,
};

/**
 * One TanStack mutation queue per chat on its host, so every `chat.codexGoal`
 * write for that chat dispatches in press order even when their `action`
 * payloads differ (for example an objective `set` in one tile followed by
 * `clear` in another). `HostRequestCoordinator`'s `fifo` mode keys queues by
 * the full request params, so it prevents coalescing identical repeats rather
 * than ordering distinct actions.
 */
export function chatCodexGoalWriteScope(
  hostId: string,
  epicId: string,
  chatId: string,
): MutationScope {
  return {
    id: JSON.stringify(["chat.codexGoal", hostId, epicId, chatId]),
  };
}
