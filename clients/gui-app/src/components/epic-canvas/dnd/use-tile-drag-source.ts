import { useDraggable, type DraggableSyntheticListeners } from "@dnd-kit/core";
import { useId } from "react";
import type {
  EpicCanvasChatArtifactDragData,
  EpicCanvasDiffTileDragData,
  EpicCanvasWorkspaceFileDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";

/**
 * Drag-source wiring for a control that opens a diff, a file or a document on a
 * click, so a drop opens the same tile where it lands. `null` for a control with nothing
 * to open, which then does not drag.
 *
 * The drag id is per mounted control, not per tile: one file can have a row in
 * several places of a chat at once, and dnd-kit's registry collides on
 * duplicate ids.
 */
export function useTileDragSource(
  dragData:
    | EpicCanvasDiffTileDragData
    | EpicCanvasWorkspaceFileDragData
    | EpicCanvasChatArtifactDragData
    | null,
): {
  readonly isDraggable: boolean;
  readonly setNodeRef: (element: HTMLElement | null) => void;
  readonly listeners: DraggableSyntheticListeners;
  readonly isDragging: boolean;
} {
  const occurrenceId = useId();
  const dragDisabled = useDragSourceDisabled();
  const isDraggable = dragData !== null && !dragDisabled;
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: `tile-source:${occurrenceId}`,
    data: dragData ?? undefined,
    disabled: !isDraggable,
  });
  // Enter and Space open the tile. The root KeyboardSensor's listener would
  // make them start a drag instead.
  const pointerListeners = { ...listeners };
  delete pointerListeners.onKeyDown;
  return { isDraggable, setNodeRef, listeners: pointerListeners, isDragging };
}
