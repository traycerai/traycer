import {
  endsSandboxGroup,
  isSandboxCreatedSegment,
  type SandboxCreatedSegment,
} from "@/components/chat/chat-activity-groups";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import { courierLocalDay } from "@/components/courier/courier-transcript-projection";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

/** The line the next sandbox joins, unless something ends it first. */
interface OpenSandboxLine {
  /** The row that draws the line. */
  readonly row: ChatMessage;
  readonly day: number;
  /** The newest sandbox on it, which the next one is put after. */
  readonly last: SandboxCreatedSegment;
}

/**
 * `rows` (projected) with the sandboxes a bot created between two messages in
 * one row, the one that created the first of them, so they draw as one line
 * however many turns made them. A message this view does not draw, from a
 * worker or from Traycer, starts a new row, and nothing on screen would say
 * why the line was cut there.
 *
 * What ends a line within a row ends it across rows ({@link endsSandboxGroup}),
 * and so does a person's message, a new local day, or a row `adjacent` says
 * is not loaded. A row left with nothing is not drawn.
 */
export function joinSandboxesAcrossRows(
  rows: ReadonlyArray<ChatMessage>,
  adjacent: (earlier: ChatMessage, later: ChatMessage) => boolean,
): ReadonlyArray<ChatMessage> {
  const joined = new Map<ChatMessage, ReadonlyArray<MessageSegment>>();
  const segmentsOf = (row: ChatMessage) => joined.get(row) ?? row.segments;
  let line: OpenSandboxLine | null = null;
  for (const [index, row] of rows.entries()) {
    if (line !== null && !adjacent(rows[index - 1], row)) line = null;
    if (row.role !== "assistant") {
      // What another bot or a thread sent this chat is a line, not a message.
      if (courierExchangeOf(row) === null) line = null;
      continue;
    }
    for (const segment of row.segments) {
      if (endsSandboxGroup(segment)) line = null;
      if (!isSandboxCreatedSegment(segment)) continue;
      const day = courierLocalDay(segment.startedAt);
      if (line === null || (line.row !== row && line.day !== day)) {
        line = { row, day, last: segment };
        continue;
      }
      if (line.row !== row) {
        const drawn = segmentsOf(line.row);
        const at = drawn.indexOf(line.last) + 1;
        joined.set(line.row, [
          ...drawn.slice(0, at),
          segment,
          ...drawn.slice(at),
        ]);
        joined.set(
          row,
          segmentsOf(row).filter((held) => held !== segment),
        );
      }
      line = { ...line, last: segment };
    }
  }
  if (joined.size === 0) return rows;
  return rows.flatMap((row) => {
    const segments = joined.get(row);
    if (segments === undefined) return [row];
    return segments.length === 0 ? [] : [rowWith(row, segments)];
  });
}

/** Each joined row by the row it copies, held while its segments are the same. */
const heldRows = new WeakMap<ChatMessage, ChatMessage>();

function rowWith(
  row: ChatMessage,
  segments: ReadonlyArray<MessageSegment>,
): ChatMessage {
  const held = heldRows.get(row);
  if (
    held !== undefined &&
    held.segments.length === segments.length &&
    held.segments.every((segment, index) => segment === segments[index])
  ) {
    return held;
  }
  const next = { ...row, segments };
  heldRows.set(row, next);
  return next;
}
