import {
  createContext,
  use,
  useLayoutEffect,
  useState,
  type RefObject,
} from "react";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import { watchOverlayGeometry } from "@/lib/dom/watch-overlay-geometry";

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

/** Choose the panel edge and its offset together, including after a divider
 * moves. A vertical fallback leaves Radix to shift within the viewport. */
export function useColumnOverlayGeometry({
  trigger,
  content,
  preferred,
  open,
  minimumWidthRem,
}: {
  readonly trigger: RefObject<HTMLElement | null>;
  readonly content: RefObject<HTMLElement | null>;
  readonly preferred: EdgeSide | undefined;
  readonly open: boolean;
  readonly minimumWidthRem: number;
}): { readonly side: EdgeSide | "bottom"; readonly offset: number } {
  const [geometry, setGeometry] = useState<{
    side: EdgeSide | "bottom";
    offset: number;
  }>({ side: "bottom", offset: 4 });
  useLayoutEffect(() => {
    if (!open || preferred === undefined) return;
    const measure = (): void => {
      const node = trigger.current;
      const column =
        node?.closest<HTMLElement>("[data-epic-sidebar-panel]") ?? null;
      if (node === null || column === null) {
        setGeometry((old) =>
          old.side === "bottom" && old.offset === 4
            ? old
            : { side: "bottom", offset: 4 },
        );
        return;
      }
      const button = node.getBoundingClientRect();
      const panel = column.getBoundingClientRect();
      const rem =
        Number.parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        ) || 16;
      const width = Math.min(
        window.innerWidth * 0.9,
        Math.max(minimumWidthRem * rem, content.current?.scrollWidth ?? 0),
      );
      const room = {
        left: panel.left - 12,
        right: window.innerWidth - panel.right - 12,
      };
      const opposite = preferred === "left" ? "right" : "left";
      let side: EdgeSide | "bottom" = "bottom";
      if (room[preferred] >= width) side = preferred;
      else if (room[opposite] >= width) side = opposite;
      let distance = 0;
      if (side === "left") distance = button.left - panel.left;
      else if (side === "right") distance = panel.right - button.right;
      const offset = side === "bottom" ? 4 : Math.max(4, distance + 4);
      setGeometry((old) =>
        old.side === side && old.offset === offset ? old : { side, offset },
      );
    };
    measure();
    return watchOverlayGeometry(
      trigger,
      content,
      "[data-epic-sidebar-panel]",
      measure,
    );
  }, [trigger, content, preferred, open, minimumWidthRem]);
  return open && preferred !== undefined
    ? geometry
    : { side: preferred ?? "bottom", offset: 4 };
}
