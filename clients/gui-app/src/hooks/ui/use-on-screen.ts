import { useSyncExternalStore } from "react";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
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
  const windowVisible = useSyncExternalStore(
    subscribeDocumentVisibility,
    isDocumentVisible,
    isDocumentVisible,
  );
  return usePaneVisible() && windowVisible;
}
