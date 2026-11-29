import { Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useIsCourierChat } from "@/components/courier/use-courier-chat";
import {
  setCourierDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";

/**
 * The eye in the tab row of a pane showing a bot's chat or a thread: it
 * switches the chat between its conversation and Detailed view, the full
 * transcript, and is remembered for the chat on this device. In Detailed view
 * it carries the words, so the person can see which view they are in and how
 * to leave it. A child agent's chat has no conversation, so no eye.
 */
export function CourierDetailedViewToggle(props: { readonly chatId: string }) {
  const { chatId } = props;
  const courierChat = useIsCourierChat(chatId);
  const detailed = useCourierDetailedView(chatId);
  if (!courierChat) return null;
  if (detailed) {
    return (
      <TooltipWrapper
        label="Leave detailed view"
        side="bottom"
        sideOffset={undefined}
        align="end"
      >
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-label="Leave detailed view"
          data-testid="courier-detailed-view-toggle"
          aria-pressed
          onClick={() => {
            setCourierDetailedView(chatId, false);
          }}
        >
          <Eye className="size-4" aria-hidden />
          Detailed view
        </Button>
      </TooltipWrapper>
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
        variant="ghost"
        size="icon-sm"
        aria-label="Detailed view"
        data-testid="courier-detailed-view-toggle"
        aria-pressed={false}
        onClick={() => {
          setCourierDetailedView(chatId, true);
        }}
      >
        <Eye className="size-4" aria-hidden />
      </Button>
    </TooltipWrapper>
  );
}
