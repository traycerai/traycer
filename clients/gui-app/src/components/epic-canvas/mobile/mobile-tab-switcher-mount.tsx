import { useEffect } from "react";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { useMobileSwitcherStore } from "@/stores/epics/mobile-switcher-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";

/**
 * Binds the edge swipe to the task's drawer for one epic tab, in every form,
 * and, in the `bar` form, the header's list trigger too; in the `pane` form
 * each tile's own header opens its Switch tab sheet, which the swipe does not.
 *
 * This mounts inside the canvas tree, while the trigger lives in the app
 * header. That is a strictly smaller subtree than the trigger's: the canvas
 * branches that render a skeleton, a snapshot fetch error or a repoint
 * failure never reach here, so the trigger is on screen in states no drawer
 * is listening in. Registering the tab id while mounted is what lets the
 * trigger see that and disable itself, rather than writing an open flag
 * nothing renders.
 */
export function MobileTabSwitcherMount(props: { readonly tabId: string }) {
  const { tabId } = props;
  const paneVisible = usePaneVisible();
  const registerSwipeOpen = useMobileSwitcherStore((s) => s.registerSwipeOpen);
  const registerMount = useMobileSwitcherStore((s) => s.registerMount);
  const unregisterMount = useMobileSwitcherStore((s) => s.unregisterMount);
  useEffect(() => {
    registerMount(tabId);
    return () => unregisterMount(tabId);
  }, [registerMount, tabId, unregisterMount]);
  useEffect(() => {
    if (!paneVisible) return;
    return registerSwipeOpen(tabId, () => {
      useMobileTaskPanelStore.getState().setOpen(tabId, true);
    });
  }, [paneVisible, registerSwipeOpen, tabId]);
  return null;
}
