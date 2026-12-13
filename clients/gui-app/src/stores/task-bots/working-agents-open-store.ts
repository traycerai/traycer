import { create } from "zustand";

/**
 * Which of a bot or thread chat's two worker lists above its message box is
 * open: the workers working or waiting, or the workers that failed.
 */
export type WorkerList = "working" | "failed";

/**
 * A chat's open list, and whether it has had something to list since it was
 * opened. The panel opens a bot's chat with its working list asked for
 * before the workers have arrived, which is not yet shown; a list that has
 * shown workers and has none left is closed, wherever and whenever that is
 * seen, so it never opens again by itself with the next worker.
 */
export interface WorkerListEntry {
  readonly list: WorkerList;
  readonly shown: boolean;
}

interface WorkingAgentsOpenState {
  readonly openLists: Readonly<Record<string, WorkerListEntry>>;
}

const useWorkingAgentsOpenStore = create<WorkingAgentsOpenState>()(() => ({
  openLists: {},
}));

function entryIn(
  state: WorkingAgentsOpenState,
  chatId: string,
): WorkerListEntry | null {
  return Object.hasOwn(state.openLists, chatId)
    ? state.openLists[chatId]
    : null;
}

function writeEntry(chatId: string, entry: WorkerListEntry | null): void {
  useWorkingAgentsOpenStore.setState((state) => {
    const current = entryIn(state, chatId);
    if (
      current === entry ||
      (current !== null &&
        entry !== null &&
        current.list === entry.list &&
        current.shown === entry.shown)
    ) {
      return state;
    }
    if (entry !== null) {
      return { openLists: { ...state.openLists, [chatId]: entry } };
    }
    const next = { ...state.openLists };
    delete next[chatId];
    return { openLists: next };
  });
}

/** The chat's open worker list, or `null`. */
export function useWorkerListOpen(chatId: string): WorkerList | null {
  return useWorkingAgentsOpenStore(
    (state) => entryIn(state, chatId)?.list ?? null,
  );
}

/** The chat's open list and whether it has shown workers, or `null`. */
export function useWorkerListEntry(chatId: string): WorkerListEntry | null {
  return useWorkingAgentsOpenStore((state) => entryIn(state, chatId));
}

/**
 * Opens `list` in the chat from its chip, closing the other; `null` closes
 * both. A chip stands only while its list has workers, so the list opens
 * shown.
 */
export function setWorkerListOpen(
  chatId: string,
  list: WorkerList | null,
): void {
  writeEntry(chatId, list === null ? null : { list, shown: true });
}

/** Records that the chat's open list now has workers to show. */
export function markWorkerListShown(chatId: string): void {
  const entry = entryIn(useWorkingAgentsOpenStore.getState(), chatId);
  if (entry === null || entry.shown) return;
  writeEntry(chatId, { list: entry.list, shown: true });
}

/** Whether the chat's working list is the one open. */
export function useWorkingAgentsOpen(chatId: string): boolean {
  return useWorkerListOpen(chatId) === "working";
}

/**
 * Asks for the chat's working list before its chat is drawn, as the panel
 * does, or closes it; closing leaves an open failed list as it is.
 */
export function setWorkingAgentsOpen(chatId: string, open: boolean): void {
  if (open) {
    writeEntry(chatId, { list: "working", shown: false });
    return;
  }
  const entry = entryIn(useWorkingAgentsOpenStore.getState(), chatId);
  if (entry?.list === "working") writeEntry(chatId, null);
}
