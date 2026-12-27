/**
 * The copy a task's first tab is seeded with, as the route's landing makes it
 * and as the reader draws it: two harnesses that cannot share a tab.
 */
export const SEEDED_COPY = {
  type: "published-chat",
  taskId: "task-1",
  chatId: "chat-1",
  ownerUserId: "u-1",
  ownerHostId: "host-origin",
} as const;
