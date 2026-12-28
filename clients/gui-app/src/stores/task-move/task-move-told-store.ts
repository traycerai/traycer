import { readCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  createKeyedSeenStore,
  keyedSeen,
} from "@/lib/persist/keyed-seen-store";

const TASK_MOVES_TOLD_CAP = 500;
const TASK_MOVES_TOLD_LOCK = "traycer:task-moves-told";

const storageKey = persistKey(STORE_KEYS.taskMovesTold);
export const useTaskMovesToldStore = createKeyedSeenStore(
  storageKey,
  TASK_MOVES_TOLD_CAP,
);

/** Only the desktop window whose mark was applied announces the move.
 * Local storage still relies on the browser lock around the synchronous write. */
export function tellMoveOnce(
  viewerId: string,
  taskId: string,
  moveId: string,
  tell: () => void,
): void {
  const run = (): void => {
    const store = useTaskMovesToldStore;
    const subject = `${taskId}\n${moveId}`;
    void store.persist.rehydrate();
    const state = store.getState();
    if (keyedSeen(state.seen, viewerId, subject)) return;
    if (preferenceStorage.servesFromLocalStorage(storageKey)) {
      state.markSeen(viewerId, subject);
      tell();
      return;
    }
    if (readCloudChatViewerId() !== viewerId) return;
    state.markSeenWithOutcome(viewerId, subject, ({ outcome }) => {
      if (outcome === "applied" && readCloudChatViewerId() === viewerId) tell();
    });
  };
  const browser: { readonly locks?: LockManager } = navigator;
  if (browser.locks === undefined) run();
  else
    void browser.locks
      .request(TASK_MOVES_TOLD_LOCK, run)
      .catch(() => undefined);
}
