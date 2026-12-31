import type { StoreApi } from "zustand";
import {
  accessRefusesSend,
  effectiveChatAccessVerdict,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";

/** Said where something waits for the answer. */
export const CHECKING_ACCESS_COPY = "Checking access…";

/** A chat that is on screen while its host asks whether it may be opened. */
export interface ChatAccessWait {
  /** Calls `confirm` as the host says yes, which its first snapshot does. */
  readonly onConfirmation: (confirm: () => void) => () => void;
}

export function chatAccessWait(
  store: Pick<StoreApi<ChatSessionState>, "getState" | "subscribe">,
): ChatAccessWait {
  return {
    onConfirmation: (confirm) => {
      const hear = (state: ChatSessionState): void => {
        if (
          state.snapshotLoaded &&
          !accessRefusesSend(effectiveChatAccessVerdict(state))
        ) {
          confirm();
        }
      };
      hear(store.getState());
      return store.subscribe(hear);
    },
  };
}
