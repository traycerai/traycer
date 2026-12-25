import type { ReactNode } from "react";
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";
import {
  EventCardFrame,
  EventRow,
} from "@/components/chat/external-event-card";
import { useSampledNow } from "@/lib/relative-time";
import {
  pastEventFindUnitId,
  waitedEventLines,
  type WaitedEvents,
} from "./past-events";

/** What came in while the bot's computer was off, and which still need someone. */
export function WaitedEventsCard(props: {
  readonly blockId: string;
  readonly waited: WaitedEvents;
}): ReactNode {
  const { blockId, waited } = props;
  const { provider, events } = waited;
  const now = useSampledNow();
  const service = connectorHeaderLabel(connectorProviderLabel(provider));
  return (
    <EventCardFrame label={`${service} incidents that waited`} time={null}>
      <div className="flex min-w-0 flex-col gap-2.5">
        {events.map((event) => (
          <EventRow
            key={event.id}
            provider={provider}
            lines={waitedEventLines(event, now)}
            url={event.url}
            findUnitId={pastEventFindUnitId(blockId, event.id)}
          />
        ))}
      </div>
    </EventCardFrame>
  );
}
