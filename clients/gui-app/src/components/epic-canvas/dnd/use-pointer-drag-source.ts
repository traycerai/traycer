import type { DraggableSyntheticListeners } from "@dnd-kit/core";
import type {
  PointerEvent as ReactPointerEvent,
  PointerEventHandler,
} from "react";
import type { EpicCanvasDragSourceData } from "@/components/epic-canvas/dnd/dnd";
import { useTileDragSource } from "@/components/epic-canvas/dnd/use-tile-drag-source";

/** What an element that a click opens puts on itself to drag as well. */
export interface PointerDragSource {
  readonly setNodeRef: (element: HTMLElement | null) => void;
  /** The pointer sensor's press; `undefined` while there is no drag. */
  readonly onPointerDown: PointerEventHandler<HTMLElement> | undefined;
  readonly isDragging: boolean;
  /** The grab cursor, or `null` while there is no drag. */
  readonly cursorClass: string | null;
}

/**
 * A drag that takes the pointer alone: Enter and Space keep opening the
 * element, where the keyboard sensor would start a drag.
 */
export function pointerDragSource(
  listeners: DraggableSyntheticListeners,
  setNodeRef: (element: HTMLElement | null) => void,
  isDragging: boolean,
  disabled: boolean,
): PointerDragSource {
  const pointerDown: unknown = listeners?.onPointerDown;
  const onPointerDown =
    typeof pointerDown === "function"
      ? (event: ReactPointerEvent<HTMLElement>) => {
          Reflect.apply(pointerDown, undefined, [event]);
        }
      : undefined;
  const grabCursor = isDragging ? "cursor-grabbing" : "cursor-grab";
  return {
    setNodeRef,
    onPointerDown,
    isDragging,
    cursorClass: disabled ? null : grabCursor,
  };
}

/** {@link useTileDragSource}, for a control that has press handlers of its own. */
export function usePointerDragSource(
  data: EpicCanvasDragSourceData | null,
): PointerDragSource {
  const { isDraggable, setNodeRef, listeners, isDragging } =
    useTileDragSource(data);
  return pointerDragSource(listeners, setNodeRef, isDragging, !isDraggable);
}
