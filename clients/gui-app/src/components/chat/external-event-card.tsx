import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import type { TriedEvent } from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";
import { chatFindMessageContentUnitId } from "@/components/chat/chat-find-projection";
import { ChatMessageTimestamp } from "@/components/chat/chat-message-timestamp";
import {
  eventFactsHoldTime,
  factsLine,
  externalEventLines,
  externalSenderName,
  type ExternalEvent,
  type ExternalEventLines,
} from "@/components/chat/external-sender-label";
import { ExternalEventTriggers } from "@/components/chat/external-event-triggers";
import { pastEventLines } from "@/components/chat/segments/past-events";
import { CourierStampedBubble } from "@/components/courier/courier-bubble-stamp";
import type { CourierIncidents } from "@/components/courier/courier-incidents";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { useCourierThreadMarks } from "@/components/courier/courier-thread-context";
import type { CourierBubbleTime } from "@/components/courier/courier-thread-marks";
import {
  ConnectorMark,
  ConnectorMarkImage,
} from "@/components/settings/environment/connector-mark";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { parseHttpUrl } from "@/lib/browser-view/browser-tab-display";
import { useOpenLink } from "@/lib/links/open-link";
import { useSampledNow } from "@/lib/relative-time";
import type { ChatMessage } from "@/stores/composer/chat-store";

const TRYING = "Trying a past incident";

/** An event a trigger brought: what happened, and the way to it. */
export function ExternalEventCard(props: {
  readonly messageId: string;
  readonly sender: NonNullable<ChatMessage["externalMessage"]>["sender"];
  readonly event: ExternalEvent;
  readonly sentAt: number;
}): ReactNode {
  const { messageId, sender, event, sentAt } = props;
  return (
    <EventCard
      messageId={messageId}
      label={externalSenderName(sender)}
      provider={sender.provider}
      lines={externalEventLines(sender, event, sentAt)}
      findCountsFacts
      url={event.url}
      time={eventFactsHoldTime(sender) ? null : sentAt}
    >
      {sender.provider === "pagerduty" ? null : (
        <ExternalEventTriggers triggers={event.triggers} />
      )}
    </EventCard>
  );
}

/**
 * Something in a service as its card: the service's mark, what it is, and the
 * way to it. `time` is drawn beside the facts, or `null` where they hold it.
 */
