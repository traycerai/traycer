import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { samePeriod } from "../../chat/time";

/** One message as the list draws it. */
export interface Said {
  readonly key: string;
  readonly author: string;
  readonly text: string;
  readonly at: number;
  /** The receiver's id for it, which a line in a chat names. */
  readonly messageId: string | null;
  /** The day and time stand above it. */
  readonly dated: boolean;
  /** The first of its author's run, which carries their face and name. */
  readonly opens: boolean;
  readonly closes: boolean;
}

/** `previous` rows are kept where they are the same, so the list skips them. */
export function saidRows(
  events: readonly CommGraphEvent[],
  previous: readonly Said[],
): readonly Said[] {
  const held = new Map(previous.map((row) => [row.key, row]));
  const said = events.filter(
    ({ senderAgentId, messageText }) =>
      senderAgentId !== null && (messageText ?? "").trim() !== "",
  );
  const rows = said.map((event, index): Said => {
    const before = said[index - 1];
    const next = said[index + 1];
    const dated =
      before === undefined || !samePeriod(before.timestamp, event.timestamp);
    const row: Said = {
      key: event.eventId ?? `${event.hostId}:${event.id}`,
      author: event.senderAgentId ?? "",
      text: event.messageText ?? "",
      at: event.timestamp,
      messageId: event.originRefId,
      dated,
      opens: dated || before.senderAgentId !== event.senderAgentId,
      closes:
        next === undefined ||
        next.senderAgentId !== event.senderAgentId ||
        !samePeriod(event.timestamp, next.timestamp),
    };
    const old = held.get(row.key);
    return old?.dated === row.dated &&
      old.opens === row.opens &&
      old.closes === row.closes
      ? old
      : row;
  });
  return rows.length === previous.length &&
    rows.every((row, index) => row === previous[index])
    ? previous
    : rows;
}
