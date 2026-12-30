import { create } from "zustand";

interface TaskChatsWindowState {
  readonly tabId: string | null;
}

/**
 * The tab of the task whose "Bots, threads and workers" is open. The menu that
 * opens it goes when the screen turns wide or narrow, and the window stays.
 */
export const useTaskChatsWindowStore = create<TaskChatsWindowState>()(() => ({
  tabId: null,
}));

export function openTaskChatsWindow(tabId: string): void {
  useTaskChatsWindowStore.setState({ tabId });
}

export function closeTaskChatsWindow(): void {
  useTaskChatsWindowStore.setState({ tabId: null });
}
