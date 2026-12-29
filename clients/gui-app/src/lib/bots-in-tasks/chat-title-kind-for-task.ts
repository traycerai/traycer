import { useMemo, useSyncExternalStore } from "react";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { taskAsDrawn } from "@/stores/epics/open-epic/chats-ahead";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { type ChatTitleKind } from "./chat-title-kind";
import { classifiableChat, settledTaskChatRole } from "./classify-task-chat";
import { chatTitleKindIn, taskChatCensus } from "./task-chat-census";

/**
 * {@link chatTitleKindIn} for a task by id, read from its open session the
 * way the task panel reads it; `chat` when the task is not open here.
 */
export function chatTitleKindForTask(
  taskId: string,
  chatId: string,
): ChatTitleKind {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return "chat";
  return chatTitleKindIn(handle.store.getState(), chatId);
}

/** {@link chatTitleKindForTask}, for what draws the chat in the task's lists. */
export function drawnChatTitleKind(
  taskId: string,
  chatId: string,
): ChatTitleKind {
  const state = drawnTask(taskId);
  return state === null ? "chat" : chatTitleKindIn(state, chatId);
}

/** An open task as its lists draw it, `null` for one that is not open here. */
function drawnTask(taskId: string): OpenEpicState | null {
  const handle = getOpenEpicRegistry().peek(taskId);
  return handle === null ? null : taskAsDrawn(handle.store.getState());
}

/**
 * The chat whose row a task's lists show `chatId` on: the chat itself unless
 * it is a worker, then the nearest chat above it that is not one, its bot or
 * thread. The chat itself when the task is not open here, or while the chats
 * above it have not all arrived or settled.
 */
export function workerOwnerForTask(taskId: string, chatId: string): string {
  const state = drawnTask(taskId);
  if (state === null) return chatId;
  const seen = new Set<string>();
  let id = chatId;
  while (chatTitleKindIn(state, id) === "agent" && !seen.has(id)) {
    seen.add(id);
    const parentId = state.chats.byId[id].parentId;
    if (parentId === null || !Object.hasOwn(state.chats.byId, parentId)) {
      return chatId;
    }
    id = parentId;
  }
  if (seen.has(id)) return chatId;
  // A chat still waiting on its own parent may turn out a worker too: the
  // worker keeps its own row until that settles, so its row never moves.
  const settled =
    id === chatId ||
    settledTaskChatRole(
      classifiableChat(state.chats.byId[id]),
      taskChatCensus(state),
    ) !== null;
  return settled ? id : chatId;
}

/**
 * Whether `chatId` is archived in an open task, or a worker under an archived
 * chat: the task's lists leave an archived bot, thread or worker out with
 * everything under it.
 */
function underArchivedChat(taskId: string, chatId: string): boolean {
  const state = drawnTask(taskId);
  if (state === null) return false;
  const seen = new Set<string>();
  let id: string | null = chatId;
  while (id !== null && Object.hasOwn(state.chats.byId, id) && !seen.has(id)) {
    if (state.chats.byId[id].archivedAt !== null) return true;
    if (chatTitleKindIn(state, id) !== "agent") return false;
    seen.add(id);
    id = state.chats.byId[id].parentId;
  }
  return false;
}

/**
 * The row each of `chatIds` is read into, in order: {@link workerOwnerForTask},
 * or `null` for an archived chat or a worker under one, which no row shows.
 * Read again whenever the task's chats change: a worker's owner moves once the
 * chat above it settles.
 */
export function useWorkerOwnersForTask(
  taskId: string | null,
  chatIds: ReadonlyArray<string>,
): ReadonlyArray<string | null> {
  const registry = getOpenEpicRegistry();
  const encoded = useSyncExternalStore(
    (listener) =>
      subscribeToRegisteredEpics(
        registry,
        taskId === null ? [] : [taskId],
        listener,
      ),
    () =>
      JSON.stringify(
        chatIds.map((chatId) => {
          if (taskId === null) return chatId;
          return underArchivedChat(taskId, chatId)
            ? null
            : workerOwnerForTask(taskId, chatId);
        }),
      ),
    () => JSON.stringify(chatIds),
  );
  return useMemo(() => {
    const decoded: unknown = JSON.parse(encoded);
    return Array.isArray(decoded)
      ? decoded.map((id: unknown) => (typeof id === "string" ? id : null))
      : [];
  }, [encoded]);
}
