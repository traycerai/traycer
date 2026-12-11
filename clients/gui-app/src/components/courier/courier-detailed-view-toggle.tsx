import { Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useIsCourierChat } from "@/components/courier/use-courier-chat";
import { tileChatId } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { useMobileHeaderActive } from "@/components/layout/header/use-mobile-header-active";
import { useEngagedMobileTileStore } from "@/stores/engaged-mobile-tile-store";
import {
  setCourierDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";

/**
 * The eye at the top right of a bot's chat or a thread, once it holds
 * messages: it switches that chat between its conversation and Detailed view,
 * the full transcript, and is remembered for the chat on this device, so two
 * chats side by side each carry their own. In Detailed view it is a labelled
 * pill, so the person can see which view they are in and how to leave it. A
 * child agent's chat has no conversation, so no eye. Nor does the chat the
 * phone's header is for: its menu holds the same switch, and the eye would
 * sit over the person's own bubbles at the right edge.
 */
export function CourierDetailedViewToggle(props: {
  readonly chatId: string;
  readonly hasMessages: boolean;
}) {
  const { chatId } = props;
  const courierChat = useIsCourierChat(chatId);
  const detailed = useCourierDetailedView(chatId);
  const headerSwitches = useHeaderSwitchesDetailedView(chatId);
  if (!courierChat || !props.hasMessages || headerSwitches) return null;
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

/** Whether the phone's header is drawn for this chat's tile, whose menu switches its view. */
function useHeaderSwitchesDetailedView(chatId: string): boolean {
  const headerActive = useMobileHeaderActive();
  const engaged = useEngagedMobileTileStore((state) =>
    [...state.byTabId.values()].some((tile) => tileChatId(tile) === chatId),
  );
  return headerActive && engaged;
}
