import { createContext, use } from "react";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";

/** The edge of the nearest vertical column; null outside a column. */
export const ColumnEdgeContext = createContext<EdgeSide | null>(null);

/**
 * Whether the column covers the screen, as the phone's drawer does. Nothing
 * fits beside it, so its menus, cards and tooltips open over it, placed as
 * they are outside a column; its edge still decides how its rows join.
 */
export const ColumnCoversScreenContext = createContext(false);

export function useColumnOverlayPlacement(anchor: "top" | "row" | "foot"): {
  readonly side: EdgeSide;
  readonly align: "start" | "end";
} | null {
  const edge = use(ColumnEdgeContext);
  const coversScreen = use(ColumnCoversScreenContext);
  if (edge === null || coversScreen) return null;
  return {
    side: edge === "left" ? "right" : "left",
    align: anchor === "foot" ? "end" : "start",
  };
}

/**
 * Where a panel header's menu opens: beside the column, as
 * `useColumnOverlayPlacement` says, with no collision flip (the column's
 * edge already is the side with room); outside a column - the phone's task
 * drawer, against the screen's right edge - under its button, its end at
 * the button's end, moved as it must to stay on screen.
 */
export function useHeaderMenuPlacement(): {
  readonly side: EdgeSide | "bottom";
  readonly align: "start" | "end";
  readonly avoidCollisions: boolean;
} {
  const placement = useColumnOverlayPlacement("row");
  if (placement === null) {
    return { side: "bottom", align: "end", avoidCollisions: true };
  }
  return { ...placement, avoidCollisions: false };
}
