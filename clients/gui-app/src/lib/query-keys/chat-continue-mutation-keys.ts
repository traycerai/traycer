/**
 * Mutation key for continuing a removed sandbox's chat on another sandbox.
 * Keyed per chat in its task: two dead tiles of different chats continue
 * independently.
 */
export const chatContinueMutationKeys = {
  continueHere: (epicId: string, chatId: string) =>
    ["chat.continueHere", epicId, chatId] as const,
};
