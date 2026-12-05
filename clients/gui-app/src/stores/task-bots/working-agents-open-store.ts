import { create } from "zustand";

/**
 * The bot chats whose "Working with N agents" list is open, by chat id, so
 * the panel can open a bot's chat with that list already showing.
 */
interface WorkingAgentsOpenState {
  readonly openChatIds: Readonly<Record<string, true>>;
}

const useWorkingAgentsOpenStore = create<WorkingAgentsOpenState>()(() => ({
  openChatIds: {},
}));

export function useWorkingAgentsOpen(chatId: string): boolean {
  return useWorkingAgentsOpenStore((state) =>
    Object.hasOwn(state.openChatIds, chatId),
  );
}

export function setWorkingAgentsOpen(chatId: string, open: boolean): void {
  useWorkingAgentsOpenStore.setState((state) => {
    if (Object.hasOwn(state.openChatIds, chatId) === open) return state;
    if (open) return { openChatIds: { ...state.openChatIds, [chatId]: true } };
    const next = { ...state.openChatIds };
    delete next[chatId];
    return { openChatIds: next };
  });
}
