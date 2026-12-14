import { createContext, use } from "react";
import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";

/**
 * Whether a bubble's actions show on a tap rather than on a hover: on a
 * phone, and wherever a finger drives the window, where there is no hover to
 * show them.
 */
export function useCourierTouchLine(): boolean {
  const phone = useIsMobileViewport();
  const coarse = useCoarsePointer();
  return phone || coarse;
}

/**
 * Whether a bot's conversation keeps room beside its bubbles for their
 * actions: off a touch screen, in a conversation whose bubbles draw actions
 * (a bot's chat scope). It holds from the first paint whether a bubble's
 * actions show yet or not, so a bubble keeps its width when they appear.
 */
export function useCourierBesideActions(): boolean {
  const touch = useCourierTouchLine();
  const scope = useCourierChatScope();
  return !touch && scope !== null;
}

/**
 * A bubble action's button size, as its line places it: `icon-sm` in the
 * strip beside the bubble, `icon-2xs` in the float on the bubble's bottom
 * edge, `icon-sm-touch` (a 44px target) on a touch screen.
 */
export type CourierActionSize = "icon-sm" | "icon-2xs" | "icon-sm-touch";

/**
 * A touch screen's 44px target is its own hit area: the touch scopes' slop
 * would only reach into its neighbour's.
 */
export function ownHitArea(size: CourierActionSize): "" | undefined {
  return size === "icon-sm-touch" ? "" : undefined;
}

/**
 * A touch screen's strip is a toolbar: its actions are reached from the
 * bubble and by the arrow keys, never by Tab from elsewhere in the page.
 */
export function actionTabIndex(size: CourierActionSize): -1 | undefined {
  return size === "icon-sm-touch" ? -1 : undefined;
}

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

/**
 * A bubble with actions takes focus from a click or tap. With a mouse a key
 * reaches its actions themselves, so it is no tab stop; on a touch screen its
 * actions are drawn only for the message selected, so the bubble is the tab
 * stop a key or a switch selects it from.
 */
export function courierBubbleTabIndex(touch: boolean): 0 | -1 {
  return touch ? 0 : -1;
}

/**
 * On a touch screen: the selected message's ring, and a focus ring on a
 * bubble a key focused (a touch bubble is marked `data-space-activates`; the
 * person's is focused on its frame, around the bubble). Drawn inside the
 * edge, because a list row paints only inside its own box and a bubble can
 * start at its row's top.
 */
export const COURIER_TAP_RING = cn(
  "group-data-[courier-selected]/courier-bubble:ring-2 group-data-[courier-selected]/courier-bubble:ring-inset group-data-[courier-selected]/courier-bubble:ring-info-foreground/80",
  "data-[space-activates]:focus-visible:ring-2 data-[space-activates]:focus-visible:ring-inset data-[space-activates]:focus-visible:ring-ring",
  "in-[[data-space-activates]:focus-visible]:ring-2 in-[[data-space-activates]:focus-visible]:ring-inset in-[[data-space-activates]:focus-visible]:ring-ring",
);
