import {
  hasUnsentComposer,
  subscribeUnsentComposers,
} from "@/lib/composer/unsent-composers";
import { isWebApp } from "@/lib/mobile-app";
import {
  readWindowUnsyncedEdits,
  subscribeToWindowUnsyncedEdits,
} from "@/lib/windows/window-unsynced-edits";

interface UnloadGuard {
  approvedLeave: symbol | null;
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
  guard.approvedLeave = approval;
  const clear = () => {
    if (guard.approvedLeave === approval) guard.approvedLeave = null;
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

/**
 * Goes to another address because the app wants to, such as the sign-in page,
 * so the browser does not ask "leave this page?".
 */
export function leavePageOnPurpose(address: string): void {
  const guard = activeGuard;
  if (guard !== null) guard.approvedLeave = Symbol();
  try {
    window.location.replace(address);
  } catch (error) {
    if (guard !== null) guard.approvedLeave = null;
    throw error;
  }
}

/**
 * In a browser tab Ctrl+W deletes a word in a shell and closes the whole app,
 * and a page cannot stop it. A terminal without focus is no reason to ask: its
 * program keeps running on the computer.
 */
function terminalHasFocus(): boolean {
  const focused = document.activeElement;
  return focused !== null && focused.closest("[data-terminal-host]") !== null;
}

/**
 * Asks before the page goes away while something would be lost. The listener is
 * there only while it is needed, because a page that always has one is not
 * brought back quickly by the browser's Back button.
 */
export function protectUnsyncedBrowserUnload(): () => void {
  const web = isWebApp();
  const guard: UnloadGuard = { approvedLeave: null };
  let listening = false;
  const shouldAsk = (): boolean =>
    readWindowUnsyncedEdits().length > 0 ||
    (web && (terminalHasFocus() || hasUnsentComposer()));
  const onBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (guard.approvedLeave !== null) {
      guard.approvedLeave = null;
      return;
    }
    if (!shouldAsk()) return;
    event.preventDefault();
  };
  const stopListening = () => {
    window.removeEventListener("beforeunload", onBeforeUnload);
    guard.approvedLeave = null;
    if (activeGuard === guard) activeGuard = null;
  };
  const syncListener = () => {
    const ask = shouldAsk();
    if (ask === listening) return;
    listening = ask;
    if (ask) {
      activeGuard = guard;
      window.addEventListener("beforeunload", onBeforeUnload);
    } else {
      stopListening();
    }
  };
  const unsubscribes = [subscribeToWindowUnsyncedEdits(syncListener)];
  if (web) {
    unsubscribes.push(subscribeUnsentComposers(syncListener));
    document.addEventListener("focusin", syncListener);
    document.addEventListener("focusout", syncListener);
    unsubscribes.push(() => {
      document.removeEventListener("focusin", syncListener);
      document.removeEventListener("focusout", syncListener);
    });
  }
  syncListener();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
    if (listening) stopListening();
  };
}
