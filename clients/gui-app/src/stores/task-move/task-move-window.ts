import { getWindowLineageId } from "@/lib/host/window-lineage";
import { scopedPersistKey } from "@/lib/persist/keys";

// A duplicated tab inherits session storage, but starts a new window lineage.
function windowKey() {
  return "task-move-window-" + getWindowLineageId().split(".")[0];
}

export function rememberedMove(viewerId: string, taskId: string) {
  try {
    return window.sessionStorage.getItem(
      scopedPersistKey(windowKey(), viewerId, taskId),
    );
  } catch {
    return null;
  }
}

export function rememberMove(
  viewerId: string,
  taskId: string,
  moveId: string | null,
) {
  try {
    const key = scopedPersistKey(windowKey(), viewerId, taskId);
    if (moveId === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, moveId);
  } catch {
    // The in-memory attempt still works when storage is denied.
  }
}

export function clearWindowMoves() {
  try {
    const prefix = scopedPersistKey("task-move-window-");
    for (const key of Object.keys(window.sessionStorage)) {
      if (key.startsWith(prefix)) window.sessionStorage.removeItem(key);
    }
  } catch {
    // Storage unavailable.
  }
}
