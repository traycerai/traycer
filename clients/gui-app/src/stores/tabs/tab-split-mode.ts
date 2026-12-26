import {
  isMobileViewport,
  useIsMobileViewport,
} from "@/hooks/ui/use-mobile-viewport";
import {
  isEpicTabInTopLevelSplit,
  selectHostFocusedRef,
} from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";

/**
 * Imperative read of whether `tabId` belongs to a top-level side-by-side
 * split group.
 */
export function readEpicTabInTopLevelSplit(tabId: string): boolean {
  return isEpicTabInTopLevelSplit(useTabsStore.getState().items, tabId);
}

/**
 * Reactive subscription to whether `tabId` belongs to a top-level side-by-side
 * split group. Returns a primitive boolean so consumers only re-render when
 * this tab enters or leaves a split group.
 */
export function useEpicTabInTopLevelSplit(tabId: string): boolean {
  return useTabsStore((state) => isEpicTabInTopLevelSplit(state.items, tabId));
}

/**
 * Whether `tabId` opens its task panel as a modal drawer in front of the task
 * rather than as an inline desktop column: true on mobile viewports and for
 * tasks grouped side-by-side.
 */
export function usesModalTaskPanel(tabId: string): boolean {
  return isMobileViewport() || readEpicTabInTopLevelSplit(tabId);
}

/**
 * Reactive counterpart to {@link usesModalTaskPanel}.
 */
export function useUsesModalTaskPanel(tabId: string): boolean {
  const isMobile = useIsMobileViewport();
  const inSplit = useEpicTabInTopLevelSplit(tabId);
  return isMobile || inSplit;
}

/**
 * Reactive check for callers without a specific tab id (e.g. hover cards) to
 * tell whether the currently focused surface uses the modal task panel.
 */
export function useFocusedTabInTopLevelSplit(): boolean {
  return useTabsStore((state) => {
    const focused = selectHostFocusedRef(state);
    return (
      focused !== null &&
      focused.kind === "epic" &&
      isEpicTabInTopLevelSplit(state.items, focused.id)
    );
  });
}
