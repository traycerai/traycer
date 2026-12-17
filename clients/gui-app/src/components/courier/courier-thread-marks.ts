import { personReactionOfRow } from "@/lib/chat/person-reaction-rows";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import { requestStampOf } from "@/components/chat/segments/request-answer-links";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import { courierSegmentTime } from "@/components/courier/courier-transcript-projection";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import { isCourierLine, isLinesOnly } from "@/components/courier/courier-lines";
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
 *
 * In a chat where another person wrote too, each person's messages are their
 * own run, and every run of the bot or of another person opens with that
 * author's face.
 */
export interface CourierThreadMarks {
  /** List key of each message's first item that opens a day, with its label. */
  readonly dayBefore: ReadonlyMap<string, string>;
  /** Each bot bubble's time, by {@link courierSegmentKey}. */
  readonly botBubbleTime: ReadonlyMap<string, CourierBubbleTime>;
  /** Each of the person's bubbles' time, by message id. */
  readonly personBubbleTime: ReadonlyMap<string, CourierBubbleTime>;
  /**
   * List key of the item drawn right after each run's end: the room that
   * sets a new run apart stands above it, so a run that grows changes
   * nothing already drawn.
   */
  readonly afterRunEnd: ReadonlySet<string>;
  /**
   * Whether another person wrote in the chat: a member other than the viewer,
   * or someone in Slack. Only then does a run show who wrote it.
   */
  readonly group: boolean;
  /** List key of the item each run of the bot or of another person opens on. */
  readonly authorStart: ReadonlySet<string>;
  /**
   * List key of each message another person wrote, in a group chat, with
   * their member id: `null` for someone the chat cannot name, a Slack author
   * with no linked member or a member who answered one of the bot's requests.
   */
  readonly otherPersonRows: ReadonlyMap<string, string | null>;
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
  /** When the greeting drawn above the first message was sent; `null` for none. */
  readonly greetedAt: number | null;
  /**
   * Whether this chat already showed another person's message, which may no
   * longer be among the rows the list holds.
   */
  readonly group: boolean;
  /** The signed-in person, whose messages from Slack are their own. */
  readonly viewerUserId: string | null;
  /** Who owns the chat, which tells whose answer a request's settlement is. */
  readonly ownerUserId: string | null;
  /**
   * For a conversation between two bots or threads, the chat that wrote each
   * bot row, by message id: every such message is a run of its own, opening
   * with its writer's face. `null` in a bot's own chat.
   */
  readonly authors: ReadonlyMap<string, string> | null;
}

/** When a bubble was sent, and the clock label it shows. */
export interface CourierBubbleTime {
  readonly at: number;
  readonly label: string;
}

/**
 * Whose run it is: the bot's (in a conversation between two chats, a bot's
 * by its chat id), the viewer's (an agent's message too), or another
 * person's, by their member or Slack id. A member the chat cannot name has
 * an empty id.
 */
type Side =
  | "you"
  | "bot"
  | `bot:${string}`
  | `member:${string}`
  | `slack:${string}`;

function isBotSide(side: Side): boolean {
  return side === "bot" || side.startsWith("bot:");
}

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
  /** List key of the item each run ends on. */
  readonly runEnd: Set<string>;
  readonly cardRunTime: Map<string, string>;
  readonly group: boolean;
  readonly authorStart: Set<string>;
  readonly otherPersonRows: Map<string, string | null>;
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
    personReactionOfRow(message) === null &&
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

/** The list key of the row drawn right after each of `keys`, in render order. */
function rowsAfter(
  rows: ReadonlyArray<TranscriptListRow>,
  keys: ReadonlySet<string>,
): ReadonlySet<string> {
  const after = new Set<string>();
  for (let at = 1; at < rows.length; at += 1) {
    if (keys.has(rows[at - 1].key)) after.add(rows[at].key);
  }
  return after;
}

