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

/**
 * A pin redraws its row in another group, which drops the focus: it goes to the
 * row's new pin button, or to the search field where that one does not show.
 */
function keepFocus(palette: HTMLElement, itemId: string): void {
  requestAnimationFrame(() => {
    const pin = Array.from(
      palette.querySelectorAll<HTMLElement>("[data-pin-of]"),
    ).find((button) => button.dataset.pinOf === itemId);
    pin?.focus();
    if (pin !== undefined && pin.ownerDocument.activeElement === pin) return;
    palette.querySelector<HTMLElement>("[cmdk-input]")?.focus();
  });
}

export function PinToggle(props: PinToggleProps) {
  const { itemId, pinned, onToggle } = props;
  return (
    <button
      type="button"
      aria-pressed={pinned}
      aria-label={pinned ? "Unpin command" : "Pin command"}
      data-testid={`command-palette-pin-${itemId}`}
      data-pin-of={itemId}
      // The search field keeps the focus under a pointer.
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      // cmdk runs the selected row's command on any Enter that reaches it, and
      // the row under this button on any click.
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") event.stopPropagation();
      }}
      onClick={(event) => {
        event.stopPropagation();
        const palette = event.currentTarget.closest<HTMLElement>("[cmdk-root]");
        onToggle();
        if (event.detail === 0 && palette !== null) keepFocus(palette, itemId);
      }}
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-ring",
        pinned
          ? "text-primary"
          : "invisible text-muted-foreground group-hover/command-item:visible group-data-[selected=true]/command-item:visible hover:text-foreground",
      )}
    >
      <Pin className={cn("size-3.5", pinned && "fill-current")} />
    </button>
  );
}
