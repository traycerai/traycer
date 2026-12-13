import { createContext, use } from "react";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

/**
 * Whether a bubble's actions are the touch line rather than the strip beside
 * the bubble: on a phone, and wherever a finger drives the window, where
 * there is no hover to show them.
 */
export function useCourierTouchLine(): boolean {
  const phone = useIsMobileViewport();
  const coarse = useCoarsePointer();
  return phone || coarse;
}

/**
 * A bubble action's button size, as its line places it: `icon-sm` in the
 * strip beside the bubble, `icon-2xs` in the float on the bubble's bottom
 * edge, `icon` on the touch line.
 */
export type CourierActionSize = "icon-sm" | "icon-2xs" | "icon";

/** What the line a bubble's actions are drawn in tells each of them. */
export interface CourierActionLine {
  readonly size: CourierActionSize;
  /** The pane a label must stay inside, or `null` for the window. */
  readonly tooltipBoundary: Element | null;
}

export const CourierActionLineContext = createContext<CourierActionLine>({
  size: "icon-sm",
  tooltipBoundary: null,
});

export function useCourierActionLine(): CourierActionLine {
  return use(CourierActionLineContext);
}
