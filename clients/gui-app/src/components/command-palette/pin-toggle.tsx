/**
 * Pin button in its own slot at the end of a palette row, left of the
 * shortcut. The slot always keeps its width, so showing the button moves
 * nothing. A pinned row shows a solid pin at rest; any other row shows an
 * outline, only while it is hovered or cmdk-selected. `invisible`, not
 * `opacity-0`: a tap there must run the row, not pin it.
 *
 * Keyboard users reach pin via cmdk's arrow-key selection, which
 * sets `data-selected` on the row; that's the second reveal
 * trigger below.
 *
 * The host row passes `pinned` + `onToggle`; host reads
 * `command-palette-store` and calls `togglePin`.
 */
import { Pin } from "lucide-react";
import { cn } from "@/lib/utils";

export interface PinToggleProps {
  readonly itemId: string;
  readonly pinned: boolean;
  readonly onToggle: () => void;
}

export function PinToggle(props: PinToggleProps) {
  const { itemId, pinned, onToggle } = props;
  return (
    <button
      type="button"
      aria-pressed={pinned}
      aria-label={pinned ? "Unpin command" : "Pin command"}
      data-testid={`command-palette-pin-${itemId}`}
      onPointerDown={(event) => {
        // cmdk intercepts clicks on rows to fire `onSelect`; run
        // the toggle on pointerdown before that handler + stop
        // propagation so pin actions don't also dispatch the
        // command.
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
      // A refused pin leaves the row in place, so the click that follows the
      // press would still reach it and run the command.
      onClick={(event) => event.stopPropagation()}
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center rounded",
        pinned
          ? "text-primary"
          : "invisible text-muted-foreground group-hover/command-item:visible group-data-[selected=true]/command-item:visible hover:text-foreground",
      )}
    >
      <Pin className={cn("size-3.5", pinned && "fill-current")} />
    </button>
  );
}
