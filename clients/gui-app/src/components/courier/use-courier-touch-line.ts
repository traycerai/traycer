import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

/**
 * Whether a bubble's actions are the touch line rather than the pill: on a
 * phone, and wherever a finger drives the window, where a finger-sized hit
 * area on a pill over the edge would reach into what follows the bubble.
 */
export function useCourierTouchLine(): boolean {
  const phone = useIsMobileViewport();
  const coarse = useCoarsePointer();
  return phone || coarse;
}

/** A bubble action's button size: a finger's on the touch line, else the pill's. */
export function useCourierActionSize(): "icon" | "icon-2xs" {
  return useCourierTouchLine() ? "icon" : "icon-2xs";
}
