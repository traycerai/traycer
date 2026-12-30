import { segmentKey } from "@/stores/chats/segment-block-ids";
import {
  isReplyBubble,
  isUnreadReply,
} from "@traycer/protocol/persistence/chat-transcript/reply-bubble";
import { personReactionOfRow } from "@/lib/chat/person-reaction-rows";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import { requestStampOf } from "@/components/chat/segments/request-answer-links";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import {
  courierDayOpened,
  courierItemTime,
  courierLineOpensRun,
  courierLocalDay,
  courierReplyTime,
  courierRowTime,
  laterTime,
  type CourierDayWalk,
} from "@/components/courier/courier-transcript-projection";
import {
  drawsExternalEvent,
  isExternalNoteLine,
} from "@/components/chat/external-sender-label";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import { isCourierLine, isLinesOnly } from "@/components/courier/courier-lines";
import {
  courierDayClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";
import type { CourierUnseen } from "@/components/courier/use-courier-chat";
import { hasRenderableMessageTime } from "@/lib/relative-time";
import { assistantTurnPartSegments } from "@/stores/chats/assistant-turn-parts";
import type {
  BotSend,
  TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import { shallow } from "zustand/shallow";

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
 * In a team environment's chat where another person wrote too, each person's
 * messages are their own run, and every run of the bot or of another person
 * opens with that author's face.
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
   * Whether the chat is a team environment's and another person wrote in it: a
   * member other than the viewer, or someone in Slack. Only then, or in a
   * conversation between two chats, does a run show who wrote it.
   */
  readonly group: boolean;
  /**
   * Whether the bot's runs show its face: in a group chat, except a person's
   * own one, where only a connected service brought another person's message.
   */
  readonly botFace: boolean;
  /** List key of the item each run of the bot or of another person opens on. */
  readonly authorStart: ReadonlySet<string>;
  /**
   * List key of each message another person wrote, in a group chat, with
   * their member id: `null` for someone the chat cannot name, a Slack author
   * with no linked member, or a member who answered one of the bot's requests
   * whose record does not say which.
   */
  readonly otherPersonRows: ReadonlyMap<string, string | null>;
  /**
   * Of those, a run that ends on a card rather than a bubble, with its time
   * under that card. A run that ends on the running turn has none until it
   * ends.
   */
  readonly cardRunTime: ReadonlyMap<string, CourierBubbleTime>;
  /**
   * List key of the bot turn holding the first bubble the person had not
   * seen, which the New divider stands above; `null` for none.
   */
  readonly unreadFrom: string | null;
  /** That first bubble itself, which keeps its name wherever it is drawn. */
  readonly unreadReply: BotSend | null;
  /** How many bubbles the person had not seen, of those in rows that are
   *  loaded. */
  readonly unreadCount: number;
  /**
   * An unloaded row may hold a later send even when a row below it is
   * already seen. The loaded count then gives only a lower bound.
   */
  readonly unreadMore: boolean;
}

/**
 * One check per mark, so a mark added to {@link CourierThreadMarks} fails the
 * build here until it is compared: a missed one would freeze what it draws.
 */
const MARK_UNCHANGED: {
  readonly [K in keyof CourierThreadMarks]: (
    a: CourierThreadMarks,
    b: CourierThreadMarks,
  ) => boolean;
} = {
  dayBefore: (a, b) => shallow(a.dayBefore, b.dayBefore),
  botBubbleTime: (a, b) => sameBubbleTimes(a.botBubbleTime, b.botBubbleTime),
  personBubbleTime: (a, b) =>
    sameBubbleTimes(a.personBubbleTime, b.personBubbleTime),
  afterRunEnd: (a, b) => shallow(a.afterRunEnd, b.afterRunEnd),
  group: (a, b) => a.group === b.group,
  botFace: (a, b) => a.botFace === b.botFace,
  authorStart: (a, b) => shallow(a.authorStart, b.authorStart),
  otherPersonRows: (a, b) => shallow(a.otherPersonRows, b.otherPersonRows),
  cardRunTime: (a, b) => sameBubbleTimes(a.cardRunTime, b.cardRunTime),
  unreadFrom: (a, b) => a.unreadFrom === b.unreadFrom,
  unreadReply: (a, b) => shallow(a.unreadReply, b.unreadReply),
  unreadCount: (a, b) => a.unreadCount === b.unreadCount,
  unreadMore: (a, b) => a.unreadMore === b.unreadMore,
};

const MARK_CHECKS = Object.values(MARK_UNCHANGED);

/** Whether two builds of the marks draw the same conversation. */
export function sameCourierThreadMarks(
  a: CourierThreadMarks,
  b: CourierThreadMarks,
): boolean {
  return MARK_CHECKS.every((unchanged) => unchanged(a, b));
}

function sameBubbleTimes(
  a: ReadonlyMap<string, CourierBubbleTime>,
  b: ReadonlyMap<string, CourierBubbleTime>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, time] of a) {
    const other = b.get(key);
    if (other?.at !== time.at || other.label !== time.label) return false;
  }
  return true;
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
   * Whether a team environment owns the chat. A personal fork keeps the
   * members' messages it copied, without showing them as a group.
   */
  readonly teamChat: boolean;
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
  readonly cardRunTime: Map<string, CourierBubbleTime>;
  readonly group: boolean;
  readonly botFace: boolean;
  readonly authorStart: Set<string>;
  readonly otherPersonRows: Map<string, string | null>;
  unreadFrom: string | null;
  unreadReply: BotSend | null;
  unreadCount: number;
  /** Even a later, seen row cannot rule out a send in a gap. */
  unreadMore: boolean;
}