function closeRun(run: OpenRun | null, marks: MutableMarks): void {
  if (run === null) return;
  marks.runEnd.add(run.anchor);
  // A person's runs end on their own bubbles or cards with their own times.
  if (!isBotSide(run.side) || run.endsOnBubble) return;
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
  readonly authors: ReadonlyMap<string, string> | null;
}

/** What tells who wrote a person's row, beside the row itself. */
interface Authorship {
  readonly viewerUserId: string | null;
  readonly ownerUserId: string | null;
  /** Each settled request the rows hold, by request id. */
  readonly settlements: ReadonlyMap<string, ChatRequestSettlement>;
}

/**
 * Who wrote a person's row: another person, by the member id the row names
 * only for someone other than the viewer, or by the Slack author, a member
 * when their Slack account is linked to one; else the viewer. An agent's
 * message is no person's.
 */
function personSide(message: ChatMessage, authorship: Authorship): Side {
  const requestId = requestIdOfAnswerMessage(message.id);
  if (requestId !== null) return answerSide(requestId, authorship);
  if (message.agentSenderInfo !== null) return "you";
  const slack = message.slackMessage;
  if (slack !== undefined) {
    const member = slack.author.traycerUserId;
    if (member === null) return `slack:${slack.author.slackUserId}`;
    return member === authorship.viewerUserId ? "you" : `member:${member}`;
  }
  return message.senderUserId === undefined
    ? "you"
    : `member:${message.senderUserId}`;
}

/**
 * Who gave the answer to request `requestId` the host delivered: the
 * settlement names only the answerer's role, so it is another person's only
 * where the viewer's own role rules the viewer out, the owner's when the
 * viewer is not the owner, a member's, unnamed, when the viewer is. Any other
 * answer is drawn as the viewer's, as before.
 */
function answerSide(requestId: string, authorship: Authorship): Side {
  const { viewerUserId, ownerUserId } = authorship;
  const by = authorship.settlements.get(requestId)?.by;
  if (ownerUserId === null || viewerUserId === null) return "you";
  if (by === "owner" && ownerUserId !== viewerUserId) {
    return `member:${ownerUserId}`;
  }
  if (by === "member" && ownerUserId === viewerUserId) return "member:";
  return "you";
}

/** The member id of another person's side, `null` for one with none. */
function sideMember(side: Side): string | null {
  if (!side.startsWith("member:")) return null;
  const member = side.slice("member:".length);
  return member.length === 0 ? null : member;
}

/**
 * Each settled request the rows hold, by request id. A long turn drawn as
 * several items shares one message, read once.
 */
function rowSettlements(
  rows: ReadonlyArray<TranscriptListRow>,
): ReadonlyMap<string, ChatRequestSettlement> {
  const settlements = new Map<string, ChatRequestSettlement>();
  const read = new Set<string>();
  for (const row of rows) {
    if (row.kind !== "hydrated" || row.model.role !== "assistant") continue;
    if (read.has(row.model.id)) continue;
    read.add(row.model.id);
    for (const segment of row.model.segments) {
      const stamp = requestStampOf(segment);
      if (stamp !== null && stamp.settlement !== null) {
        settlements.set(stamp.requestId, stamp.settlement);
      }
    }
  }
  return settlements;
}

