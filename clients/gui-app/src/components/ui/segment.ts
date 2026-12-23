import { cn } from "@/lib/utils";

/**
 * The one look of a control that picks one of a few named values: a quiet track
 * with the chosen segment raised on it. The chosen one is lighter than the
 * track in light and in dark, and has an edge of its own, because a preset
 * theme can draw both fills alike.
 *
 * Classes rather than a component: the controls differ in what they are, a
 * group of toggle buttons in one place and a radio group in another.
 */
export const SEGMENT_TRACK_CLASS =
  "items-center gap-0.5 rounded-md border border-border bg-foreground/5 p-0.5 dark:bg-background";

export function segmentClass(active: boolean): string {
  return cn(
    "inline-flex h-6 items-center justify-center gap-1.5 rounded-sm border px-2.5 text-ui-xs whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50",
    active
      ? // `segment-picked` restates the pick for a forced palette (`index.css`).
        "segment-picked border-control-border bg-background text-foreground dark:bg-foreground/15"
      : "border-transparent text-muted-foreground enabled:hover:bg-foreground/5",
  );
}
