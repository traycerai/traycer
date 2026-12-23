import {
  createContext,
  use,
  useLayoutEffect,
  useState,
  type RefObject,
} from "react";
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

/** Keep a side-opening menu outside the panel, even when its trigger is at
 * the far edge. The trigger remains the Radix anchor and focus target. */
export function useColumnOverlayOffset(
  trigger: RefObject<HTMLElement | null>,
  side: EdgeSide | undefined,
  open: boolean,
): number {
  const [offset, setOffset] = useState(4);
  useLayoutEffect(() => {
    const node = trigger.current;
    const column = node?.closest<HTMLElement>("[data-epic-sidebar-panel]");
    if (
      !open ||
      node === null ||
      column === null ||
      column === undefined ||
      side === undefined
    ) {
      return;
    }
    const measure = (): void => {
      const button = node.getBoundingClientRect();
      const panel = column.getBoundingClientRect();
      const distance =
        side === "left" ? button.left - panel.left : panel.right - button.right;
      setOffset(Math.max(4, distance + 4));
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(column);
    observer?.observe(node);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [trigger, side, open]);
  return open && side !== undefined ? offset : 4;
}
