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

/** The chat's open worker list, or `null`. */
export function useWorkerListOpen(
  epicId: string,
  chatId: string,
): WorkerList | null {
  return useChatDockOpenStore(
    (state) =>
      selectWorkerListEntry(state.openByChat, epicId, chatId)?.list ?? null,
  );
}

/** The chat's open list and whether it has shown workers, or `null`. */
export function useWorkerListEntry(
  epicId: string,
  chatId: string,
): WorkerListEntry | null {
  return useChatDockOpenStore((state) =>
    selectWorkerListEntry(state.openByChat, epicId, chatId),
  );
}

/**
 * Opens `list` in the chat from its chip, closing whichever dock section or
 * worker list was open; `null` closes an open worker list without disturbing
 * a dock section. A chip stands only while its list has workers, so the list
 * opens shown.
 */
export function setWorkerListOpen(
  epicId: string,
  chatId: string,
  list: WorkerList | null,
): void {
  useChatDockOpenStore
    .getState()
    .setWorkerList(
      epicId,
      chatId,
      list === null ? null : { list, shown: true },
    );
}

/** Records that the chat's open list now has workers to show. */
export function markWorkerListShown(epicId: string, chatId: string): void {
  const state = useChatDockOpenStore.getState();
  const entry = selectWorkerListEntry(state.openByChat, epicId, chatId);
  if (entry === null || entry.shown) return;
  state.setWorkerList(epicId, chatId, { list: entry.list, shown: true });
}

/** Whether the chat's working list is the one open. */
export function useWorkingAgentsOpen(epicId: string, chatId: string): boolean {
  return useWorkerListOpen(epicId, chatId) === "working";
}

/**
 * Asks for the chat's working list before its chat is drawn, as the panel
 * does, or closes it; closing leaves an open failed list (or dock section) as
 * it is.
 */
export function setWorkingAgentsOpen(
  epicId: string,
  chatId: string,
  open: boolean,
): void {
  const state = useChatDockOpenStore.getState();
  if (open) {
    state.setWorkerList(epicId, chatId, { list: "working", shown: false });
    return;
  }
  const entry = selectWorkerListEntry(state.openByChat, epicId, chatId);
  if (entry?.list === "working") {
    state.setWorkerList(epicId, chatId, null);
  }
}