export function courierSegmentKey(
  messageId: string,
  segmentId: string,
): string {
  return `${messageId}:${segmentId}`;
}

/**
 * The items a bot's turn draws with a time of their own: a request the
 * agent raised, in its shell's header or its outcome line, and a failed turn,
 * beside its name. An interview, an
 * approval that raised no request and an unchecked-command line carry no
 * time, so the run keeps its own.
 */
function isRequestItem(segment: MessageSegment): boolean {
  switch (segment.kind) {
    case "tool":
    case "file_change":
    case "approval":
      return segment.request !== undefined;
    case "error":
      return true;
    default:
      return false;
  }
}

/**
 * Whether `segment` has no time of its own: a line, or routing's notice that
 * its error's card says, whichever of the two the host wrote last.
 */
function endsNoRun(segment: MessageSegment, row: ChatMessage): boolean {
  return (
    isCourierLine(segment) || segmentKey(segment) === row.routingSettledNoticeId
  );
}

/** Whether the row is a post's line alone, with no bubble to hold a time. */
export function isBarePost(segment: MessageSegment): boolean {
  return (
    segment.kind === "text" &&
    segment.connectorPost !== undefined &&
    segment.markdown.length === 0 &&
    segment.connectorPost.files.length === 0
  );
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
  return message.externalMessage?.occurredAt ?? courierRowTime(message);
}

/** Writes a bubble's time, unless the instant names none. */
function placeTime(
  times: Map<string, CourierBubbleTime>,
  key: string,
  at: number,
  now: number,
): void {
  if (!hasRenderableMessageTime(at)) return;
  times.set(key, { at, label: courierDayClockLabel(at, now) });
}

/** The list key of the row drawn right after each of `keys`, in render order. */
function rowsAfter(
  rows: ReadonlyArray<TranscriptListRow>,
  keys: ReadonlySet<string>,
): ReadonlySet<string> {
  const after = new Set<string>();
  const first = rows.at(0);
  if (first?.kind === "hydrated" && first.heldStart?.afterRunEnd)
    after.add(first.key);
  for (let at = 1; at < rows.length; at += 1) {
    if (keys.has(rows[at - 1].key)) after.add(rows[at].key);
  }
  return after;
}

