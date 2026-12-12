import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import { courierSegmentTime } from "@/components/courier/courier-transcript-projection";
import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";
import type { CourierUnseen } from "@/components/courier/use-courier-chat";
import { hasRenderableMessageTime } from "@/lib/relative-time";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

/**
 * How a bot's chat groups its conversation, read by the rows it marks. Every
 * map and set is keyed by what a row already holds (its list key, its message
 * id, its segment ids), so a row reads its marks without the row model
 * carrying them.
 *
 * A run is consecutive messages of one side on one local day. Every bubble,
 * the bot's and the person's, carries its own time; a run that ends on a card
 * rather than a bubble shows its time under that card.
 */
export interface CourierThreadMarks {
  /** List key of each message's first item that opens a day, with its label. */
  readonly dayBefore: ReadonlyMap<string, string>;
  /** Each bot bubble's time, by {@link courierSegmentKey}. */
  readonly botBubbleTime: ReadonlyMap<string, CourierBubbleTime>;
  /** Each of the person's bubbles' time, by message id. */
  readonly personBubbleTime: ReadonlyMap<string, CourierBubbleTime>;
  /** List key of the item each run ends on. */
  readonly runEnd: ReadonlySet<string>;
  /**
   * Of those, a run that ends on a card rather than a bubble, with its time
   * under that card. A run that ends on the running turn has none until it
   * ends.
   */
  readonly cardRunTime: ReadonlyMap<string, string>;
  /**
   * List key of the bot turn holding the first bubble the person had not
   * seen, which the New divider stands above; `null` for none.
   */
  readonly unreadFrom: string | null;
}

/** What the marks read beside the rows. */
export interface CourierMarksContext {
  /** Today's midnight, which the day labels count from. */
  readonly now: number;
  /** The bubbles the person had not seen; `null` marks none. */
  readonly unseen: CourierUnseen | null;
  /** The bot turns whose pull request cards are drawn after the turn. */
  readonly endCards: ReadonlySet<string>;
  /** When the greeting drawn above the first message was sent; `null` for none. */
  readonly greetedAt: number | null;
}

/** When a bubble was sent, and the clock label it shows. */
export interface CourierBubbleTime {
  readonly at: number;
  readonly label: string;
}

type Side = "you" | "bot";

interface OpenRun {
  readonly side: Side;
  /** List key of the run's last item so far. */
  anchor: string;
  time: number;
  running: boolean;
  /** The message whose later items move the anchor. */
  messageId: string;
  /** Whether the bot's run ends on a bubble, which shows its own time. */
  endsOnBubble: boolean;
  /** Whether it ends on a request or its outcome, which shows its own time. */
  endsOnRequest: boolean;
}

interface MutableMarks {
  readonly dayBefore: Map<string, string>;
  readonly botBubbleTime: Map<string, CourierBubbleTime>;
  readonly personBubbleTime: Map<string, CourierBubbleTime>;
  readonly runEnd: Set<string>;
  readonly cardRunTime: Map<string, string>;
  unreadFrom: string | null;
}

export function courierSegmentKey(
  messageId: string,
  segmentId: string,
): string {
  return `${messageId}:${segmentId}`;
}

/**
 * The items a bot's turn draws with a time of their own: a request the
 * agent raised, in its shell's header or its outcome line. An interview, an
 * approval that raised no request and an unchecked-command line carry no
 * time, so the run keeps its own.
 */
function isRequestItem(segment: MessageSegment): boolean {
  switch (segment.kind) {
    case "tool":
    case "file_change":
    case "approval":
      return segment.request !== undefined;
    default:
      return false;
  }
}

/** The text blocks a bot's turn draws as bubbles. */
function isBubble(segment: MessageSegment): boolean {
  return segment.kind === "text" && segment.browserSession === undefined;
}

/**
 * The person's messages drawn as bubbles: their own, and the one carrying
 * their answer to a request, but not a Slack message, whose card shows its
 * own time, nor one another agent sent.
 */
function isPersonBubble(message: ChatMessage): boolean {
  return (
    message.role === "user" &&
    message.slackMessage === undefined &&
    (message.agentSenderInfo === null ||
      requestIdOfAnswerMessage(message.id) !== null)
  );
}

/**
 * The time a person bubble shows: an external message's vendor time, else
 * its row time. The row time alone orders it and moves the floor.
 */
function personBubbleTime(message: ChatMessage): number {
  return message.externalMessage?.occurredAt ?? rowTime(message);
}

/** Writes a bubble's time, unless the instant names none. */
function placeTime(
  times: Map<string, CourierBubbleTime>,
  key: string,
  at: number,
): void {
  if (!hasRenderableMessageTime(at)) return;
  times.set(key, { at, label: courierClockLabel(at) });
}

