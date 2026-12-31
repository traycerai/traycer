import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { use, useSyncExternalStore } from "react";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";

/**
 * Whether the person is at this window: it can be seen and has focus. A read
 * that keeps a list current while someone looks at it polls only then, and
 * reads again when they come back. TanStack's own focus manager never fires
 * in the desktop shell, so the window's events are read here.
 */
export function useWindowAttended(): boolean {
  return useSyncExternalStore(
    subscribeAttention,
    isWindowAttended,
    isWindowAttended,
  );
}

const skipAttention = () => () => undefined;
const unattended = () => false;

/** Hidden panes stay mounted. Only the one on screen needs focus events. */
export function useAttendedPaneWhile(asked: boolean): boolean {
  const shown =
    asked && use(PaneVisibilityContext) && use(TabBodySelectedContext);
  const read = shown ? isWindowAttended : unattended;
  return useSyncExternalStore(
    shown ? subscribeAttention : skipAttention,
    read,
    read,
  );
}

/** The same answer read at a moment, for work that starts later than the render that allowed it. */
export function isWindowAttended(): boolean {
  return isDocumentVisible() && document.hasFocus();
}

function subscribeAttention(listener: () => void): () => void {
  const unsubscribe = subscribeDocumentVisibility(listener);
  window.addEventListener("focus", listener);
  window.addEventListener("blur", listener);
  return () => {
    unsubscribe();
    window.removeEventListener("focus", listener);
    window.removeEventListener("blur", listener);
  };
}