function closeRun(run: OpenRun | null, marks: MutableMarks, now: number): void {
  if (run === null) return;
  marks.runEnd.add(run.anchor);
  // A person's runs end on their own bubbles or cards with their own times.
  if (!isBotSide(run.side) || run.endsOnBubble) return;
  if (run.running || run.endsOnRequest || !hasRenderableMessageTime(run.time))
    return;
  marks.cardRunTime.set(run.anchor, {
    at: run.time,
    label: courierDayClockLabel(run.time, now),
  });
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

/** The open run and where the rows are read to, in render order. */
interface Walk {
  run: OpenRun | null;
  readonly now: number;
  readonly days: CourierDayWalk;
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
 * message and a trigger's event are no person's.
 */
function personSide(message: ChatMessage, authorship: Authorship): Side {
  const requestId = requestIdOfAnswerMessage(message.id);
  if (requestId !== null) return answerSide(requestId, authorship);
  if (message.agentSenderInfo !== null) return "you";
  if (drawsExternalEvent(message)) return "you";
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

/** Who gave the answer to request `requestId` the host delivered. */
function answerSide(requestId: string, authorship: Authorship): Side {
  const settlement = authorship.settlements.get(requestId);
  const answerer =
    settlement === undefined ? null : otherAnswererOf(settlement, authorship);
  return answerer === null ? "you" : `member:${answerer}`;
}

/**
 * The member id of whoever settled a request, when that is someone other than
 * the viewer: empty for a member the chat cannot name, and `null` where the
 * answer reads as the viewer's.
 *
 * A record without the account id names only a role, so the answer is another
 * person's only where the viewer's own role rules the viewer out. A chat on a
 * team's computer belongs to the environment (`env_`), where each member
 * answers as the owner, so that role rules no viewer out.
 */
export function otherAnswererOf(
  settlement: Pick<ChatRequestSettlement, "by" | "byUserId">,
  people: {
    readonly viewerUserId: string | null;
    readonly ownerUserId: string | null;
  },
): string | null {
  const { by, byUserId } = settlement;
  const { viewerUserId, ownerUserId } = people;
  if (viewerUserId === null) return null;
  if (byUserId !== undefined) {
    return byUserId === viewerUserId ? null : byUserId;
  }
  if (ownerUserId === null) return null;
  if (ownerUserId.startsWith("env_")) return null;
  if (by === "owner" && ownerUserId !== viewerUserId) return ownerUserId;
  return by === "member" && ownerUserId === viewerUserId ? "" : null;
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

const activityWriters = new WeakMap<object, boolean>();

/**
 * Whether a row the list holds is another person's message, or the divider of
 * a fold that holds one. A line saying what happened in a place outside is
 * nobody's.
 */
function holdsOtherPersonMessage(
  row: TranscriptListRow,
  authorship: Authorship,
  teamChat: boolean,
): boolean {
  if (row.kind !== "hydrated") return false;
  if (row.activity?.content.kind === "head") {
    const { line } = row.activity;
    const known = activityWriters.get(line);
    if (known !== undefined) return known;
    const written = line.conversations.some((group) =>
      group.parts.some(
        ({ arrival }) =>
          arrival?.category === "message" || arrival?.category === "comment",
      ),
    );
    activityWriters.set(line, written);
    return written;
  }
  if (row.model.role !== "user") return false;
  // A fork can carry its source's members. A message from a connected service
  // still has an outside author, even on a personal computer.
  if (!teamChat && row.model.externalMessage === undefined) return false;
  return (
    !isExternalNoteLine(row.model) &&
    row.model.externalMessage?.webhook === undefined &&
    personSide(row.model, authorship) !== "you"
  );
}

/**
 * Walks one bot turn's segments in order, in the bot's run, from `floor`, the
 * latest time shown before it. Each shown message is its own send, so each
 * bubble takes its own time. Only the `drawn` ones are marked, `null` for all:
 * folds take others elsewhere.
 */
function walkTurn(
  walk: Walk,
  row: {
    readonly key: string;
    readonly message: ChatMessage;
    readonly drawn: ReadonlySet<MessageSegment> | null;
    readonly floor: number;
  },
  marks: MutableMarks,
): void {
  const { key: rowKey, message, drawn } = row;
  let floor = laterTime(courierRowTime(message), row.floor);
  // A turn drawn as nothing but lines naming the chats the bot messaged or
  // the documents it changed stands between runs as a day does: it opens
  // none and shows no face.
  if (isLinesOnly(message.segments)) {
    closeRun(walk.run, marks, walk.now);
    walk.run = null;
    return;
  }
  const author = walk.authors?.get(message.id) ?? null;
  const side: Side = author === null ? "bot" : `bot:${author}`;
  if (
    walk.run === null ||
    walk.run.side !== side ||
    author !== null ||
    opensOnRunBreak(message)
  ) {
    closeRun(walk.run, marks, walk.now);
    walk.run = openRun(side, rowKey, floor, message.id);
    if (marks.botFace) marks.authorStart.add(rowKey);
  }
  const run = walk.run;
  for (const segment of message.segments) {
    if (endsNoRun(segment, message)) continue;
    const at = courierItemTime(segment, floor);
    floor = at;
    if (drawn?.has(segment) === false) continue;
    run.time = at;
    run.endsOnRequest = isRequestItem(segment);
    const sentAt = courierReplyTime(segment, message);
    if (sentAt !== null)
      markUnread(
        walk.unseen,
        { rowKey, send: { blockId: segment.id, at: sentAt, rowKey } },
        marks,
      );
    if (!isReplyBubble(segment)) {
      run.endsOnBubble = false;
      continue;
    }
    run.endsOnBubble = !isBarePost(segment);
    placeTime(
      marks.botBubbleTime,
      courierSegmentKey(message.id, segment.id),
      at,
      walk.now,
    );
  }
  run.messageId = message.id;
  run.running = message.runState !== null;
  run.anchor = rowKey;
}

/** Counts a bubble of the bot's, drawn in or folded into the row `rowKey` names. */
function markUnread(
  unseen: CourierUnseen | null,
  { rowKey, send }: { readonly rowKey: string; readonly send: BotSend },
  marks: MutableMarks,
): void {
  if (isUnreadReply(unseen, send.at)) {
    marks.unreadFrom ??= rowKey;
    marks.unreadReply ??= send;
    marks.unreadCount += 1;
  }
}

/**
 * Whether a turn opens with a line that took in a row standing between runs
 * (`courierLineOpensRun`): the run before it ends there, as it did at that
 * row.
 */
function opensOnRunBreak(message: ChatMessage): boolean {
  const first = message.segments.at(0);
  return first !== undefined && courierLineOpensRun(first);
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
    closeRun(walk.run, marks, walk.now);
    walk.run = openRun(row.side, row.key, row.at, row.messageId);
    if (row.side !== "you") marks.authorStart.add(row.key);
  }
  walk.run.anchor = row.key;
  walk.run.messageId = row.messageId;
}

/**
 * Whether the rows are drawn as a group chat: a conversation between two
 * chats, or a team environment's chat with another person's message, here or
 * shown before.
 */
function isGroupChat(
  rows: ReadonlyArray<TranscriptListRow>,
  context: CourierMarksContext,
  authorship: Authorship,
): boolean {
  return (
    context.authors !== null ||
    (context.teamChat && context.group) ||
    rows.some((row) =>
      holdsOtherPersonMessage(row, authorship, context.teamChat),
    )
  );
}

type HydratedRow = Extract<TranscriptListRow, { readonly kind: "hydrated" }>;

function endRun(walk: Walk, marks: MutableMarks): void {
  closeRun(walk.run, marks, walk.now);
  walk.run = null;
}

function atActivityLine(
  walk: Walk,
  row: HydratedRow,
  marks: MutableMarks,
): boolean {
  const item = row.activity;
  if (!item || item.content.kind === "thread") return false;
  endRun(walk, marks);
  if (item.content.kind === "head")
    for (const send of item.content.sends)
      markUnread(walk.unseen, { rowKey: row.key, send }, marks);
  return true;
}

function endsActivity(
  row: HydratedRow,
  next: TranscriptListRow | undefined,
): boolean {
  return (
    row.activity !== undefined &&
    (next?.kind !== "hydrated" || next.activity?.line !== row.activity.line)
  );
}

/**
 * What the items of `first`'s message draw from `rows[index]`, where it stands,
 * to the next other item or the end of a fold; `null` for a row drawn whole.
 */
function drawnSegments(
  first: HydratedRow,
  rows: ReadonlyArray<TranscriptListRow>,
  index: number,
): ReadonlySet<MessageSegment> | null {
  if (first.part === null) return null;
  const drawn = new Set<MessageSegment>();
  for (let at = index; at < rows.length; at += 1) {
    const row = rows[at];
    if (row.kind !== "hydrated" || row.model.id !== first.model.id) break;
    for (const segment of assistantTurnPartSegments(
      row.model.segments,
      row.part,
    )) {
      drawn.add(segment);
    }
    if (endsActivity(row, rows[at + 1])) break;
  }
  return drawn;
}

function walkMessage(
  walk: Walk,
  input: {
    readonly row: HydratedRow;
    readonly drawn: ReadonlySet<MessageSegment> | null;
    readonly floor: number;
    readonly authorship: Authorship;
  },
  marks: MutableMarks,
): void {
  const { row, drawn, floor, authorship } = input;
  const message = row.model;
  if (message.role === "assistant") {
    walkTurn(walk, { key: row.key, message, drawn, floor }, marks);
    return;
  }
  // A line naming the chats that wrote to the bot, or what happened in a
  // place outside, stands between runs as a day does: no time, no face, no
  // bubble.
  if (courierExchangeOf(message) !== null || isExternalNoteLine(message)) {
    endRun(walk, marks);
    return;
  }
  const at = courierRowTime(message);
  if (message.role !== "user") {
    endRun(walk, marks);
    marks.runEnd.add(row.key);
    return;
  }
  if (message.externalMessage?.webhook !== undefined) {
    endRun(walk, marks);
    return;
  }
  const side = marks.group ? personSide(message, authorship) : "you";
  walkPersonRow(walk, { key: row.key, at, messageId: message.id, side }, marks);
  if (isPersonBubble(message)) {
    placeTime(
      marks.personBubbleTime,
      message.id,
      personBubbleTime(message),
      walk.now,
    );
  }
}

// Keep the break, but let the label age and advance the day walk even
// when the first row continues the day of a message outside the picture.
function dayAbove(days: CourierDayWalk, row: HydratedRow, index: number) {
  const edge = index === 0 ? row.heldStart : undefined;
  if (edge?.opensDay) days.day = null;
  const opened = courierDayOpened(days, row.model);
  return edge?.opensDay === false ? null : opened;
}

/**
 * Runs and day separators over the rows as the list draws them, in render
 * order. A system row or a placeholder closes a run, and a system row is a run
 * of its own, so the row after it stands apart. A day separator compares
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
  const group = isGroupChat(rows, context, authorship);
  const marks: MutableMarks = {
    dayBefore: new Map(),
    botBubbleTime: new Map(),
    personBubbleTime: new Map(),
    runEnd: new Set(),
    cardRunTime: new Map(),
    group,
    botFace: group && (context.authors !== null || context.teamChat),
    authorStart: new Set(),
    otherPersonRows: new Map(),
    unreadFrom: null,
    unreadReply: null,
    unreadCount: 0,
    unreadMore: false,
  };
  const walk: Walk = {
    run: null,
    now: context.now,
    days: {
      floor: Number.NEGATIVE_INFINITY,
      day:
        context.greetedAt === null ? null : courierLocalDay(context.greetedAt),
    },
    unseen: context.unseen,
    authors: context.authors,
  };
  const now = context.now;
  let previousMessage: ChatMessage | null = null;
  let afterFold = false;

  for (const [index, row] of rows.entries()) {
    if (afterFold) {
      endRun(walk, marks);
      previousMessage = null;
    }
    afterFold = row.kind === "hydrated" && endsActivity(row, rows[index + 1]);
    if (row.kind !== "hydrated") {
      endRun(walk, marks);
      previousMessage = null;
      marks.unreadMore = true;
      continue;
    }
    const message = row.model;
    if (
      message === previousMessage ||
      (message.id === previousMessage?.id && row.part !== null)
    ) {
      // Long-turn parts share their full model. Activity pieces instead
      // carry only the segments they draw, even with the same message id.
      if (walk.run?.messageId === message.id) walk.run.anchor = row.key;
      continue;
    }
    previousMessage = message;
    const floor = walk.days.floor;
    const opened = dayAbove(walk.days, row, index);
    if (opened !== null) {
      marks.dayBefore.set(row.key, courierDayLabel(opened, now));
      endRun(walk, marks);
    }
    if (atActivityLine(walk, row, marks)) continue;
    const drawn = drawnSegments(row, rows, index);
    walkMessage(walk, { row, drawn, floor, authorship }, marks);
  }
  closeRun(walk.run, marks, walk.now);
  return {
    dayBefore: marks.dayBefore,
    botBubbleTime: marks.botBubbleTime,
    personBubbleTime: marks.personBubbleTime,
    afterRunEnd: rowsAfter(rows, marks.runEnd),
    group: marks.group,
    botFace: marks.botFace,
    authorStart: marks.authorStart,
    otherPersonRows: marks.otherPersonRows,
    cardRunTime: marks.cardRunTime,
    unreadFrom: marks.unreadFrom,
    unreadReply: marks.unreadReply,
    unreadCount: marks.unreadCount,
    unreadMore: marks.unreadMore,
  };
}
