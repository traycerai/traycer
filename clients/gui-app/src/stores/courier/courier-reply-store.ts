import { create } from "zustand";

/**
 * The message a reply answers, by the id the transcript finds it by: a bot's
 * bubble by its send's block id, a person's message by its message id.
 */
export type CourierQuotedMessage =
  | { readonly kind: "block"; readonly blockId: string }
  | { readonly kind: "message"; readonly messageId: string };

/** The message the person is replying to, shown above the message box. */
export interface CourierReply {
  /** Who sent the message, as the quote bar names them. */
  readonly author: string;
  /** The message's text, which the sent message quotes. */
  readonly text: string;
  readonly quoted: CourierQuotedMessage;
}

/**
 * A chat as one tab holds it. A cross-host clone carries the source's chat id,
 * so the id alone would arm the clone's message box too.
 */
export interface CourierReplyKey {
  readonly hostId: string | null;
  readonly chatId: string;
}

/**
 * The reply each chat's message box is holding. Kept for this window's life
 * only: a reply is part of a message being written.
 */
interface CourierReplyState {
  readonly byKey: Readonly<Record<string, CourierReply>>;
}

const useCourierReplyStore = create<CourierReplyState>()(() => ({
  byKey: {},
}));

function storeKey(key: CourierReplyKey): string {
  return JSON.stringify([key.hostId, key.chatId]);
}

export function useCourierReply(key: CourierReplyKey): CourierReply | null {
  const id = storeKey(key);
  return useCourierReplyStore((state) =>
    Object.hasOwn(state.byKey, id) ? state.byKey[id] : null,
  );
}

export function readCourierReply(key: CourierReplyKey): CourierReply | null {
  const byKey = useCourierReplyStore.getState().byKey;
  const id = storeKey(key);
  return Object.hasOwn(byKey, id) ? byKey[id] : null;
}

export function setCourierReply(
  key: CourierReplyKey,
  reply: CourierReply,
): void {
  useCourierReplyStore.setState((state) => ({
    byKey: { ...state.byKey, [storeKey(key)]: reply },
  }));
}

export function clearCourierReply(key: CourierReplyKey): void {
  const id = storeKey(key);
  useCourierReplyStore.setState((state) => ({
    byKey: Object.fromEntries(
      Object.entries(state.byKey).filter(([entry]) => entry !== id),
    ),
  }));
}
