import { tileChatId } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tileModalView } from "@/stores/epics/canvas/tile-modal";

/**
 * Whether the modal of the tab in use is over chat `chatId`, so shows another
 * tile. It covers the window, the other pane of a split included; a tab not in
 * use keeps its modal undrawn.
 */
export function useChatUnderTileModal(chatId: string | null): boolean {
  return useEpicCanvasStore((state) => {
    if (state.activeTabId === null) return false;
    const view = tileModalView(state.modalCanvasByTabId[state.activeTabId]);
    return view !== null && tileChatId(view.tile) !== chatId;
  });
}
