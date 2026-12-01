/**
 * Mutation keys for the provider-fallback card actions.
 *
 * Keyed per CHAT in its task, unlike most keys in this directory (two tasks
 * can each hold a chat with the same id). These five verbs act on
 * one chat's traversal, and several chats can be holding a grace window at the
 * same moment (that is exactly what the card's "N other chats are also
 * switching" line is telling the user) - so a chat-blind key would let one
 * card's pending state disable the buttons on every other card at once.
 */
export const chatFallbackMutationKeys = {
  cancel: (epicId: string, chatId: string) =>
    ["chat.fallback.cancel", epicId, chatId] as const,
  chooseTarget: (epicId: string, chatId: string) =>
    ["chat.fallback.chooseTarget", epicId, chatId] as const,
  runManualRung: (epicId: string, chatId: string) =>
    ["chat.fallback.runManualRung", epicId, chatId] as const,
  returnToPreferred: (epicId: string, chatId: string) =>
    ["chat.fallback.returnToPreferred", epicId, chatId] as const,
  proceed: (epicId: string, chatId: string) =>
    ["chat.fallback.proceed", epicId, chatId] as const,
};
