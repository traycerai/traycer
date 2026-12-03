import { windowLineageIdSchema } from "@traycer/protocol/host-transport/mux";
import { v4 as uuidv4 } from "uuid";
import { persistKey } from "@/lib/persist/keys";

const STORAGE_KEY = persistKey("window-lineage");
const WINDOW_NAME_PREFIX = "_traycer_window_lineage:";

let pageLineageId: string | undefined;
let poolConnectionLineageId: string | undefined;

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

/** The page's own lineage, the same for as long as the page lives. */
export function getWindowLineageId(): string {
  pageLineageId ??= nextWindowLineage(false);
  return pageLineageId;
}

/**
 * The lineage for one session OPEN to the server pool: the page's own number
 * for the page's first, a higher one for each later OPEN, whether or not that
 * OPEN is answered. Once the newer connection holds an editable copy of a
 * document, the server refuses a save from a lower number, so an edit that was
 * stalled on the older connection cannot land beside the same edit sent again.
 * The first takes no new number because a number above 1 costs the server a
 * write per document.
 */
export function nextPoolConnectionLineageId(): string {
  if (poolConnectionLineageId === undefined) {
    poolConnectionLineageId = getWindowLineageId();
    return poolConnectionLineageId;
  }
  const separator = poolConnectionLineageId.indexOf(".");
  const id = poolConnectionLineageId.slice(0, separator);
  const generation = Number(poolConnectionLineageId.slice(separator + 1));
  poolConnectionLineageId = `${id}.${generation + 1}`;
  storeLineage(poolConnectionLineageId);
  return poolConnectionLineageId;
}

/**
 * A reload continues from the stored number, so a number that cannot be stored
 * takes the stored one with it: the reload then starts a lineage of its own
 * instead of reusing a number this page already sent.
 */
function storeLineage(value: string): void {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, value);
  } catch {
    try {
      window.sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // The stored number stays behind; a reload that can read it counts on from there.
    }
  }
}
