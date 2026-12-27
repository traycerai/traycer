import { useStoreWhen } from "@/hooks/use-store-when";
import { create } from "zustand";

/**
 * The bot chats where this window has shown another person's message, by
 * chat id. A chat stays in it after the list lets those rows go, so scrolling
 * away from them does not take the authors' faces off the bubbles.
 */
interface CourierGroupChatState {
  readonly chatIds: Readonly<Record<string, true>>;
  readonly markGroup: (chatId: string) => void;
}

export const useCourierGroupChatStore = create<CourierGroupChatState>()(
  (set) => ({
    chatIds: {},
    markGroup: (chatId) => {
      set((state) =>
        Object.hasOwn(state.chatIds, chatId)
          ? state
          : { chatIds: { ...state.chatIds, [chatId]: true } },
      );
    },
  }),
);

/** Whether this window has shown another person's message in the chat. */
export function useCourierGroupChat(chatId: string, enabled: boolean): boolean {
  return useStoreWhen(
    enabled,
    {
      subscribe: useCourierGroupChatStore.subscribe,
      getState: useCourierGroupChatStore.getState,
      getInitialState: useCourierGroupChatStore.getInitialState,
    },
    (state) => enabled && Object.hasOwn(state.chatIds, chatId),
  );
}
