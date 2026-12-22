import type {
  KeyboardEvent,
  MouseEvent,
  SyntheticEvent,
  TouchEvent,
} from "react";
import { flushSync } from "react-dom";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

/** Read out with each row that can be moved. */
export const REORDER_HINT = "Alt and the up or down arrow keys move this.";

/**
 * Whether the event began inside the row itself. A picker a row opens is drawn
 * elsewhere in the page and its events still bubble through the row.
 */
function fromRow(event: SyntheticEvent<HTMLElement>): boolean {
  return (
    event.target instanceof Node && event.currentTarget.contains(event.target)
  );
}

export function useRoutingSortRow(index: number, disabled: boolean) {
  const { setNodeRef, listeners, transform, isDragging } = useSortable({
    id: String(index),
    disabled,
  });
  return {
    setNodeRef,
    transform: CSS.Translate.toString(transform),
    isDragging,
    /** Spread on the part of the row that is dragged. */
    drag: {
      onMouseDown: (event: MouseEvent<HTMLElement>): void => {
        if (fromRow(event)) listeners?.onMouseDown(event);
      },
      onTouchStart: (event: TouchEvent<HTMLElement>): void => {
        if (fromRow(event)) listeners?.onTouchStart(event);
      },
    },
  };
}

/**
 * Alt+Up and Alt+Down on a row's control move the row one place, and focus goes
 * with it to the `data-sort-focus` control now at that position.
 */
export function reorderOnKey(
  event: KeyboardEvent<HTMLElement>,
  index: number,
  count: number,
  onMove: (from: number, to: number) => void,
): void {
  if (!event.altKey) return;
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  event.preventDefault();
  const to = index + (event.key === "ArrowUp" ? -1 : 1);
  if (to < 0 || to >= count) return;
  const list = event.currentTarget.closest("[data-sort-list]");
  flushSync(() => onMove(index, to));
  list
    ?.querySelector<HTMLElement>(`[data-sort-focus="${String(to)}"]`)
    ?.focus();
}
