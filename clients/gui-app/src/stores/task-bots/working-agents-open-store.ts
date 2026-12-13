import {
  selectWorkerListEntry,
  useChatDockOpenStore,
  type WorkerList,
  type WorkerListEntry,
} from "@/stores/chats/chat-dock-open-store";

export type {
  WorkerList,
  WorkerListEntry,
} from "@/stores/chats/chat-dock-open-store";

/** The chat's open worker list, or `null` (task-scoped). */
export function useScopedWorkerListOpen(
  epicId: string,
  chatId: string,
): WorkerList | null {
  return useChatDockOpenStore(
    (state) =>
      selectWorkerListEntry(state.openByChat, chatId, epicId)?.list ?? null,
  );
}

/** The chat's open list and whether it has shown workers, or `null` (task-scoped). */
export function useScopedWorkerListEntry(
  epicId: string,
  chatId: string,
): WorkerListEntry | null {
  return useChatDockOpenStore((state) =>
    selectWorkerListEntry(state.openByChat, chatId, epicId),
  );
}

/**
 * Opens `list` in the chat from its chip, closing whichever dock section or
 * worker list was open; `null` closes an open worker list without disturbing
 * a dock section. Task-scoped to `chatDockKey(epicId, chatId)`.
 */
export function setScopedWorkerListOpen(
  epicId: string,
  chatId: string,
  list: WorkerList | null,
): void {
  useChatDockOpenStore
    .getState()
    .setWorkerList(
      chatId,
      list === null ? null : { list, shown: true },
      epicId,
    );
}

/** Records that the chat's open list now has workers to show (task-scoped). */
export function markScopedWorkerListShown(
  epicId: string,
  chatId: string,
): void {
  const state = useChatDockOpenStore.getState();
  const entry = selectWorkerListEntry(state.openByChat, chatId, epicId);
  if (entry === null || entry.shown) return;
  state.setWorkerList(chatId, { list: entry.list, shown: true }, epicId);
}

/** The chat's open worker list, or `null`. */
export function useWorkerListOpen(chatId: string): WorkerList | null {
  return useChatDockOpenStore(
    (state) =>
      selectWorkerListEntry(state.openByChat, chatId, null)?.list ?? null,
  );
}

/** The chat's open list and whether it has shown workers, or `null`. */
export function useWorkerListEntry(chatId: string): WorkerListEntry | null {
  return useChatDockOpenStore((state) =>
    selectWorkerListEntry(state.openByChat, chatId, null),
  );
}

/**
 * Opens `list` in the chat from its chip, closing whichever dock section or
 * worker list was open; `null` closes an open worker list without disturbing
 * a dock section. A chip stands only while its list has workers, so the list
 * opens shown.
 */
export function setWorkerListOpen(
  chatId: string,
  list: WorkerList | null,
): void {
  useChatDockOpenStore
    .getState()
    .setWorkerList(chatId, list === null ? null : { list, shown: true }, null);
}

/** Records that the chat's open list now has workers to show. */
export function markWorkerListShown(chatId: string): void {
  const state = useChatDockOpenStore.getState();
  const entry = selectWorkerListEntry(state.openByChat, chatId, null);
  if (entry === null || entry.shown) return;
  state.setWorkerList(chatId, { list: entry.list, shown: true }, null);
}

/** Whether the chat's working list is the one open. */
export function useWorkingAgentsOpen(chatId: string): boolean {
  return useWorkerListOpen(chatId) === "working";
}

/**
 * Asks for the chat's working list before its chat is drawn, as the panel
 * does, or closes it; closing leaves an open failed list (or dock section) as
 * it is.
 */
export function setWorkingAgentsOpen(chatId: string, open: boolean): void {
  const state = useChatDockOpenStore.getState();
  if (open) {
    state.setWorkerList(chatId, { list: "working", shown: false }, null);
    return;
  }
  const entry = selectWorkerListEntry(state.openByChat, chatId, null);
  if (entry?.list === "working") {
    state.setWorkerList(chatId, null, null);
  }
}
