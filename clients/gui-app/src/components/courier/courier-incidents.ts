import {
  drawnExternalEvent,
  eventStateSince,
  eventStateWords,
  externalEventKind,
  factsLine,
  incidentService,
  userMessageShownSentAt,
  type ExternalEvent,
} from "@/components/chat/external-sender-label";
import {
  moreIncidents,
  SHOWN_INCIDENTS,
} from "@/components/chat/incident-words";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { courierLocalDay } from "@/components/courier/courier-transcript-projection";
import { hasRenderableMessageTime } from "@/lib/relative-time";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { connectorHeaderLabel } from "@traycer/protocol/environment/connector-provider-labels";

/** One incident of a card that holds many. */
export interface CourierIncident {
  readonly messageId: string;
  readonly title: string;
  readonly facts: string;
  readonly url: string | null;
}

/** Many incidents at once, as one card: the first few, and how many followed. */
export interface CourierIncidents {
  readonly shown: ReadonlyArray<CourierIncident>;
  /** "9 more incidents, 14:23 to 14:26". */
  readonly more: string;
  /** The PagerDuty service, when every incident is of the same known one. */
  readonly service: string | null;
  /** Every incident's message, the counted ones too. */
  readonly messageIds: ReadonlySet<string>;
  readonly news: ReadonlyArray<IncidentNews>;
}

/** What was known of an incident at a time. */
export interface IncidentNews {
  /** The same for all that is told of one incident. */
  readonly incident: string;
  readonly at: number;
  readonly resolved: boolean;
}

/** A longer pause than this between two incidents starts a new card. */
const LONGEST_PAUSE_MS = 10 * 60 * 1000;
/** How a computer words `incident.triggered` and `incident.resolved`. */
const TRIGGERED = "Incident triggered";
const RESOLVED = "Incident resolved";

const cards = new WeakMap<object, CourierIncidents>();
/** Each run's row by its first row, held while the same rows make the run. */
const heldRuns = new WeakMap<
  ChatMessage,
  { readonly run: ReadonlyArray<ChatMessage>; readonly row: ChatMessage }
>();

/** The incidents a row draws in one card, or `null` for any other row. */
export function courierIncidentsOf(row: ChatMessage): CourierIncidents | null {
  return cards.get(row) ?? null;
}

/**
 * What a row tells of PagerDuty's incidents: of several, where it is their
 * card. Of each, the newest its message holds.
 */
export function incidentNewsOf(row: ChatMessage): ReadonlyArray<IncidentNews> {
  const card = courierIncidentsOf(row);
  if (card !== null) return card.news;
  if (row.externalMessage?.sender.provider !== "pagerduty") return [];
  const missed = row.externalMessage.event?.incidents;
  if (missed !== undefined) {
    // As they stood when the bot was told, not when they began.
    const told = row.sentAt ?? row.createdAt;
    return missed.map(({ id, url, reference, state }) => ({
      incident: url ?? reference ?? id,
      at: state.at ?? told,
      resolved: state.resolved,
    }));
  }
  const at = userMessageShownSentAt(row);
  const event = drawnExternalEvent(row);
  if (event === null) return [{ incident: row.id, at, resolved: false }];
  const since = eventStateSince(event, at);
  return [
    {
      incident: event.url ?? event.reference ?? row.id,
      at: since?.at ?? at,
      resolved: since?.resolved ?? externalEventKind(event) === RESOLVED,
    },
  ];
}

/** The newest thing `rows` tell of each incident, by its `incident`. */
export function newestIncidentNews(
  rows: ReadonlyArray<ChatMessage>,
): ReadonlyMap<string, IncidentNews> {
  const newest = new Map<string, IncidentNews>();
  for (const news of rows.flatMap(incidentNewsOf)) {
    const known = newest.get(news.incident);
    // An older one can come in late, after the incident was reopened.
    if (known === undefined || news.at >= known.at) {
      newest.set(news.incident, news);
    }
  }
  return newest;
}

/** The incidents of which the newest thing `rows` tell is that they are resolved. */
export function resolvedIncidents(
  rows: ReadonlyArray<ChatMessage>,
): ReadonlySet<string> {
  return new Set(
    [...newestIncidentNews(rows).values()].flatMap(({ incident, resolved }) =>
      resolved ? [incident] : [],
    ),
  );
}

/**
 * `rows` (projected) with many new PagerDuty incidents in a row, nothing drawn
 * between them, as one card on the first one's row. The other rows are not
 * drawn. Only rows `adjacent` says nothing unloaded stands between are joined,
 * and never across a day line.
 */
export function joinIncidentsAcrossRows(
  rows: ReadonlyArray<ChatMessage>,
  adjacent: (earlier: ChatMessage, later: ChatMessage) => boolean,
): ReadonlyArray<ChatMessage> {
  const joined: ChatMessage[] = [];
  let run: ChatMessage[] = [];
  const closeRun = () => {
    joined.push(...(run.length > SHOWN_INCIDENTS ? [rowOf(run)] : run));
    run = [];
  };
  for (const row of rows) {
    const last = run.at(-1);
    if (last !== undefined && !(follows(last, row) && adjacent(last, row)))
      closeRun();
    if (newIncidentOf(row) === null) joined.push(row);
    else run.push(row);
  }
  closeRun();
  return joined.length === rows.length ? rows : joined;
}

function newIncidentOf(row: ChatMessage): ExternalEvent | null {
  if (row.externalMessage?.sender.provider !== "pagerduty") return null;
  const event = drawnExternalEvent(row);
  return event !== null &&
    externalEventKind(event) === TRIGGERED &&
    hasRenderableMessageTime(userMessageShownSentAt(row))
    ? event
    : null;
}

function follows(earlier: ChatMessage, later: ChatMessage): boolean {
  if (newIncidentOf(later) === null) return false;
  const from = userMessageShownSentAt(earlier);
  const to = userMessageShownSentAt(later);
  return (
    Math.abs(to - from) <= LONGEST_PAUSE_MS &&
    courierLocalDay(from) === courierLocalDay(to)
  );
}

function rowOf(run: ReadonlyArray<ChatMessage>): ChatMessage {
  const [first] = run;
  const held = heldRuns.get(first);
  if (
    held?.run.length === run.length &&
    held.run.every((row, index) => row === run[index])
  )
    return held.row;
  // A segments array of its own, which the list compares.
  const row = { ...first, segments: [...first.segments] };
  cards.set(row, {
    shown: run.slice(0, SHOWN_INCIDENTS).flatMap(incidentOf),
    more: moreIncidents(
      run.slice(SHOWN_INCIDENTS).map(userMessageShownSentAt),
      0,
    ),
    service: oneServiceOf(run),
    messageIds: new Set(run.map((message) => message.id)),
    news: run.flatMap(incidentNewsOf),
  });
  heldRuns.set(first, { run, row });
  return row;
}

function oneServiceOf(run: ReadonlyArray<ChatMessage>): string | null {
  const [service, ...others] = new Set(
    run.map((row) => {
      const event = newIncidentOf(row);
      return event === null ? null : incidentService(event);
    }),
  );
  return others.length === 0 ? service : null;
}

function incidentOf(row: ChatMessage): CourierIncident[] {
  const event = newIncidentOf(row);
  if (event === null) return [];
  const [, ...about] = event.facts;
  const at = userMessageShownSentAt(row);
  return [
    {
      messageId: row.id,
      title: connectorHeaderLabel(event.title),
      facts: factsLine([
        courierClockLabel(at),
        eventStateWords(event, at),
        ...about,
      ]),
      url: event.url,
    },
  ];
}
