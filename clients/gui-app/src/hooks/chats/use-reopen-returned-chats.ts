import { useEffect } from "react";
import type { StoreApi } from "zustand";
import { reopenReturnedChatSessions } from "@/lib/registries/chat-session-registry";
import { chatRetractionReason } from "@/stores/epics/open-epic/chat-retraction";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * Opens a chat's closed sessions again once the task lists it for this person
 * again. The host ends a stream for good when access goes, and a computer's
 * session is kept for a while after its tile is gone, so the tab would
 * otherwise come back to the closed one. The store tells its subscribers
 * before React draws the tab, which then finds the session opening.
 */
export function useReopenReturnedChats(
  epicId: string,
  store: StoreApi<OpenEpicState> | null,
): void {
  useEffect(() => {
    if (store === null) return;
    return store.subscribe((state, previous) => {
      if (state.chatRetractions === previous.chatRetractions) return;
      for (const [chatId, byHost] of Object.entries(previous.chatRetractions)) {
        for (const [hostId, byOwner] of Object.entries(byHost)) {
          const returned = Object.entries(byOwner).some(
            ([ownerUserId, reason]) =>
              reason === "revoked" &&
              chatRetractionReason(state, { chatId, hostId, ownerUserId }) ===
                null,
          );
          if (returned) reopenReturnedChatSessions(epicId, chatId, hostId);
        }
      }
    });
  }, [epicId, store]);
}
