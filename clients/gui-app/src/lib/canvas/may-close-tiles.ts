import {
  confirmCloseWithUnsentWords,
  focusOpenDraft,
  tileWithUnsentWords,
} from "@/stores/comments/anchored-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabCanvases } from "@/stores/epics/canvas/tile-modal";

/**
 * Whether the person goes on with closing these tiles of a task's tab. A
 * comment not sent yet in one of them would go with it, so they are asked.
 */
export function mayCloseTiles(
  tabId: string,
  instanceIds: readonly string[],
): boolean {
  const epicId = useEpicCanvasStore.getState().tabsById[tabId]?.epicId;
  if (epicId === undefined) return true;
  const written = tileWithUnsentWords(epicId);
  if (
    written === null ||
    !instanceIds.includes(written) ||
    confirmCloseWithUnsentWords(epicId)
  )
    return true;
  focusOpenDraft(epicId);
  return false;
}

/** {@link mayCloseTiles} for all that a task's tab shows. */
export function mayCloseTaskTab(tabId: string): boolean {
  const canvases = tabCanvases(useEpicCanvasStore.getState(), tabId);
  return mayCloseTiles(
    tabId,
    canvases.flatMap((canvas) => Object.keys(canvas.tilesByInstanceId)),
  );
}
