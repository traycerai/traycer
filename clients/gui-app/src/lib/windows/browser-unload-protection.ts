import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";

let bypassNextUnload = false;

/** Used after the app has already confirmed a reload or destructive reset. */
export function reloadRendererWindow(): void {
  bypassNextUnload = true;
  try {
    window.location.reload();
  } catch (error) {
    bypassNextUnload = false;
    throw error;
  }
}

export function protectUnsyncedBrowserUnload(): () => void {
  const registry = getOpenEpicRegistry();
  let listening = false;
  const onBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (bypassNextUnload) {
      bypassNextUnload = false;
      return;
    }
    if (registry.getUnsyncedEdits().length === 0) return;
    event.preventDefault();
  };
  const syncListener = () => {
    const dirty = registry.getUnsyncedEdits().length > 0;
    if (dirty === listening) return;
    listening = dirty;
    if (dirty) window.addEventListener("beforeunload", onBeforeUnload);
    else window.removeEventListener("beforeunload", onBeforeUnload);
  };
  const unsubscribe = registry.subscribe(syncListener);
  syncListener();
  return () => {
    unsubscribe();
    if (listening) window.removeEventListener("beforeunload", onBeforeUnload);
    bypassNextUnload = false;
  };
}