export function EventCard(props: {
  readonly messageId: string;
  readonly label: string;
  readonly provider: string;
  readonly lines: ExternalEventLines;
  readonly findCountsFacts: boolean;
  readonly url: string | null;
  readonly time: number | null;
  readonly children: ReactNode;
}): ReactNode {
  const { messageId, provider, time } = props;
  // A bot's conversation draws the time in a bubble's corner instead.
  const courierSkin = useCourierSkin();
  const cornerTime = useCourierThreadMarks()?.personBubbleTime.get(messageId);
  const openLink = useOpenLink();
  const service = connectorHeaderLabel(connectorProviderLabel(provider));
  const { title, facts } = props.lines;
  const url = httpsUrl(props.url);
  return (
    <EventCardFrame
      label={props.label}
      time={time === null ? null : (cornerTime ?? null)}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2.5">
        <ConnectorMark name={service} catalogueId={provider} />
        <div
          data-chat-find-unit={chatFindMessageContentUnitId(messageId)}
          className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5"
        >
          <EventTitle title={title} />
          <div className="flex min-w-0 items-baseline gap-1.5 text-ui-xs text-muted-foreground empty:hidden">
            {facts.length === 0 ? null : (
              <span
                data-find-skip={props.findCountsFacts ? undefined : ""}
                className="min-w-0 flex-1 wrap-anywhere"
              >
                {facts}
              </span>
            )}
            {courierSkin || time === null ? null : (
              <span data-find-skip="" className="ml-auto empty:hidden">
                <ChatMessageTimestamp
                  timestamp={time}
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
      {props.children}
    </EventCardFrame>
  );
}

/** A past event the person has the bot try. */
export function TriedEventCard(props: {
  readonly messageId: string;
  readonly tried: TriedEvent;
}): ReactNode {
  const { messageId, tried } = props;
  const now = useSampledNow();
  const { title, facts } = pastEventLines(tried, now);
  return (
    <EventCard
      messageId={messageId}
      label={TRYING}
      provider={tried.provider}
      lines={{ title, facts: factsLine([TRYING, facts]) }}
      // They name the event's day as seen from now.
      findCountsFacts={false}
      url={tried.url}
      time={null}
    >
      {null}
    </EventCard>
  );
}

/** Many incidents at once: the first few, each with its link, and the rest counted. */
export function IncidentsCard(props: {
  readonly messageId: string;
  readonly provider: string;
  readonly incidents: CourierIncidents;
}): ReactNode {
  const { messageId, provider, incidents } = props;
  const service = connectorHeaderLabel(connectorProviderLabel(provider));
  return (
    <EventCardFrame label={`${service} incidents`} time={null}>
      <div
        data-chat-find-unit={chatFindMessageContentUnitId(messageId)}
        className="flex min-w-0 flex-col gap-2.5"
      >
        {incidents.shown.map((incident) => (
          <EventRow
            key={incident.messageId}
            provider={provider}
            lines={incident}
            url={incident.url}
            findUnitId={null}
          />
        ))}
        <div className="text-ui-xs text-muted-foreground">{incidents.more}</div>
      </div>
    </EventCardFrame>
  );
}

/** One event of a list, under the line of the one before it. */
export function EventRow(props: {
  readonly provider: string;
  readonly lines: ExternalEventLines;
  readonly url: string | null;
  /** Where Find counts the title alone, or null inside the list's own place. */
  readonly findUnitId: string | null;
}): ReactNode {
  const { provider, findUnitId } = props;
  const { title, facts } = props.lines;
  const openLink = useOpenLink();
  const url = httpsUrl(props.url);
  const service = connectorHeaderLabel(connectorProviderLabel(provider));
  return (
    <div className="flex min-w-0 items-center gap-2.5 not-first:border-t not-first:border-border not-first:pt-2.5">
      <ConnectorMarkImage
        id={provider}
        className="size-5 shrink-0"
        fallback={null}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div data-chat-find-unit={findUnitId ?? undefined}>
          <EventTitle title={title} />
        </div>
        <div
          data-find-skip={findUnitId === null ? undefined : ""}
          className="text-ui-xs wrap-anywhere text-muted-foreground"
        >
          {facts}
        </div>
      </div>
      {url === null ? null : (
        <Button
          type="button"
          size="icon-sm-touch"
          variant="ghost"
          aria-label={`Open ${title} in ${service}`}
          onClick={(press) => void openLink(url, "markdown", press)}
        >
          <ArrowUpRight aria-hidden />
        </Button>
      )}
    </div>
  );
}

export function EventCardFrame(props: {
  readonly label: string;
  readonly time: CourierBubbleTime | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      role="group"
      aria-label={props.label}
      data-testid="external-event"
      data-mobile-shell-touch-scope=""
      className="@container w-full min-w-0 rounded-lg border border-input p-3.5 text-ui-sm"
    >
      <CourierStampedBubble
        // The card has the chat's ground behind it, as the bot's bubbles do.
        side="bot"
        time={props.time}
        faded={false}
        waiting={null}
      >
        <div className="flex min-w-0 flex-col gap-3">{props.children}</div>
      </CourierStampedBubble>
    </div>
  );
}

function EventTitle({ title }: { readonly title: string }): ReactNode {
  return (
    <TooltipWrapper
      label={title}
      side="top"
      sideOffset={undefined}
      align="start"
    >
      <div className="truncate font-medium">{title}</div>
    </TooltipWrapper>
  );
}

/** Whoever can raise an error in the customer's product may have written it. */
function httpsUrl(url: string | null): string | null {
  return url !== null && parseHttpUrl(url)?.protocol === "https:" ? url : null;
}
