import { windowLineageIdSchema } from "@traycer/protocol/host-transport/mux";
import { v4 as uuidv4 } from "uuid";
import { persistKey } from "@/lib/persist/keys";

const STORAGE_KEY = persistKey("window-lineage");
const WINDOW_NAME_PREFIX = "_traycer_window_lineage:";

let pageLineageId: string | undefined;

function newWindowId(): string {
  return uuidv4({ random: crypto.getRandomValues(new Uint8Array(16)) });
}

function isSameBrowserReload(id: string): boolean {
  // Duplicate Tab copies session storage. Reloading the duplicate before
  // its first load commits can also report "reload", but its name is new.
  if (window.name !== WINDOW_NAME_PREFIX + id) return false;
  const navigation = window.performance.getEntriesByType("navigation").at(0);
  return (
    navigation !== undefined &&
    "type" in navigation &&
    navigation.type === "reload"
  );
}

function nextWindowLineage(nativeWindow: boolean): string {
  try {
    const storage = window.sessionStorage;
    const stored = windowLineageIdSchema.safeParse(
      storage.getItem(STORAGE_KEY),
    );
    if (stored.success) {
      const separator = stored.data.indexOf(".");
      const id = stored.data.slice(0, separator);
      const generation = Number(stored.data.slice(separator + 1));
      if (
        (nativeWindow || isSameBrowserReload(id)) &&
        generation < Number.MAX_SAFE_INTEGER
      ) {
        const value = `${id}.${generation + 1}`;
        storage.setItem(STORAGE_KEY, value);
        return value;
      }
    }

    const id = newWindowId();
    const value = `${id}.1`;
    storage.setItem(STORAGE_KEY, value);
    if (!nativeWindow) window.name = WINDOW_NAME_PREFIX + id;
    return value;
  } catch {
    // Storage denial must not strand a writable window or reuse a generation
    // that was never saved. This page can edit under its own fresh lineage.
    return `${newWindowId()}.1`;
  }
}

/** Called synchronously at startup, before the first remote transport. */
export function initializeWindowLineage(nativeWindow: boolean): void {
  pageLineageId ??= nextWindowLineage(nativeWindow);
}

export function getWindowLineageId(): string {
  pageLineageId ??= nextWindowLineage(false);
  return pageLineageId;
}
