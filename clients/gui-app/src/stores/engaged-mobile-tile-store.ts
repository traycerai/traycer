import { create } from "zustand";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/**
 * The tile the person is using in each task tab the phone shows, by tab id:
 * the one tile on screen, or of two side by side the one last touched. Only
 * the tile view knows which (`MobileEpicTileView`); the visible-screen report
 * names it (`VisibleScreenPublisher`). A tab the phone does not show has no
 * entry.
 */
interface EngagedMobileTileState {
  readonly byTabId: ReadonlyMap<string, EpicCanvasTileRef>;
}

export const useEngagedMobileTileStore = create<EngagedMobileTileState>(() => ({
  byTabId: new Map(),
}));
