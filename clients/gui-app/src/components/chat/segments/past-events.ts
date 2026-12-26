import type {
  ConnectorLine,
  ListedIncident,
  PastEvent,
  TriedEvent,
  WaitedEvent,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import { connectorHeaderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  factsLine,
  type ExternalEventLines,
} from "@/components/chat/external-sender-label";
import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";
import { hasRenderableMessageTime } from "@/lib/relative-time";

/** The past events a call offers the person to try. */
export type PastEvents = Extract<ConnectorLine, { readonly kind: "recent" }>;
/** The events that came in while the bot's computer was off. */
export type WaitedEvents = Extract<ConnectorLine, { readonly kind: "waited" }>;

/** The list of events a call shows the person as a card. */
export function pastEventsOf(segment: {
  readonly connectorLine?: ConnectorLine;
}): PastEvents | WaitedEvents | null {
  const line = segment.connectorLine;
  return line?.kind === "recent" || line?.kind === "waited" ? line : null;
}

/** "Payments webhook retries", and "Yesterday 09:40 · High · payments". */
export function pastEventLines(
  event: PastEvent,
  now: number,
): ExternalEventLines {
  return {
    title: connectorHeaderLabel(event.title),
    facts: factsLine([
      pastEventDay(event.at, now),
      event.level ?? "",
      event.place ?? "",
    ]),
  };
}

/** "Search latency above 2 s", and "04:12 · Resolved at 04:40 · search". */
export function waitedEventLines(
  event: WaitedEvent,
  now: number,
): ExternalEventLines {
  const { resolvedAt: at } = event;
  return listedIncidentLines(
    { ...event, state: { resolved: at !== null, at } },
    now,
  );
}

/** The same of an incident nobody was told of in time. */
export function listedIncidentLines(
  incident: Pick<ListedIncident, "title" | "at" | "place" | "state">,
  now: number,
): ExternalEventLines {
  const { at, state } = incident;
  return {
    title: connectorHeaderLabel(incident.title),
    facts: factsLine([
      clockAndDay(at, now, now),
      incidentStateWords(state, at, now),
      incident.place ?? "",
    ]),
  };
}

function incidentStateWords(
  { resolved, at }: ListedIncident["state"],
  began: number,
  now: number,
): string {
  if (!resolved) return "Still open";
  const when = at === null ? "" : clockAndDay(at, began, now);
  return when === "" ? "Resolved" : `Resolved at ${when}`;
}

/** The clock, and the day too where it is another one than `known`'s. */
function clockAndDay(at: number, known: number, now: number): string {
  if (!hasRenderableMessageTime(at)) return "";
  const clock = courierClockLabel(at);
  const day = courierDayLabel(at, now);
  return day === courierDayLabel(known, now) ? clock : `${clock}, ${day}`;
}

/** Where Find counts one event of the list. */
export function pastEventFindUnitId(blockId: string, eventId: string): string {
  return `segment:${blockId}:past-event:${eventId}`;
}

/** The clock only while the day is near enough to remember it by. */
function pastEventDay(at: number, now: number): string {
  if (!hasRenderableMessageTime(at)) return "";
  const day = courierDayLabel(at, now);
  return day === "Today" || day === "Yesterday"
    ? `${day} ${courierClockLabel(at)}`
    : day;
}

/**
 * The words the person's press sends, for the agent. They name the event by
 * its address: its title is somebody else's text, and this message speaks for
 * the person.
 */
export function tryEventPrompt(tried: TriedEvent): string {
  return `Show me how you work on this past incident: ${tried.url ?? tried.id}\nThis is only a try: page nobody, add no note, post nowhere and change nothing. Tell me here what you find, then ask where you should put what you find from now on.`;
}