function closeRun(run: OpenRun | null, marks: MutableMarks): void {
  if (run === null) return;
  marks.runEnd.add(run.anchor);
  // The person's runs end on their own bubbles or cards with their own times.
  if (run.side === "you" || run.endsOnBubble) return;
  if (run.running || run.endsOnRequest || !Number.isFinite(run.time)) return;
  marks.cardRunTime.set(run.anchor, courierClockLabel(run.time));
}

function localDayOf(at: number): number {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

function openRun(
  side: Side,
  anchor: string,
  at: number,
  messageId: string,
): OpenRun {
  return {
    side,
    anchor,
    time: at,
    running: false,
    messageId,
    endsOnBubble: false,
    endsOnRequest: false,
  };
}

/** The open run and the latest time shown so far, in render order. */
interface Walk {
  run: OpenRun | null;
  floor: number;
  /** The bubbles the person had not seen; `null` marks none. */
  readonly unseen: CourierUnseen | null;
  /** The bot turns that end on pull request cards drawn after them. */
  readonly endCards: ReadonlySet<string>;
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
 * Walks one bot turn's segments in order, in the bot's run. Each shown message
 * is its own send, so each bubble takes its own time.
 */
function walkTurn(
  walk: Walk,
  rowKey: string,
  message: ChatMessage,
  marks: MutableMarks,
): void {
  walk.floor = later(rowTime(message), walk.floor);
  if (walk.run === null || walk.run.side !== "bot") {
    closeRun(walk.run, marks);
    walk.run = openRun("bot", rowKey, walk.floor, message.id);
  }
  const run = walk.run;
  for (const segment of message.segments) {
    const at = segmentTime(segment, walk.floor);
    walk.floor = at;
    run.time = at;
    run.endsOnBubble = isBubble(segment);
    run.endsOnRequest = isRequestItem(segment);
    if (isBubble(segment)) {
      placeTime(
        marks.botBubbleTime,
        courierSegmentKey(message.id, segment.id),
        at,
      );
      const unseen = walk.unseen;
      if (
        marks.unreadFrom === null &&
        unseen !== null &&
        at > unseen.after &&
        at <= unseen.upTo
      ) {
        marks.unreadFrom = rowKey;
      }
    }
  }
  if (walk.endCards.has(message.id)) {
    run.endsOnBubble = false;
    run.endsOnRequest = false;
  }
  run.messageId = message.id;
  run.running = message.runState !== null;
  run.anchor = rowKey;
}

/**
 * Runs and day separators over the rows as the list draws them, in render
 * order. A system row or a placeholder closes a run. A day separator compares
 * a message's day with the previous hydrated message's, so a placeholder does
 * not open a day. A long turn drawn as several items is one message: its
 * separator goes on its first item and its run's end on its last. A greeting
 * drawn above the first message already shows its day, so a first message on
 * that day opens none.
 */
export function courierThreadMarks(
  rows: ReadonlyArray<TranscriptListRow>,
  context: CourierMarksContext,
): CourierThreadMarks {
  const marks: MutableMarks = {
    dayBefore: new Map(),
    botBubbleTime: new Map(),
    personBubbleTime: new Map(),
    runEnd: new Set(),
    cardRunTime: new Map(),
    unreadFrom: null,
  };
  const walk: Walk = {
    run: null,
    floor: Number.NEGATIVE_INFINITY,
    unseen: context.unseen,
    endCards: context.endCards,
  };
  const now = context.now;
  let previousMessageId: string | null = null;
  let previousDay: number | null =
    context.greetedAt === null ? null : localDayOf(context.greetedAt);

  for (const row of rows) {
    if (row.kind !== "hydrated") {
      closeRun(walk.run, marks);
      walk.run = null;
      previousMessageId = null;
      continue;
    }
    const message = row.model;
    if (message.id === previousMessageId) {
      // A later part of the message the previous item started.
      if (walk.run?.messageId === message.id) walk.run.anchor = row.key;
      continue;
    }
    previousMessageId = message.id;
    const first = firstItemTime(message, walk.floor);
    const day = Number.isFinite(first) ? localDayOf(first) : null;
    if (day !== null && day !== previousDay) {
      marks.dayBefore.set(row.key, courierDayLabel(first, now));
      previousDay = day;
      closeRun(walk.run, marks);
      walk.run = null;
    }

    if (message.role === "assistant") {
      walkTurn(walk, row.key, message, marks);
      continue;
    }
    const at = rowTime(message);
    walk.floor = later(at, walk.floor);
    if (message.role !== "user") {
      closeRun(walk.run, marks);
      walk.run = null;
      continue;
    }
    if (walk.run === null || walk.run.side !== "you") {
      closeRun(walk.run, marks);
      walk.run = openRun("you", row.key, at, message.id);
    }
    const run = walk.run;
    run.anchor = row.key;
    run.messageId = message.id;
    if (isPersonBubble(message)) {
      placeTime(marks.personBubbleTime, message.id, personBubbleTime(message));
    }
  }
  closeRun(walk.run, marks);
  return marks;
}
