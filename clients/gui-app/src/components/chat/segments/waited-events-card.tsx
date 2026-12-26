import { use, type ReactNode } from "react";
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";
import {
  EventCardFrame,
  EventRow,
} from "@/components/chat/external-event-card";
import { useSampledNow } from "@/lib/relative-time";
import { ChangeHostButton } from "./bot-host-line";
import { IncidentNewsContext, waitedEventSince } from "./incident-news";
import {
  pastEventFindUnitId,
  waitedEventLines,
  type WaitedEvents,
} from "./past-events";
import { TriggerProposalContext } from "./trigger-proposal-context";

/**
 * What came in while the bot's computer was off, and which still need someone,
 * with the way to a computer that stays on for whoever may move the bot.
 */
export function WaitedEventsCard(props: {
  readonly blockId: string;
  readonly waited: WaitedEvents;
  /** When the list was read. */
  readonly readAt: number;
}): ReactNode {
  const { blockId, waited, readAt } = props;
  const news = use(IncidentNewsContext);
  const { provider, events } = waited;
  const now = useSampledNow();
  const session = use(TriggerProposalContext);
  const service = connectorHeaderLabel(connectorProviderLabel(provider));
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <EventCardFrame label={`${service} incidents that waited`} time={null}>
        <div className="flex min-w-0 flex-col gap-2.5">
          {events.map((event) => (
            <EventRow
              key={event.id}
              provider={provider}
              lines={waitedEventLines(
                waitedEventSince(event, readAt, news),
                now,
              )}
              url={event.url}
              findUnitId={pastEventFindUnitId(blockId, event.id)}
            />
          ))}
        </div>
      </EventCardFrame>
      {session === null ? null : (
        <div
          data-find-skip=""
          data-mobile-shell-touch-scope=""
          className="empty:hidden"
        >
          <ChangeHostButton session={session} />
        </div>
      )}
    </div>
  );
}
