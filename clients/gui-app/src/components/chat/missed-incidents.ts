import type { ListedIncident } from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  incidentCount,
  moreIncidents,
  incidentSpan,
  SHOWN_INCIDENTS,
} from "@/components/chat/incident-words";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** The incidents of one message about several: a card, and a line under it. */
export interface MissedIncidents {
  /** Still open, the first few in the order they began. */
  readonly open: ReadonlyArray<ListedIncident>;
  /** "9 more incidents, 14:23 to 14:26", or "" when `open` holds them all. */
  readonly openMore: string;
  readonly resolved: ReadonlyArray<ListedIncident>;
  /**
   * "2 incidents · 02:31 to 04:12", or `null` when none is resolved. Without
   * the times when the message lists none of them.
   */
  readonly resolvedLine: string | null;
  /** The same for `resolved`. */
  readonly resolvedMore: string;
}

/**
 * What a message about missed incidents draws. `null` for any other message,
 * and for one whose computer sent no list.
 */
export function missedIncidentsOf(
  message: ChatMessage,
): MissedIncidents | null {
  const event = message.externalMessage?.event;
  if (event?.incidents === undefined || event.batch === null) return null;
  const { incidents, batch } = event;
  const listed = incidents.toSorted((a, b) => a.at - b.at);
  const open = listed.filter(({ state }) => !state.resolved);
  const resolved = listed.filter(({ state }) => state.resolved);
  // `batch.open` and the list are from when the bot was told, the open ones
  // listed first. So what a listed one does later says nothing about the ones
  // left out. Where nobody said how those stood, none is called resolved.
  const unlisted = Math.max(0, batch.count - listed.length);
  const openUnlisted = Math.min(
    unlisted,
    Math.max(0, (batch.open ?? batch.count) - listed.length),
  );
  const resolvedUnlisted = unlisted - openUnlisted;
  return {
    open: open.slice(0, SHOWN_INCIDENTS),
    openMore: moreIncidents(
      open.slice(SHOWN_INCIDENTS).map(({ at }) => at),
      openUnlisted,
    ),
    resolved,
    resolvedLine: resolvedWords(
      resolved.map(({ at }) => at),
      resolvedUnlisted,
    ),
    resolvedMore: moreIncidents([], resolvedUnlisted),
  };
}

/** Whether `missed` draws a card of open incidents, over the resolved ones' line. */
export function hasOpenCard({ open, openMore }: MissedIncidents): boolean {
  return open.length > 0 || openMore !== "";
}

function resolvedWords(
  times: ReadonlyArray<number>,
  untimed: number,
): string | null {
  const count = times.length + untimed;
  if (count === 0) return null;
  return times.length === 0
    ? incidentCount(count)
    : `${incidentCount(count)} · ${incidentSpan(times)}`;
}
