import { ArrowDown, ArrowUp } from "lucide-react";
import type { MouseEvent } from "react";

import { cn } from "@/lib/utils";

/** Where the New line stands from the view: off it above, off it below. */
export type UnreadLineSide = "above" | "below";

interface UnreadLineChipProps {
  /** How many bubbles are new, of those that are loaded. */
  readonly count: number | null;
  /** Rows not loaded may hold more: the count is shown as a floor. */
  readonly more: boolean;
  readonly side: UnreadLineSide;
  readonly onClick: () => void;
}

/**
 * Says how many replies are new while the New line is off screen, and takes
 * the reader to it. Drawn only while there is somewhere to go. It stands at
 * the top either way, its arrow saying which way the line is: the foot of the
 * transcript is the jump to the latest message's.
 */
export function UnreadLineChip({
  count,
  more,
  side,
  onClick,
}: UnreadLineChipProps) {
  const label =
    count === null ? "New" : `${String(count)}${more ? "+" : ""} new`;
  const Arrow = side === "above" ? ArrowUp : ArrowDown;
  const handleClick = (event: MouseEvent<HTMLButtonElement>): void => {
    event.currentTarget.blur();
    onClick();
  };
  return (
    <button
      type="button"
      data-chat-unread-chip={side}
      aria-label={`${label}, go to the first`}
      onClick={handleClick}
      className={cn(
        "pointer-events-auto absolute top-2 left-1/2 z-10 flex h-8 -translate-x-1/2 select-none items-center gap-1.5 whitespace-nowrap rounded-full bg-popover/95 ps-3 pe-2.5 font-medium text-info-foreground text-ui-sm shadow-md ring-1 ring-info-foreground/45 pointer-coarse:h-11",
        "outline-none transition-[scale,background-color,box-shadow] duration-150 ease-out hover:bg-popover hover:shadow-lg active:scale-96 focus-visible:ring-2 focus-visible:ring-ring/70",
        "motion-reduce:transition-none motion-reduce:active:scale-100",
        "[.traycer-panel-resizing_&]:pointer-events-none [.traycer-panel-resizing_&]:opacity-0",
      )}
    >
      <span>{label}</span>
      <Arrow className="size-4 shrink-0" strokeWidth={2} aria-hidden />
    </button>
  );
}
