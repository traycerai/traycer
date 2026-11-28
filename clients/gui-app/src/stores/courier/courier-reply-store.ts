import { create } from "zustand";

/** The bot message the person is replying to, shown above the message box. */
export interface CourierReply {
  /** Who sent the message, as the quote bar names them. */
  readonly author: string;
  /** The message's text, which the sent message quotes. */
  readonly text: string;
}

/**
 * The reply each chat's message box is holding, by chat id. Kept for this
 * window's life only: a reply is part of a message being written.
 */
interface CourierReplyState {
  readonly byChatId: Readonly<Record<string, CourierReply>>;
}

const useCourierReplyStore = create<CourierReplyState>()(() => ({
  byChatId: {},
}));

export function useCourierReply(chatId: string): CourierReply | null {
  return useCourierReplyStore((state) =>
    Object.hasOwn(state.byChatId, chatId) ? state.byChatId[chatId] : null,
  );
}

export function readCourierReply(chatId: string): CourierReply | null {
  const byChatId = useCourierReplyStore.getState().byChatId;
  return Object.hasOwn(byChatId, chatId) ? byChatId[chatId] : null;
}

export function setCourierReply(chatId: string, reply: CourierReply): void {
  useCourierReplyStore.setState((state) => ({
    byChatId: { ...state.byChatId, [chatId]: reply },
  }));
}

export function clearCourierReply(chatId: string): void {
  useCourierReplyStore.setState((state) => ({
    byChatId: Object.fromEntries(
      Object.entries(state.byChatId).filter(([id]) => id !== chatId),
    ),
  }));
}
