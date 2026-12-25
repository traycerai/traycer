import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";
import { chatFindMessageContentUnitId } from "@/components/chat/chat-find-projection";
import { ChatMessageTimestamp } from "@/components/chat/chat-message-timestamp";
import {
  externalEventLines,
  externalSenderName,
  type ExternalEvent,
} from "@/components/chat/external-sender-label";
import { ExternalEventTriggers } from "@/components/chat/external-event-triggers";
import { CourierStampedBubble } from "@/components/courier/courier-bubble-stamp";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { useCourierThreadMarks } from "@/components/courier/courier-thread-context";
import { ConnectorMark } from "@/components/settings/environment/connector-mark";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { parseHttpUrl } from "@/lib/browser-view/browser-tab-display";
import { useOpenLink } from "@/lib/links/open-link";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** An event a trigger brought: what happened, and the way to it. */
export function ExternalEventCard(props: {
  readonly messageId: string;
  readonly sender: NonNullable<ChatMessage["externalMessage"]>["sender"];
  readonly event: ExternalEvent;
  readonly sentAt: number;
}): ReactNode {
  const { messageId, sender, event, sentAt } = props;
  // A bot's conversation draws the time in a bubble's corner instead.
  const courierSkin = useCourierSkin();
  const cornerTime = useCourierThreadMarks()?.personBubbleTime.get(messageId);
  const openLink = useOpenLink();
  const service = connectorHeaderLabel(connectorProviderLabel(sender.provider));
  const { title, facts } = externalEventLines(event);
  const url = httpsUrl(event.url);
  return (
    <div
      role="group"
      aria-label={externalSenderName(sender)}
      data-testid="external-event"
      data-mobile-shell-touch-scope=""
      className="@container w-full min-w-0 rounded-lg border border-input p-3.5 text-ui-sm"
    >
      <CourierStampedBubble
        // The card has the chat's ground behind it, as the bot's bubbles do.
        side="bot"
        time={cornerTime ?? null}
        faded={false}
        waiting={null}
      >
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <ConnectorMark name={service} catalogueId={sender.provider} />
            <div
              data-chat-find-unit={chatFindMessageContentUnitId(messageId)}
              className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5"
            >
              <TooltipWrapper
                label={title}
                side="top"
                sideOffset={undefined}
                align="start"
              >
                <div className="truncate font-medium">{title}</div>
              </TooltipWrapper>
              <div className="flex min-w-0 items-baseline gap-1.5 text-ui-xs text-muted-foreground empty:hidden">
                {facts.length === 0 ? null : (
                  <span className="min-w-0 flex-1 wrap-anywhere">{facts}</span>
                )}
                {courierSkin ? null : (
                  <span data-find-skip="" className="ml-auto empty:hidden">
                    <ChatMessageTimestamp
                      timestamp={sentAt}
                      separated={false}
                      instanceId={messageId}
                    />
                  </span>
                )}
              </div>
            </div>
            {url === null ? null : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="ml-auto @max-md:min-h-11"
                onClick={(press) => void openLink(url, "markdown", press)}
              >
                Open in {service}
                <ArrowUpRight aria-hidden />
              </Button>
            )}
          </div>
          <ExternalEventTriggers triggers={event.triggers} />
        </div>
      </CourierStampedBubble>
    </div>
  );
}

/** Whoever can raise an error in the customer's product may have written it. */
function httpsUrl(url: string | null): string | null {
  return url !== null && parseHttpUrl(url)?.protocol === "https:" ? url : null;
}
