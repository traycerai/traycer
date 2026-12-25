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
  /** "2 incidents · 02:31 to 04:12", or `null` when none is resolved. */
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
  // The open ones are listed first. So the ones left out are open where no
  // resolved one is listed, and resolved where one is.
  const unlisted = Math.max(0, batch.count - listed.length);
  const openUnlisted = resolved.length === 0 ? unlisted : 0;
  const resolvedUnlisted = unlisted - openUnlisted;
  return {
    open: open.slice(0, SHOWN_INCIDENTS),
    openMore: moreIncidents(
      open.slice(SHOWN_INCIDENTS).map(({ at }) => at),
      openUnlisted,
    ),
    resolved,
    resolvedLine:
      resolved.length === 0
        ? null
        : `${incidentCount(resolved.length + resolvedUnlisted)} · ${incidentSpan(resolved.map(({ at }) => at))}`,
    resolvedMore: moreIncidents([], resolvedUnlisted),
  };
}
