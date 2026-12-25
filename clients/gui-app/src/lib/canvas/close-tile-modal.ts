import { mayCloseTiles } from "@/lib/canvas/may-close-tiles";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tileModalView } from "@/stores/epics/canvas/tile-modal";

/**
 * Closes the modal of a task's tab, and says whether it is closed: the person
 * can keep it for a comment not sent yet in any tile they went through.
 */
export function closeTileModal(tabId: string): boolean {
  const store = useEpicCanvasStore.getState();
  const canvas = store.modalCanvasByTabId[tabId];
  if (canvas === undefined) return true;
  if (!mayCloseTiles(tabId, Object.keys(canvas.tilesByInstanceId)))
    return false;
  store.closeTileModal(tabId);
  return true;
}

/** Goes back a tile in the modal, which closes the one on show. */
export function backInTileModal(tabId: string): void {
  const store = useEpicCanvasStore.getState();
  const view = tileModalView(store.modalCanvasByTabId[tabId]);
  if (view !== null && mayCloseTiles(tabId, [view.tile.instanceId]))
    store.backInTileModal(tabId);
}
