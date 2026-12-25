import type {
  ConnectorLine,
  PastEvent,
  TriedEvent,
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

export function pastEventsOf(segment: {
  readonly connectorLine?: ConnectorLine;
}): PastEvents | null {
  const line = segment.connectorLine;
  return line?.kind === "recent" ? line : null;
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
