import { create } from "zustand";

/**
 * Which of a bot or thread chat's two worker lists above its message box is
 * open: the workers working or waiting, or the workers that failed.
 */
export type WorkerList = "working" | "failed";

/**
 * The open worker list of each chat that has one, by chat id, so the panel
 * can open a bot's chat with its working list already showing. A chat has at
 * most one open.
 */
interface WorkingAgentsOpenState {
  readonly openLists: Readonly<Record<string, WorkerList>>;
}

const useWorkingAgentsOpenStore = create<WorkingAgentsOpenState>()(() => ({
  openLists: {},
}));

/** The chat's open worker list, or `null`. */
export function useWorkerListOpen(chatId: string): WorkerList | null {
  return useWorkingAgentsOpenStore((state) =>
    Object.hasOwn(state.openLists, chatId) ? state.openLists[chatId] : null,
  );
}

export function workerListOpen(chatId: string): WorkerList | null {
  const { openLists } = useWorkingAgentsOpenStore.getState();
  return Object.hasOwn(openLists, chatId) ? openLists[chatId] : null;
}

/** Opens `list` in the chat, closing the other; `null` closes both. */
export function setWorkerListOpen(
  chatId: string,
  list: WorkerList | null,
): void {
  useWorkingAgentsOpenStore.setState((state) => {
    const current = Object.hasOwn(state.openLists, chatId)
      ? state.openLists[chatId]
      : null;
    if (current === list) return state;
    if (list !== null) {
      return { openLists: { ...state.openLists, [chatId]: list } };
    }
    const next = { ...state.openLists };
    delete next[chatId];
    return { openLists: next };
  });
}

/** Whether the chat's working list is the one open. */
export function useWorkingAgentsOpen(chatId: string): boolean {
  return useWorkerListOpen(chatId) === "working";
}

/**
 * Opens the chat's working list, or closes it; closing leaves an open failed
 * list as it is.
 */
export function setWorkingAgentsOpen(chatId: string, open: boolean): void {
  if (open) {
    setWorkerListOpen(chatId, "working");
    return;
  }
  if (workerListOpen(chatId) === "working") setWorkerListOpen(chatId, null);
}
