import { ArrowDown, ChevronDown } from "lucide-react";
import { useState, type MouseEvent } from "react";

import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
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

function scrollToEndPillLabel(state: ScrollToEndPillState): string {
  switch (state.kind) {
    case "streaming":
      return `${state.workingVerb}…`;
    case "new-reply":
      return "New reply";
    case "plain":
    case "hidden":
      return "Jump to latest";
  }
}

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
  /** `words`: a pill saying what is happening below. `arrow`: a round button
   *  with only a down arrow, for a bot's conversation, whose working line
   *  above the message box already says what the bot is doing. */
  readonly variant: "words" | "arrow";
}

/**
 * Floating "scroll to end" pill. Sibling of the scroll container, absolute-
 * positioned bottom-center so its geometry is decoupled from the scroller's
 * content. It fades in/out via opacity + pointer-events so it never traps
 * focus or clicks while hidden. In the `words` variant the accessible name
 * stays fixed to the pill's action across every state and the visible label
 * communicates live work or a completed reply; the `arrow` variant says both
 * in its name and its tooltip instead.
 */
export function ScrollToEndPill({
  state,
  onClick,
  bottomOffsetPx,
  variant,
}: ScrollToEndPillProps) {
  const visible = state.kind !== "hidden";
  const arrow = variant === "arrow";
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
      aria-label={arrow ? arrowName : "Scroll to end"}
      onClick={visible ? handleClick : undefined}
      tabIndex={visible ? 0 : -1}
      style={{ bottom: bottomOffsetPx }}
      className={cn(
        "pointer-events-auto absolute left-1/2 z-10 flex -translate-x-1/2 select-none items-center justify-center rounded-full bg-popover/95 text-popover-foreground shadow-md ring-1 ring-foreground/10",
        arrow
          ? // As tall as the words pill under a mouse, whose target is the
            // circle itself: the message text around it stays the reader's.
            // Under a finger a 44 px circle, in pixels, not rems, so it holds
            // at any text size.
            "size-8 pointer-coarse:size-[44px]"
          : "h-8 gap-1.5 whitespace-nowrap ps-3 pe-2.5 font-medium text-ui-sm",
        "outline-none transition-[opacity,scale,background-color,box-shadow,color] duration-150 ease-out hover:bg-popover hover:shadow-lg hover:ring-foreground/15 active:scale-96 focus-visible:ring-2 focus-visible:ring-ring/70",
        "motion-reduce:transition-none motion-reduce:active:scale-100",
        "[.traycer-panel-resizing_&]:pointer-events-none [.traycer-panel-resizing_&]:opacity-0",
        visible ? "opacity-100" : "pointer-events-none opacity-0",
      )}
    >
      {arrow ? (
        <>
          <ArrowDown
            className="size-4 shrink-0 pointer-coarse:size-5"
            strokeWidth={2}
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
        </>
      ) : (
        <>
          {state.kind === "streaming" ? (
            <AgentSpinningDots
              className={undefined}
              testId="scroll-to-end-pill-spinner"
              variant={undefined}
            />
          ) : null}
          <span>{scrollToEndPillLabel(state)}</span>
          <ChevronDown
            className="size-4 shrink-0 opacity-70"
            strokeWidth={2}
            aria-hidden
            data-testid="scroll-to-end-pill-chevron"
          />
        </>
      )}
    </button>
  );
  if (!arrow) {
    return (
      <>
        {/* The transcript fades out behind the pill instead of running under
            its edges, down to the dock the pill floats above and clear of the
            scrollbar. */}
        <div
          aria-hidden
          style={{ bottom: bottomOffsetPx }}
          className={cn(
            "pointer-events-none absolute inset-x-3 z-10 -mb-1.5 h-17.5 bg-linear-to-t from-canvas from-50% to-transparent transition-opacity duration-150 ease-out motion-reduce:transition-none",
            visible ? "opacity-100" : "opacity-0",
          )}
        />
        {button}
      </>
    );
  }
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
