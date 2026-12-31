import {
  selectMobileSecondaryTile,
  selectMobileTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import type { MobileTileSlot } from "@/lib/canvas/tile-open/intent";
import { makeSelectActiveTileRef } from "@/stores/epics/canvas/canvas-selectors";
import type { EpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

export type PanelTileSource = "panes" | MobileTileSlot;

/** A drawer belongs to its own slot, even if the other tile has focus. */
export function makeSelectPanelFrontTile(
  tabId: string | null,
  source: PanelTileSource,
): (state: EpicCanvasStore) => EpicCanvasTileRef | null {
  if (tabId === null || source === "panes")
    return makeSelectActiveTileRef(tabId ?? undefined);
  return (state) => {
    const canvas = state.canvasByTabId[tabId];
    if (!canvas) return null;
    const primary = selectMobileTile(canvas);
    if (source === "primary") return primary?.ref ?? null;
    return (
      selectMobileSecondaryTile(
        canvas,
        state.mobileSecondaryTileByTabId[tabId],
        primary,
      )?.ref ?? null
    );
  };
}
