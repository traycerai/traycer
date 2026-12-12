import type { ReactNode } from "react";
import { sideTabStripEdge } from "@/lib/layout/layout-arrangement";
import {
  useArrangementValue,
  useStatusBarVisible,
} from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";

/**
 * `top` stands above the canvas in the task area: the task's status row, which
 * a phone does not draw, and the row that says why some of the task's chats
 * are read-only, on a phone as on a desktop.
 */
export function CanvasColumn(props: {
  readonly top: ReactNode;
  readonly canvas: ReactNode;
}) {
  // The canvas is the only bordered thing on the surface. Where it meets the
  // side strip (the panel on the far side), the surface's seam line is that
  // edge already, so the canvas leaves it off rather than double it. Same
  // reasoning for the bottom edge: the app-wide status bar draws its own
  // `border-t` directly below the surface, so the canvas leaves that edge off
  // too rather than stacking a second line on top of it.
  const stripEdge = sideTabStripEdge(useArrangementValue("tabStripPlacement"));
  const sidebarSide = useArrangementValue("sidebarSide");
  const seam = stripEdge === sidebarSide ? null : stripEdge;
  // The shell's own mount decision, so the frame keeps its bottom border
  // whenever the strip is not actually there to draw one.
  const statusBarShown = useStatusBarVisible();
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      {props.top}
      <div
        data-epic-canvas-frame
        className={cn(
          "min-h-0 flex-1 border border-canvas-border/70 max-md:border-0",
          seam === "left" && "md:border-s-0",
          seam === "right" && "md:border-e-0",
          statusBarShown && "md:border-b-0",
        )}
      >
        {props.canvas}
      </div>
    </div>
  );
}
