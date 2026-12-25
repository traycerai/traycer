import type { ReactNode } from "react";

/** Rows are moved with their own buttons here, not by dragging the page. */
export function RoutingSortable({
  children,
}: {
  readonly ids: readonly string[];
  readonly onMove: (from: number, to: number) => void;
  readonly children: ReactNode;
}) {
  return children;
}

export const REORDER_HINT = "";
const still = {
  setNodeRef: () => {},
  transform: undefined,
  isDragging: false,
  drag: {},
};
export const useRoutingSortRow = () => still;
export const reorderOnKey = (): void => {};
