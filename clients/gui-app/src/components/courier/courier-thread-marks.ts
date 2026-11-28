import {
  courierSegmentTime,
  isCourierPersonSegment,
} from "@/components/courier/courier-transcript-projection";
import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

/**
 * How a bot's chat groups its conversation, read by the rows it marks. Every
 * map and set is keyed by what a row already holds (its list key, its message
 * id, its segment ids), so a row reads its marks without the row model
 * carrying them.
 */
export interface CourierThreadMarks {
  /** List key of each message's first item that opens a day, with its label. */
  readonly dayBefore: ReadonlyMap<string, string>;
  /** List key of the item a group ends on, with its stamp. */
  readonly groupEnd: ReadonlyMap<string, CourierGroupStamp>;
  /**
   * A group that ends inside a bot turn, before a line of the person's in the
   * same turn or after one: the segment it ends on, by
   * {@link courierSegmentKey}, with its stamp.
   */
  readonly segmentEnd: ReadonlyMap<string, CourierGroupStamp>;
}

/** The time under a group, on the group's side. */
export interface CourierGroupStamp {
  /**
   * The clock time, or `null` when the group ends on the running turn: the
   * typing bubble stands there and carries no time.
   */
  readonly time: string | null;
  /** Whether the group is the person's, drawn on the right. */
  readonly mine: boolean;
}

type Side = "you" | "bot";

/** Where a group's time goes: under a list item, or after a segment in a turn. */
interface StampAnchor {
  readonly kind: "row" | "segment";
  readonly key: string;
}

interface OpenGroup {
  readonly side: Side;
  anchor: StampAnchor;
  time: number;
  running: boolean;
  /** The message whose later items move the row anchor. */
  messageId: string;
}

interface MutableMarks {
  readonly dayBefore: Map<string, string>;
  readonly groupEnd: Map<string, CourierGroupStamp>;
  readonly segmentEnd: Map<string, CourierGroupStamp>;
}

export function courierSegmentKey(
  messageId: string,
  segmentId: string,
): string {
  return `${messageId}:${segmentId}`;
}

function segmentSide(segment: MessageSegment): Side {
  return segment.kind === "text" && isCourierPersonSegment(segment)
    ? "you"
    : "bot";
}

function closeGroup(group: OpenGroup | null, marks: MutableMarks): void {
  if (group === null) return;
  const time =
    group.running || !Number.isFinite(group.time)
      ? null
      : courierClockLabel(group.time);
  const stamp = { time, mine: group.side === "you" };
  if (group.anchor.kind === "row") marks.groupEnd.set(group.anchor.key, stamp);
  else marks.segmentEnd.set(group.anchor.key, stamp);
}

function localDayOf(at: number): number {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

function openGroup(
  side: Side,
  anchor: StampAnchor,
  at: number,
  messageId: string,
): OpenGroup {
  return { side, anchor, time: at, running: false, messageId };
}

/** The open group and the latest time shown so far, in render order. */
interface Walk {
  group: OpenGroup | null;
  floor: number;
}

function rowTime(message: ChatMessage): number {
  return message.sentAt ?? message.createdAt;
}

/** The later of two times, either of which may be missing. */
function later(a: number, b: number): number {
  if (!Number.isFinite(a)) return b;
  if (!Number.isFinite(b)) return a;
  return Math.max(a, b);
}

/**
 * When a segment of a bot turn was sent or decided, never earlier than what
 * the transcript shows before it: a segment the data gives no time takes the
 * time before it.
 */
function segmentTime(segment: MessageSegment, floor: number): number {
  return later(courierSegmentTime(segment) ?? floor, floor);
}

/** When a row's first item appears, for the day it opens. */
function firstItemTime(message: ChatMessage, floor: number): number {
  if (message.role !== "assistant") return rowTime(message);
  const start = later(rowTime(message), floor);
  const first = message.segments.at(0);
  return first === undefined ? start : segmentTime(first, start);
}

/**
 * Walks one bot turn's segments in order. Each shown message is its own send,
 * so a group takes the time of its last bubble. A line of the person's inside
 * the turn switches sides, so a group can end mid-turn; its time then goes
 * after the segment it ends on. The group still open when the turn ends takes
 * the turn's last list item as its anchor.
 */
function walkTurn(
  walk: Walk,
  rowKey: string,
  message: ChatMessage,
  marks: MutableMarks,
): void {
  const rowAnchor: StampAnchor = { kind: "row", key: rowKey };
  walk.floor = later(rowTime(message), walk.floor);
  let group = walk.group;
  for (const segment of message.segments) {
    const at = segmentTime(segment, walk.floor);
    walk.floor = at;
    const side = segmentSide(segment);
    if (group === null || group.side !== side) {
      closeGroup(group, marks);
      group = openGroup(side, rowAnchor, at, message.id);
    }
    group.time = at;
    group.anchor = {
      kind: "segment",
      key: courierSegmentKey(message.id, segment.id),
    };
  }
  // The typing bubble is the bot's and closes the turn.
  const endsOnBot = message.runState !== null || message.segments.length === 0;
  if (group === null || (endsOnBot && group.side !== "bot")) {
    closeGroup(group, marks);
    group = openGroup("bot", rowAnchor, walk.floor, message.id);
  }
  group.messageId = message.id;
  group.running = message.runState !== null && group.side === "bot";
  group.anchor = rowAnchor;
  walk.group = group;
}

/**
 * Groups and day separators over the rows as the list draws them, in
 * render order. A group is consecutive bubbles of one side on one local day;
 * a system row or a placeholder closes it. A day separator compares a
 * message's day with the previous hydrated message's, so a placeholder does
 * not open a day. A long turn drawn as several items is one message: its
 * separator goes on its first item and its time on its last.
 */
export function courierThreadMarks(
  rows: ReadonlyArray<TranscriptListRow>,
  now: number,
): CourierThreadMarks {
  const marks: MutableMarks = {
    dayBefore: new Map(),
    groupEnd: new Map(),
    segmentEnd: new Map(),
  };
  const walk: Walk = { group: null, floor: Number.NEGATIVE_INFINITY };
  let previousMessageId: string | null = null;
  let previousDay: number | null = null;

  for (const row of rows) {
    if (row.kind === "placeholder") {
      closeGroup(walk.group, marks);
      walk.group = null;
      previousMessageId = null;
      continue;
    }
    const message = row.model;
    if (message.id === previousMessageId) {
      // A later part of the message the previous item started.
      const group = walk.group;
      if (group?.messageId === message.id && group.anchor.kind === "row") {
        group.anchor = { kind: "row", key: row.key };
      }
      continue;
    }
    previousMessageId = message.id;
    const first = firstItemTime(message, walk.floor);
    const day = Number.isFinite(first) ? localDayOf(first) : null;
    if (day !== null && day !== previousDay) {
      marks.dayBefore.set(row.key, courierDayLabel(first, now));
      previousDay = day;
      closeGroup(walk.group, marks);
      walk.group = null;
    }

    if (message.role === "assistant") {
      walkTurn(walk, row.key, message, marks);
      continue;
    }
    const at = rowTime(message);
    walk.floor = later(at, walk.floor);
    if (message.role !== "user" || walk.group?.side !== "you") {
      closeGroup(walk.group, marks);
    }
    // A person's message extends their group: only its last message keeps
    // the time, so the open group is replaced, not closed.
    walk.group =
      message.role === "user"
        ? openGroup("you", { kind: "row", key: row.key }, at, message.id)
        : null;
  }
  closeGroup(walk.group, marks);
  return marks;
}
