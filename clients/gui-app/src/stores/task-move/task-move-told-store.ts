import { persistKey, STORE_KEYS } from "@/lib/persist";
import { createToldOnce } from "@/lib/persist/told-once";

const taskMovesTold = createToldOnce(
  persistKey(STORE_KEYS.taskMovesTold),
  "traycer:task-moves-told",
);
export const useTaskMovesToldStore = taskMovesTold.store;

/** Runs `tell` in one window, the first time this person hears of the move. */
export function tellMoveOnce(
  viewerId: string,
  taskId: string,
  moveId: string,
  tell: () => void,
): void {
  taskMovesTold.tellOnce(viewerId, `${taskId}\n${moveId}`, tell);
}
