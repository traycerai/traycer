import { use, useCallback } from "react";
import { PanelSectionFoldedContext } from "@/components/epic-canvas/sidebar/panel-section-folded";
import type { RailPanelId } from "@/lib/left-panel-ids";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";

/**
 * Opens a panel's search from a control in its header. A folded section mounts
 * neither the input nor the row that holds it, so it is unfolded first. The
 * phone's drawer draws its sections unfolded whatever the desktop column has
 * stored, so searching there leaves the stored folds alone.
 */
export function useOpenPanelSearch(
  tabId: string,
  panelId: RailPanelId,
): () => void {
  const folded = use(PanelSectionFoldedContext);
  const openSearch = usePanelHeaderSearchStore((state) => state.openSearch);
  return useCallback(() => {
    if (folded)
      useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, panelId);
    openSearch(tabId, panelId, "");
  }, [folded, openSearch, panelId, tabId]);
}
