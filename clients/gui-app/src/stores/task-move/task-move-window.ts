import { getWindowLineageId } from "@/lib/host/window-lineage";
import { scopedPersistKey } from "@/lib/persist/keys";

// A duplicated tab inherits session storage, but starts a new window lineage.
function windowKey() {
  return "task-move-window-" + getWindowLineageId().split(".")[0];
}

export function rememberedStart(viewerId: string, taskId: string) {
  try {
    const marker = window.sessionStorage.getItem(
      scopedPersistKey(windowKey(), viewerId, taskId),
    );
    if (!marker) return null;
    const split = marker.indexOf(":");
    // Older windows stored only the id. Give them a full verification window.
    if (split < 0) return { moveId: marker, pressedAt: Date.now() };
    const pressedAt = Number(marker.slice(0, split));
    return Number.isFinite(pressedAt)
      ? { moveId: marker.slice(split + 1), pressedAt }
      : null;
  } catch {
    return null;
  }
}

export function rememberedMove(viewerId: string, taskId: string) {
  return rememberedStart(viewerId, taskId)?.moveId ?? null;
}

export function rememberMove(
  viewerId: string,
  taskId: string,
  moveId: string | null,
) {
  try {
    const key = scopedPersistKey(windowKey(), viewerId, taskId);
    if (moveId === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, Date.now() + ":" + moveId);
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
