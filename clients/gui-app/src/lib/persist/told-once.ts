import { readCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  createKeyedSeenStore,
  keyedSeen,
} from "@/lib/persist/keyed-seen-store";
import { preferenceStorage } from "@/lib/persist/preference-storage";

const TOLD_CAP = 500;

/**
 * News that is told once per person on this device, however many windows hear
 * it at once, and not again after a restart.
 *
 * Only the desktop window whose mark was applied tells it. Local Storage
 * still relies on the browser lock around the synchronous write.
 */
export function createToldOnce(storageKey: string, lock: string) {
  const store = createKeyedSeenStore(storageKey, TOLD_CAP);
  const tellOnce = (
    viewerId: string,
    subject: string,
    tell: () => void,
  ): void => {
    const run = (): void => {
      // The lock can be granted after this window changed accounts.
      if (readCloudChatViewerId() !== viewerId) return;
      void store.persist.rehydrate();
      const state = store.getState();
      if (keyedSeen(state.seen, viewerId, subject)) return;
      if (preferenceStorage.servesFromLocalStorage(storageKey)) {
        state.markSeen(viewerId, subject);
        tell();
        return;
      }
      state.markSeenWithOutcome(viewerId, subject, ({ outcome }) => {
        if (outcome === "applied" && readCloudChatViewerId() === viewerId)
          tell();
      });
    };
    const browser: { readonly locks?: LockManager } = navigator;
    if (browser.locks === undefined) run();
    else void browser.locks.request(lock, run).catch(() => undefined);
  };
  return { store, tellOnce };
}
