import { useLayoutEffect, useRef } from "react";
import { Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  useCourierDetailedViewToggleShown,
  useCourierThreadEyeShown,
} from "@/components/courier/use-courier-chat";
import { cn } from "@/lib/utils";
import {
  setCourierDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";

/**
 * The eye at the top right of a bot's chat, once it holds messages: it
 * switches that chat between its conversation and Detailed view, the full
 * transcript, and is remembered for the chat on this device, so two chats
 * side by side each carry their own. In Detailed view it is a labelled pill,
 * so the person can see which view they are in and how to leave it, drawn
 * whether or not the chat holds messages yet. A child agent's chat has no
 * conversation, so no eye, and an old chat nothing has been sent in since the
 * update has none while it shows its conversation
 * (`useCourierViewSwitchOffered`). Nor does the chat the phone's header is
 * for: the task's panel drawer holds the same switch, and the eye would sit
 * over the person's own bubbles at the right edge. A thread draws its eye in
 * its header row instead (`CourierThreadEye`).
 */
export function CourierDetailedViewToggle(props: {
  readonly chatId: string;
  readonly hasMessages: boolean;
}) {
  const { chatId } = props;
  const shown = useCourierDetailedViewToggleShown(chatId, props.hasMessages);
  const detailed = useCourierDetailedView(chatId);
  if (!shown) return null;
  return (
    <DetailedViewEye
      detailed={detailed}
      placement="corner"
      onSwitch={(next) => {
        setCourierDetailedView(chatId, next);
      }}
    />
  );
}

/**
 * The same eye at the right end of a thread's header row, on a desktop and a
 * phone alike: shown where the thread offers the switch and holds messages,
 * and always in Detailed view, which it is the way out of.
 */
export function CourierThreadEye(props: {
  readonly chatId: string;
  readonly hasMessages: boolean;
}) {
  const { chatId } = props;
  const shown = useCourierThreadEyeShown(chatId, props.hasMessages);
  const detailed = useCourierDetailedView(chatId);
  if (!shown) return null;
  return (
    <DetailedViewEye
      detailed={detailed}
      placement="row"
      onSwitch={(next) => {
        setCourierDetailedView(chatId, next);
      }}
    />
  );
}

/**
 * Where the eye sits: floating at the top right corner of the chat, or in
 * the flow of a thread's header row (`THREAD_HEADER_CONTAINER`), where it
 * gives back a pixel above and below so the row keeps the height of its
 * other 28px buttons.
 */
const EYE_LAYOUT = {
  corner: "absolute top-3 right-4 z-10",
  row: "-my-px",
} as const;

/**
 * The container a thread's header row is: in a row narrower than 20rem the
 * pill drops its words and is the round eye, pressed, still named "Leave
 * detailed view", so the row keeps its title and bot.
 */
export const THREAD_HEADER_CONTAINER = "@container/thread-header";

const NARROW_ROW_PILL =
  "@max-[20rem]/thread-header:size-7.5 @max-[20rem]/thread-header:px-0";
const NARROW_ROW_PILL_WORDS = "@max-[20rem]/thread-header:hidden";

function DetailedViewEye(props: {
  readonly detailed: boolean;
  readonly placement: keyof typeof EYE_LAYOUT;
  readonly onSwitch: (detailed: boolean) => void;
}) {
  const { onSwitch, detailed } = props;
  // The eye and the pill are different buttons, so a switch made from the
  // keyboard hands the focus on to the one that takes its place.
  const button = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    button.current?.focus();
  }, [detailed]);
  const switchTo = (next: boolean, from: HTMLButtonElement): void => {
    refocus.current = from.ownerDocument.activeElement === from;
    onSwitch(next);
  };
  const row = props.placement === "row";
  if (detailed) {
    return (
      <Button
        ref={button}
        type="button"
        variant="outline"
        size="sm"
        aria-label="Leave detailed view"
        data-testid="courier-detailed-view-toggle"
        aria-pressed
        className={cn(
          EYE_LAYOUT[props.placement],
          "rounded-full",
          row && NARROW_ROW_PILL,
        )}
        onClick={(event) => {
          switchTo(false, event.currentTarget);
        }}
      >
        <Eye className="size-4" aria-hidden />
        {row ? (
          <span className={NARROW_ROW_PILL_WORDS}>Detailed view</span>
        ) : (
          "Detailed view"
        )}
      </Button>
    );
  }
  return (
    <TooltipWrapper
      label="Detailed view"
      side="bottom"
      sideOffset={undefined}
      align="end"
    >
      <Button
        ref={button}
        type="button"
        variant="outline"
        size="icon-round"
        aria-label="Detailed view"
        data-testid="courier-detailed-view-toggle"
        aria-pressed={false}
        className={EYE_LAYOUT[props.placement]}
        onClick={(event) => {
          switchTo(true, event.currentTarget);
        }}
      >
        <Eye className="size-4" aria-hidden />
      </Button>
    </TooltipWrapper>
  );
}
