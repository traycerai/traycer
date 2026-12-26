import { use, useSyncExternalStore } from "react";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";

/**
 * Whether the person can see this surface: its pane is the one shown, and so
 * is the window. A surface outside any pane (a modal, the phone's sidebar)
 * answers for the window alone.
 */
export function useOnScreen(): boolean {
  return useOnScreenWhile(true);
}

/**
 * {@link useOnScreen}, asked only while `asked` and `false` otherwise. A
 * component that doesn't ask is not drawn when a task is switched.
 */
export function useOnScreenWhile(asked: boolean): boolean {
  const windowVisible = useSyncExternalStore(
    subscribeDocumentVisibility,
    isDocumentVisible,
    isDocumentVisible,
  );
  if (!asked) return false;
  return use(PaneVisibilityContext) && windowVisible;
}
