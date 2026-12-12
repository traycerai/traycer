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
 * the flow of a header row, where it gives back a pixel above and below so
 * the row keeps the height of its other 28px buttons.
 */
const EYE_LAYOUT = {
  corner: "absolute top-3 right-4 z-10",
  row: "-my-px",
} as const;

function DetailedViewEye(props: {
  readonly detailed: boolean;
  readonly placement: keyof typeof EYE_LAYOUT;
  readonly onSwitch: (detailed: boolean) => void;
}) {
  const { onSwitch } = props;
  if (props.detailed) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label="Leave detailed view"
        data-testid="courier-detailed-view-toggle"
        aria-pressed
        className={cn(EYE_LAYOUT[props.placement], "rounded-full")}
        onClick={() => {
          onSwitch(false);
        }}
      >
        <Eye className="size-4" aria-hidden />
        Detailed view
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
        type="button"
        variant="outline"
        size="icon-round"
        aria-label="Detailed view"
        data-testid="courier-detailed-view-toggle"
        aria-pressed={false}
        className={EYE_LAYOUT[props.placement]}
        onClick={() => {
          onSwitch(true);
        }}
      >
        <Eye className="size-4" aria-hidden />
      </Button>
    </TooltipWrapper>
  );
}
