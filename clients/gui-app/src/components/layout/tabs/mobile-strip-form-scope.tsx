import type { ReactNode } from "react";
import { useMobileHeaderActive } from "@/components/layout/header/use-mobile-header-active";
import {
  MobileExpandedStripFitsContext,
  MobileSidebarButtonContext,
  MobileStripFormContext,
} from "@/components/layout/tabs/mobile-strip-form-context";
import {
  selectMobileSecondaryTile,
  selectMobileTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { useMobileLayoutForm } from "@/hooks/ui/use-mobile-layout-form";
import { useStatusColumn } from "@/lib/layout/status-column";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";

/**
 * Answers level 1 for the whole window. It sits above the app shell because the
 * command palette, the Settings modal and the notifications sheet mount outside
 * the shell and read the same answer. It asks with the presented task's tiles,
 * because the open Duo's docked sidebar makes way for a second one.
 */
export function MobileStripFormScope(props: {
  readonly children: ReactNode;
}): ReactNode {
  const mobileHeaderActive = useMobileHeaderActive();
  const statusColumn = useStatusColumn();
  const split = usePresentedSplit();
  const { level1, expandedFits } = useMobileLayoutForm(split ? 2 : 1);
  const form = mobileHeaderActive && level1 !== "drawer" ? level1 : null;
  const opens = split ? "over" : "dock";
  const sidebarButton = form !== null && statusColumn ? opens : null;
  return (
    <MobileStripFormContext.Provider value={form}>
      <MobileSidebarButtonContext value={sidebarButton}>
        <MobileExpandedStripFitsContext.Provider value={expandedFits}>
          {props.children}
        </MobileExpandedStripFitsContext.Provider>
      </MobileSidebarButtonContext>
    </MobileStripFormContext.Provider>
  );
}

/** Whether the task on screen has a second tile open, shown or not. */
function usePresentedSplit(): boolean {
  const tabId = useTabsStore((state) => {
    const focused = selectHostFocusedRef(state);
    return focused?.kind === "epic" ? focused.id : null;
  });
  return useEpicCanvasStore((state) => {
    if (tabId === null) return false;
    const slot = state.mobileSecondaryTileByTabId[tabId];
    const canvas = state.canvasByTabId[tabId];
    if (slot === undefined || canvas === undefined) return false;
    return (
      selectMobileSecondaryTile(canvas, slot, selectMobileTile(canvas)) !== null
    );
  });
}
