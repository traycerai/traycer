import { blockTargets } from "@/stores/chats/segment-block-ids";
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

/** A sandbox drawn on another row's line. */
export interface MovedSandbox {
  /** The row whose turn created it. */
  readonly fromRowId: string;
  /** The row that draws the line. */
  readonly toRowId: string;
}

export interface JoinedSandboxes {
  readonly rows: ReadonlyArray<ChatMessage>;
  /** By the block id of each sandbox that moved, in transcript order. */
  readonly moved: ReadonlyMap<string, MovedSandbox>;
}

export const NO_MOVED_SANDBOXES: ReadonlyMap<string, MovedSandbox> = new Map();
export const NO_SANDBOX_LINE_ENDS: ReadonlyMap<string, number> = new Map();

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
): JoinedSandboxes {
  const moved = new Map<string, MovedSandbox>();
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
        const move = { fromRowId: row.id, toRowId: line.row.id };
        for (const target of blockTargets(segment)) moved.set(target, move);
      }
      line = { ...line, last: segment };
    }
  }
  if (moved.size === 0) return { rows, moved: NO_MOVED_SANDBOXES };
  return {
    rows: rows.flatMap((row) => {
      const segments = joined.get(row);
      if (segments === undefined) return [row];
      return segments.length === 0 ? [] : [rowWith(row, segments)];
    }),
    moved,
  };
}

/**
 * The row that draws what `messageId` and `blockId` name: the one whose line
 * took the sandbox in, for a sandbox or for a row its sandboxes left empty.
 */
export function rowDrawing(
  moved: ReadonlyMap<string, MovedSandbox>,
  rows: ReadonlyArray<ChatMessage>,
  messageId: string,
  blockId: string | null,
): string {
  if (moved.size === 0) return messageId;
  const block = blockId === null ? undefined : moved.get(blockId);
  if (block !== undefined) return block.toRowId;
  if (rows.some((row) => row.id === messageId)) return messageId;
  for (const { fromRowId, toRowId } of moved.values()) {
    if (fromRowId === messageId) return toRowId;
  }
  return messageId;
}

/**
 * Where the last row each line took a sandbox from ends in the transcript, by
 * the row that draws the line.
 */
export function sandboxLineEnds(
  moved: ReadonlyMap<string, MovedSandbox>,
  ordinalOf: (rowId: string) => number | undefined,
): ReadonlyMap<string, number> {
  const ends = new Map<string, number>();
  for (const { fromRowId, toRowId } of moved.values()) {
    const ordinal = ordinalOf(fromRowId);
    if (ordinal === undefined) continue;
    ends.set(toRowId, Math.max(ends.get(toRowId) ?? 0, ordinal + 1));
  }
  return ends;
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
