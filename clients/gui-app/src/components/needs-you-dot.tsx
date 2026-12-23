import type { ReactNode } from "react";

/**
 * The one mark for what waits on the person: an amber dot, beside the words
 * "Needs you" wherever there is room for them. Seen only; the element around
 * it says the words where they are not drawn.
 */
export function NeedsYouDot(): ReactNode {
  return (
    <span
      aria-hidden
      data-needs-you-dot=""
      className="size-1.5 shrink-0 rounded-full bg-warning"
    />
  );
}
