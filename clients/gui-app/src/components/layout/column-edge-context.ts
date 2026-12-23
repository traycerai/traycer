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
