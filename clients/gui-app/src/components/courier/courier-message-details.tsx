import type { ReactNode } from "react";
import { Info } from "lucide-react";
import { AssistantMetaRow } from "@/components/chat/assistant-meta-row";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  formatFullTimestamp,
  hasRenderableMessageTime,
} from "@/lib/relative-time";
import { cn } from "@/lib/utils";

const LABEL = "Message details";

/**
 * What a bubble's details card says, all of it already on the row: nothing is
 * read or fetched when it opens.
 */
export interface CourierMessageDetails {
  /** When the bubble's message was sent. */
  readonly sentAt: number;
  /** Whether the person's message was steered into the bot's running turn. */
  readonly steered: boolean;
  /**
   * The turn's own details card as the Detailed view draws it on the turn's
   * footer, for a bot's bubble; `null` on the person's.
   */
  readonly turn: ReactNode;
  /** Shows this bubble in the Detailed view, or `null` where it cannot. */
  readonly openInDetailedView: (() => void) | null;
}

/**
 * The "i" on a bubble's line in a bot's conversation: a card with what the
 * Detailed view would say about the message, on the same surface as that
 * view's turn card so the two read alike. Text in it can be selected and
 * copied; Escape closes it and returns focus to the button.
 */
export function CourierMessageDetailsButton(props: {
  readonly details: CourierMessageDetails;
}): ReactNode {
  const size = useIsMobileViewport() ? "icon" : "icon-xs";
  return (
    <Popover>
      {/* The popover's trigger outside the tooltip's, so the button carries
          the popover's `data-state`: the bubble's line stays open (and on a
          phone keeps its height) while the card is, by that attribute. */}
      <PopoverTrigger asChild>
        <TooltipWrapper
          label={LABEL}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <Button type="button" variant="ghost" size={size} aria-label={LABEL}>
            <Info className="size-3.5" aria-hidden />
          </Button>
        </TooltipWrapper>
      </PopoverTrigger>
      <PopoverContent
        appearance="tooltip"
        align="start"
        side="top"
        aria-label={LABEL}
        data-testid="courier-message-details"
      >
        <CourierMessageDetailsCard details={props.details} />
      </PopoverContent>
    </Popover>
  );
}

function CourierMessageDetailsCard(props: {
  readonly details: CourierMessageDetails;
}): ReactNode {
  const { sentAt, steered, turn, openInDetailedView } = props.details;
  const timed = hasRenderableMessageTime(sentAt);
  return (
    <div className="flex flex-col gap-1.5 text-ui-xs select-text">
      {timed || steered ? (
        <div className="flex flex-col gap-1.5">
          <div className="border-b border-background/20 pb-1.5 font-medium">
            Message
          </div>
          {timed ? (
            <AssistantMetaRow
              label="Sent"
              value={formatFullTimestamp(sentAt)}
            />
          ) : null}
          {steered ? (
            <AssistantMetaRow
              label="Delivery"
              value="Steered into the running turn"
            />
          ) : null}
        </div>
      ) : null}
      {turn === null ? null : (
        <div className={cn(timed || steered ? "pt-1" : null)}>{turn}</div>
      )}
      {openInDetailedView === null ? null : (
        <button
          type="button"
          onClick={openInDetailedView}
          className="mt-0.5 -mx-1 rounded-sm px-1 py-0.5 text-left font-medium underline-offset-2 hover:underline focus-visible:ring-1 focus-visible:ring-background/60 focus-visible:outline-none"
        >
          Open in Detailed view
        </button>
      )}
    </div>
  );
}
