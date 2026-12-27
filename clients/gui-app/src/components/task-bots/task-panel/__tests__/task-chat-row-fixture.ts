import type { TaskChatRow } from "../task-bots-model";

export function chat(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  return {
    id,
    title: id,
    parentId: null,
    parentKind: "none",
    threadOf: null,
    chatKind: null,
    appearance: undefined,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ownedByViewer: true,
    hostId: "host-a",
    userId: "user-1",
    starterUserId: null,
    pendingMove: false,
    ...overrides,
  };
}

export function bot(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  return chat(id, { chatKind: "bot", ...overrides });
}

export function thread(
  id: string,
  botId: string,
  overrides: Partial<TaskChatRow>,
): TaskChatRow {
  return chat(id, { chatKind: "thread", threadOf: botId, ...overrides });
}

export function worker(
  id: string,
  parentId: string,
  overrides: Partial<TaskChatRow>,
): TaskChatRow {
  return chat(id, { chatKind: "agent", parentId, ...overrides });
}
