import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import type { ActionRefusal, Thread } from "../../../client";
import { createRecords } from "../../../live/records";

const NEVER = () => undefined;
const REFUSED: ActionRefusal = {
  clientActionId: "",
  code: null,
  reason: "This is a copy. Nothing can be sent to it.",
};

/** A thread of a saved copy: all of it is here, and nothing can be sent. */
export function copyThread(handle: ChatSessionStoreHandle): Thread {
  const messages = () => handle.store.getState().messages;
  const has = (id: string) =>
    messages().some(({ messageId }) => messageId === id);
  return {
    session: handle,
    records: createRecords(handle, () => false, {
      get: () => null,
      subscribe: () => NEVER,
    }),
    loadThrough: (id) => Promise.resolve(has(id)),
    locate: (target) => {
      if (target.kind === "end")
        return Promise.resolve(messages().at(-1)?.messageId ?? null);
      return Promise.resolve(
        target.kind === "message" && has(target.messageId)
          ? target.messageId
          : null,
      );
    },
    settled: () => Promise.resolve(REFUSED),
    submit: () => null,
    sendContent: () => Promise.resolve(REFUSED),
    send: () => Promise.reject(new Error(REFUSED.reason)),
    refresh: NEVER,
    loadEarlier: NEVER,
    setShown: NEVER,
    close: NEVER,
  };
}
