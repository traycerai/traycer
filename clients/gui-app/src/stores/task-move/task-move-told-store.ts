import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  createKeyedSeenStore,
  keyedSeen,
} from "@/lib/persist/keyed-seen-store";

const TASK_MOVES_TOLD_CAP = 500;
const TASK_MOVES_TOLD_LOCK = "traycer:task-moves-told";

export const useTaskMovesToldStore = createKeyedSeenStore(
  persistKey(STORE_KEYS.taskMovesTold),
  TASK_MOVES_TOLD_CAP,
);

/** Written before the notice, so a stop in between skips it, never repeats it. */
function takeMoveNotice(viewerId: string, subject: string): boolean {
  const store = useTaskMovesToldStore;
  void store.persist.rehydrate();
  if (keyedSeen(store.getState().seen, viewerId, subject)) return false;
  store.getState().markSeen(viewerId, subject);
  return true;
}

/**
 * Runs `tell` in the one window of this device that is first to tell this
 * person that this move is done; after a restart it is not told again.
 */
export function tellMoveOnce(
  viewerId: string,
  taskId: string,
  moveId: string,
  tell: () => void,
): void {
  const run = (): void => {
    if (takeMoveNotice(viewerId, `${taskId}\n${moveId}`)) tell();
  };
  const browser: { readonly locks?: LockManager } = navigator;
  if (browser.locks === undefined) run();
  else
    void browser.locks
      .request(TASK_MOVES_TOLD_LOCK, run)
      .catch(() => undefined);
}
