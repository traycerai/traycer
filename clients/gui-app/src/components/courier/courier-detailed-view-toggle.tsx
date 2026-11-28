import { Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useIsCourierChat } from "@/components/courier/use-courier-chat";
import {
  setCourierDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";

/**
 * The eye in a bot chat's top right, once its transcript has loaded: it
 * switches the chat between its conversation and Detailed view, the full
 * transcript, and is remembered for the chat on this device. In Detailed view
 * it is a labelled pill, so the person can see which view they are in and how
 * to leave it. A child agent's chat has no conversation, so no eye.
 */
export function CourierDetailedViewToggle(props: {
  readonly chatId: string;
  readonly snapshotLoaded: boolean;
}) {
  const { chatId } = props;
  const courierChat = useIsCourierChat(chatId);
  const detailed = useCourierDetailedView(chatId);
  if (!courierChat || !props.snapshotLoaded) return null;
  if (detailed) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label="Leave detailed view"
        data-testid="courier-detailed-view-toggle"
        aria-pressed
        className="absolute top-3 right-4 z-10 rounded-full"
        onClick={() => {
          setCourierDetailedView(chatId, false);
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
        className="absolute top-3 right-4 z-10"
        onClick={() => {
          setCourierDetailedView(chatId, true);
        }}
      >
        <Eye className="size-4" aria-hidden />
      </Button>
    </TooltipWrapper>
  );
}
