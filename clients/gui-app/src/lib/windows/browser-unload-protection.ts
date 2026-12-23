import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";

interface UnloadGuard {
  approvedReload: symbol | null;
}

let activeGuard: UnloadGuard | null = null;

/** Used after the app has already confirmed a reload or destructive reset. */
export function reloadRendererWindow(): void {
  const guard = activeGuard;
  // Older browsers do not expose a reload result. Keep their native
  // confirmation rather than let a canceled reload authorize a later exit.
  const browserWindow: { readonly navigation?: Navigation } = window;
  const { navigation } = browserWindow;
  if (guard === null || navigation === undefined) {
    window.location.reload();
    return;
  }

  const approval = Symbol();
  guard.approvedReload = approval;
  const clear = () => {
    if (guard.approvedReload === approval) guard.approvedReload = null;
  };
  try {
    const { committed, finished } = navigation.reload();
    if (committed === undefined) clear();
    else void committed.then(clear, clear);
    void finished?.catch(() => undefined);
  } catch (error) {
    clear();
    throw error;
  }
}

export function protectUnsyncedBrowserUnload(): () => void {
  const registry = getOpenEpicRegistry();
  const guard: UnloadGuard = { approvedReload: null };
  let listening = false;
  const onBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (guard.approvedReload !== null) {
      guard.approvedReload = null;
      return;
    }
    if (registry.getUnsyncedEdits().length === 0) return;
    event.preventDefault();
  };
  const stopListening = () => {
    window.removeEventListener("beforeunload", onBeforeUnload);
    guard.approvedReload = null;
    if (activeGuard === guard) activeGuard = null;
  };
  const syncListener = () => {
    const dirty = registry.getUnsyncedEdits().length > 0;
    if (dirty === listening) return;
    listening = dirty;
    if (dirty) {
      activeGuard = guard;
      window.addEventListener("beforeunload", onBeforeUnload);
    } else {
      stopListening();
    }
  };
  const unsubscribe = registry.subscribe(syncListener);
  syncListener();
  return () => {
    unsubscribe();
    if (listening) stopListening();
  };
}
