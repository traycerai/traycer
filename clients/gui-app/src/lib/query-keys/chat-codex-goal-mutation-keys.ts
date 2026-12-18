/**
 * Mutation key for a person's control over a Codex chat's goal. Keyed per
 * chat in its task: two chats' goals are controlled independently.
 */
export const chatCodexGoalMutationKeys = {
  control: (epicId: string, chatId: string) =>
    ["chat.codexGoal", epicId, chatId] as const,
};
