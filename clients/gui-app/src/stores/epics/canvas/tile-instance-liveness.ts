import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { isTileInstanceLive } from "@/stores/epics/canvas/canvas-state";

export function isEpicCanvasTileInstanceLive(instanceId: string): boolean {
  const { canvasByTabId, modalCanvasByTabId } = useEpicCanvasStore.getState();
  return (
    isTileInstanceLive(canvasByTabId, instanceId) ||
    isTileInstanceLive(modalCanvasByTabId, instanceId)
  );
}