/** Whether a row the list holds is another person's message. */
function isOtherPersonRow(
  row: TranscriptListRow,
  authorship: Authorship,
): boolean {
  return (
    row.kind === "hydrated" &&
    row.model.role === "user" &&
    personSide(row.model, authorship) !== "you"
  );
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

/**
 * When a row's first item appears, for the day it opens: a turn's first item
 * that is not a line (the chats it messaged, the documents it changed), which
 * is drawn under that item's day, else its first line.
 */
function firstItemTime(message: ChatMessage, floor: number): number {
  if (message.role !== "assistant") return rowTime(message);
  const start = later(rowTime(message), floor);
  const first =
    message.segments.find((segment) => !isCourierLine(segment)) ??
    message.segments.at(0);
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
  // A turn drawn as nothing but lines naming the chats the bot messaged or
  // the documents it changed stands between runs as a day does: it opens
  // none and shows no face.
  if (isLinesOnly(message.segments)) {
    closeRun(walk.run, marks);
    walk.run = null;
    return;
  }
  const author = walk.authors?.get(message.id) ?? null;
  const side: Side = author === null ? "bot" : `bot:${author}`;
  if (walk.run === null || walk.run.side !== side || author !== null) {
    closeRun(walk.run, marks);
    walk.run = openRun(side, rowKey, walk.floor, message.id);
    if (marks.group) marks.authorStart.add(rowKey);
  }
  const run = walk.run;
  for (const segment of message.segments) {
    // A line has no time and ends no run.
    if (isCourierLine(segment)) continue;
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
  run.messageId = message.id;
  run.running = message.runState !== null;
  run.anchor = rowKey;
}

/**
 * Places a person's message in its writer's run, opening one when the run
 * before it is someone else's; another person's run opens with their face.
 */
function walkPersonRow(
  walk: Walk,
  row: {
    readonly key: string;
    readonly at: number;
    readonly messageId: string;
    readonly side: Side;
  },
  marks: MutableMarks,
): void {
  if (row.side !== "you")
    marks.otherPersonRows.set(row.key, sideMember(row.side));
  if (walk.run === null || walk.run.side !== row.side) {
    closeRun(walk.run, marks);
    walk.run = openRun(row.side, row.key, row.at, row.messageId);
    if (row.side !== "you") marks.authorStart.add(row.key);
  }
  walk.run.anchor = row.key;
  walk.run.messageId = row.messageId;
}

/**
 * Whether the rows are drawn as a group chat: shown as one before, a
 * conversation between two chats, or with another person's message here.
 */
function isGroupChat(
  rows: ReadonlyArray<TranscriptListRow>,
  context: CourierMarksContext,
  authorship: Authorship,
): boolean {
  return (
    context.group ||
    context.authors !== null ||
    rows.some((row) => isOtherPersonRow(row, authorship))
  );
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
  const authorship: Authorship = {
    viewerUserId: context.viewerUserId,
    ownerUserId: context.ownerUserId,
    settlements: rowSettlements(rows),
  };
  const marks: MutableMarks = {
    dayBefore: new Map(),
    botBubbleTime: new Map(),
    personBubbleTime: new Map(),
    runEnd: new Set(),
    cardRunTime: new Map(),
    group: isGroupChat(rows, context, authorship),
    authorStart: new Set(),
    otherPersonRows: new Map(),
    unreadFrom: null,
  };
  const walk: Walk = {
    run: null,
    floor: Number.NEGATIVE_INFINITY,
    unseen: context.unseen,
    authors: context.authors,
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
    // A line naming the chats that wrote to the bot stands between runs as a
    // day does: no time, no face, no bubble.
    if (courierExchangeOf(message) !== null) {
      closeRun(walk.run, marks);
      walk.run = null;
      continue;
    }
    const at = rowTime(message);
    walk.floor = later(at, walk.floor);
    if (message.role !== "user") {
      closeRun(walk.run, marks);
      walk.run = null;
      continue;
    }
    const side = marks.group ? personSide(message, authorship) : "you";
    walkPersonRow(
      walk,
      { key: row.key, at, messageId: message.id, side },
      marks,
    );
    if (isPersonBubble(message)) {
      placeTime(marks.personBubbleTime, message.id, personBubbleTime(message));
    }
  }
  closeRun(walk.run, marks);
  return {
    dayBefore: marks.dayBefore,
    botBubbleTime: marks.botBubbleTime,
    personBubbleTime: marks.personBubbleTime,
    afterRunEnd: rowsAfter(rows, marks.runEnd),
    group: marks.group,
    authorStart: marks.authorStart,
    otherPersonRows: marks.otherPersonRows,
    cardRunTime: marks.cardRunTime,
    unreadFrom: marks.unreadFrom,
  };
}
