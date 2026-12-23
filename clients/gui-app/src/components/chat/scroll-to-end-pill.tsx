import { ArrowDown } from "lucide-react";
import { useState, type MouseEvent } from "react";

import {
  TooltipWrapper,
  TooltipsOnVisibleFocusContext,
} from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import type { ScrollToEndPillState } from "@/components/chat/chat-scroll-to-end-pill-state";

/**
 * Whether the arrow carries a dot while a reply arrived below the reader.
 * Turn it off here and the arrow looks the same in every state.
 */
const SHOW_NEW_REPLY_DOT: boolean = true;

/** What the arrow does, said in words: its name and its tooltip. */
function scrollToEndArrowName(state: ScrollToEndPillState): string {
  return state.kind === "new-reply"
    ? "New reply, jump to latest"
    : "Jump to latest";
}

interface ScrollToEndPillProps {
  readonly state: ScrollToEndPillState;
  readonly onClick: () => void;
  /** Pixel offset from the container's bottom edge - keeps the pill clear of
   *  the overlaid composer/queue dock (`endInset + 4`). */
  readonly bottomOffsetPx: number;
}

/**
 * Round "jump to latest" button. Sibling of the scroll container, docked at its
 * bottom right, over the margin and not the text, so its geometry is decoupled
 * from the scroller's content. It fades in/out via opacity + pointer-events so
 * it never traps focus or clicks while hidden.
 */
export function ScrollToEndPill({
  state,
  onClick,
  bottomOffsetPx,
}: ScrollToEndPillProps) {
  const visible = state.kind !== "hidden";
  // Held here so a label open when the arrow hides (the reader reached the
  // end under a resting pointer) closes with it, and stays closed when the
  // arrow comes back until a new hover or a key's focus opens it.
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [prevVisible, setPrevVisible] = useState(visible);
  if (prevVisible !== visible) {
    setPrevVisible(visible);
    if (!visible) setTooltipOpen(false);
  }
  const tooltipShown = visible && tooltipOpen;
  const handleClick = (event: MouseEvent<HTMLButtonElement>): void => {
    event.currentTarget.blur();
    onClick();
  };
  const arrowName = scrollToEndArrowName(state);
  const button = (
    <button
      type="button"
      aria-hidden={visible ? undefined : true}
      data-chat-scroll-pill=""
      data-chat-scroll-pill-state={state.kind}
      aria-label={arrowName}
      onClick={visible ? handleClick : undefined}
      tabIndex={visible ? 0 : -1}
      style={{ bottom: bottomOffsetPx }}
      className={cn(
        "pointer-events-auto absolute end-3 z-10 flex size-7 select-none items-center justify-center rounded-full border border-border bg-popover text-popover-foreground shadow-md",
        // Under a finger a 44 px circle, in pixels, not rems, so it holds at
        // any text size.
        "pointer-coarse:size-[44px]",
        "outline-none transition-[opacity,scale,border-color,box-shadow] duration-150 ease-out hover:border-foreground/20 hover:shadow-lg active:scale-96 focus-visible:ring-2 focus-visible:ring-ring",
        "motion-reduce:transition-none motion-reduce:active:scale-100",
        "[.traycer-panel-resizing_&]:pointer-events-none [.traycer-panel-resizing_&]:opacity-0",
        visible ? "opacity-100" : "pointer-events-none opacity-0",
      )}
    >
      <ArrowDown
        className="size-4 shrink-0 pointer-coarse:size-5"
        aria-hidden
        data-testid="scroll-to-end-pill-arrow"
      />
      {SHOW_NEW_REPLY_DOT && state.kind === "new-reply" ? (
        <span
          aria-hidden
          data-testid="scroll-to-end-pill-new-reply-dot"
          className="absolute end-0 top-0 size-2 rounded-full bg-primary ring-2 ring-popover pointer-coarse:end-0.5 pointer-coarse:top-0.5 pointer-coarse:size-2.5"
        />
      ) : null}
    </button>
  );
  // The label opens for a hovering mouse and for a key's focus, never for the
  // focus a tap leaves behind: under a finger the name is on the button.
  return (
    <TooltipsOnVisibleFocusContext value>
      <TooltipWrapper
        label={arrowName}
        side="top"
        sideOffset={6}
        align={undefined}
        open={tooltipShown}
        onOpenChange={setTooltipOpen}
      >
        {button}
      </TooltipWrapper>
    </TooltipsOnVisibleFocusContext>
  );
}
