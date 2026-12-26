import type { ReactNode } from "react";
import type { ListedIncident } from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";
import {
  EventCardFrame,
  EventRow,
} from "@/components/chat/external-event-card";
import {
  listedIncidentLines,
  pastEventFindUnitId,
} from "@/components/chat/segments/past-events";
import { useSampledNow } from "@/lib/relative-time";

/** Incidents nobody was told of in time, each with its link. */
export function MissedIncidentsCard(props: {
  readonly messageId: string;
  readonly provider: string;
  readonly kind: "open" | "resolved";
  readonly incidents: ReadonlyArray<ListedIncident>;
  /** The rest of them, counted; "" for none. */
  readonly more: string;
}): ReactNode {
  const { messageId, provider, kind, incidents, more } = props;
  const now = useSampledNow();
  const service = connectorHeaderLabel(connectorProviderLabel(provider));
  return (
    <div className="w-full max-w-160 min-w-0 self-start">
      <EventCardFrame
        label={
          kind === "open"
            ? `${service} incidents still open`
            : `Resolved ${service} incidents`
        }
        time={null}
      >
        <div className="flex min-w-0 flex-col gap-2.5">
          {incidents.map((incident) => (
            <EventRow
              key={incident.id}
              provider={provider}
              lines={listedIncidentLines(incident, now)}
              url={incident.url}
              findUnitId={pastEventFindUnitId(messageId, incident.id)}
            />
          ))}
          {more === "" ? null : (
            <div data-find-skip="" className="text-ui-xs text-muted-foreground">
              {more}
            </div>
          )}
        </div>
      </EventCardFrame>
    </div>
  );
}
