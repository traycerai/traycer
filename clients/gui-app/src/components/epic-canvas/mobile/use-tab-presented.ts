import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";

/**
 * Whether this task's view tab is the surface on screen in this window. A task
 * behind another stays mounted, so what it draws outside its own box (a
 * portal) reads this before drawing.
 */
export function useTabPresented(tabId: string): boolean {
  return useTabsStore((state) => {
    const focused = selectHostFocusedRef(state);
    return focused !== null && focused.kind === "epic" && focused.id === tabId;
  });
}
