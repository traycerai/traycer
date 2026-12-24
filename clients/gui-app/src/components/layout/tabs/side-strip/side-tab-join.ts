import { use } from "react";
import { useMobileStripForm } from "../mobile-strip-form-context";
import { usePublishSheetJoin } from "../sheet-join-context";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import type { HeaderTab } from "@/stores/tabs/types";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import type { SideRowFrame } from "./side-tab-row";
import { useSurfaceJoinPane } from "../surface-join-pane";
import { useWhollyInTabStrip } from "../use-wholly-in-tab-strip";

/**
 * Which pane of its sheet the tab meets, so the join takes that pane's fill:
 * a task's ground (its panel included), a panel in the sidebar's fill
 * (Settings' rail), a surface's own ground, or the canvas. `surfaceJoinPane`
 * says which.
 */
export type SheetJoinPane = "task" | "panel" | "surface" | "canvas";

export interface SheetJoin {
  readonly edge: EdgeSide;
  readonly pane: SheetJoinPane;
}

/**
 * How an active row, tile or split pair joins its task's sheet, or `null`.
 * `tab` is the tab whose surface borders the strip (a pair's member on the
 * strip's side). CSS anchors follow the row's visual drag displacement.
 * Off while `node` (the row, tile or pair) is not wholly inside the row list:
 * the list clips a row scrolled partly out, and the bridge outside the list
 * cannot be clipped with it, so a half-hidden row is drawn as a plain active
 * row.
 */
export function useSideTabJoin(
  active: boolean,
  node: HTMLElement | null,
  tab: HeaderTab | null,
): SheetJoin | null {
  const edge = use(ColumnEdgeContext);
  // The layout editor's session tab is its own solid amber object, never
  // joined: the join's fill would paint over it, and the top strip
  // leaves it unjoined for the same reason (`TabChromeBackground`).
  // Nor does a row of the open Duo's hidden strip, which slides over the sheet.
  const overSheet = useMobileStripForm() === "hidden";
  const joins =
    edge !== null && !overSheet && active && tab?.kind !== "sample-workspace";
  const inList = useWhollyInTabStrip(node, joins);
  // What the surface paints along the strip's edge. A member that holds no
  // tab (an empty split side) keeps the canvas fill it always had: the slot
  // chooser there paints none of the panes.
  const surfacePane = useSurfaceJoinPane(joins ? tab : null, edge ?? "left");
  const pane = joins && inList ? (surfacePane ?? "canvas") : null;
  // The side strip's colour is its accent bar / ring, never its join outline.
  usePublishSheetJoin(pane, null);
  return edge === null || pane === null ? null : { edge, pane };
}

/** The marker the sheet join in `index.css` keys on. */
export function joinedAttribute(joined: SheetJoin | null): SideRowFrame {
  return joined === null
    ? {}
    : { "data-sheet-joined": joined.edge, "data-join-pane": joined.pane };
}
