import { createContext } from "react";
import type { WaitedEvent } from "@traycer/protocol/persistence/epic/outside-conversation";
import type { IncidentNews } from "@/components/courier/courier-incidents";

/** The newest thing a chat tells of each incident, by the incident's address. */
export type IncidentNewsByUrl = ReadonlyMap<string, IncidentNews>;

const NO_NEWS: IncidentNewsByUrl = new Map();

export const IncidentNewsContext = createContext<IncidentNewsByUrl>(NO_NEWS);

export function sameIncidentNews(
  left: IncidentNewsByUrl,
  right: IncidentNewsByUrl,
): boolean {
  return (
    left.size === right.size &&
    [...left].every(([incident, { at, resolved }]) => {
      const other = right.get(incident);
      return other?.at === at && other.resolved === resolved;
    })
  );
}

/** `event`, read from its service at `readAt`, with what the chat has told since. */
export function waitedEventSince(
  event: WaitedEvent,
  readAt: number,
  news: IncidentNewsByUrl,
): WaitedEvent {
  const since = event.url === null ? undefined : news.get(event.url);
  return since === undefined || since.at <= readAt
    ? event
    : { ...event, resolvedAt: since.resolved ? since.at : null };
}
