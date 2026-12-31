import { isReplyBubble } from "@traycer/protocol/persistence/chat-transcript/reply-bubble";
import { personMessageOf } from "@traycer/protocol/persistence/chat-transcript/person-message";
import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  ChatMessage,
  MessageSegment,
  TextSegment,
} from "@/stores/composer/chat-store";

/**
 * The messages from outside each turn holds, by the id of the turn's row: none
 * for a turn that holds anything else, or whose own messages are not loaded.
 * Word that a service's events ended is left out: it asks the bot for no work.
 */
export type OutsideTurnEvents = ReadonlyMap<string, ReadonlyArray<string>>;

export const NO_EVENTS: ReadonlyArray<string> = [];
const NO_TURN_EVENTS: OutsideTurnEvents = new Map();
const NO_TEXTS: ReadonlySet<TextSegment> = new Set();

/** `messages` are all of the chat's loaded rows, those a view leaves out too. */
export function outsideTurnEvents(
  messages: ReadonlyArray<ChatMessage>,
): OutsideTurnEvents {
  if (!messages.some((message) => message.outsideInputs !== undefined)) {
    return NO_TURN_EVENTS;
  }
  const events = new Map<string, ReadonlyArray<string>>();
  for (const message of messages) {
    const target = message.outsideInputs?.byRow.get(message.id)?.target;
    if (target !== undefined) events.set(message.id, [target]);
  }
  return events.size ? events : NO_TURN_EVENTS;
}

/**
 * Whether the bot is done with an outside message: its computer says so, or a
 * webhook request's turn ended by itself.
 */
export function isFinishedOutside(message: ChatMessage): boolean {
  return (
    message.externalMessage?.ended === true ||
    message.finishedInTurn !== undefined
  );
}

/** The id of the outside message a segment's own stamp names, `null` for none. */
export function stampedEvent(segment: MessageSegment): string | null {
  return eventStampOf(segment)?.messageId ?? null;
}

function eventStampOf(
  segment: MessageSegment,
): { readonly messageId: string } | undefined {
  switch (segment.kind) {
    case "text":
    case "interview":
      return segment.answersEvent;
    case "tool":
      return segment.answersEvent ?? segment.request?.answersEvent;
    case "approval":
      return segment.request?.answersEvent;
    case "file_change":
      return segment.request?.stamp.answersEvent;
    default:
      return undefined;
  }
}

/**
 * The bot's last words on each outside message it is done with and wrote
 * nothing there for. Segment ids can repeat across turns.
 *
 * Nobody stands behind a webhook's request, so a message to the person counts
 * as its answer too.
 */
export function unpostedOutsideTexts(
  messages: ReadonlyArray<ChatMessage>,
): ReadonlySet<TextSegment> {
  const finished = messages.filter(isFinishedOutside);
  if (finished.length === 0) return NO_TEXTS;
  const unposted = new Set(finished.map(({ id }) => id));
  const webhookRequests = new Set(
    finished.flatMap(({ id, externalMessage }) =>
      externalMessage?.webhook === undefined ? [] : [id],
    ),
  );
  const turnEvents = outsideTurnEvents(messages);
  const turnRequests = finishedTurnRequests(messages);
  const lastTexts = new Map<string, TextSegment>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const rowEvents = turnEvents.get(message.id) ?? NO_EVENTS;
    const requests = turnRequests.get(message.id) ?? NO_EVENTS;
    const held = [...rowEvents, ...requests];
    for (const segment of message.segments) {
      if (segment.kind === "text" && isReplyBubble(segment)) {
        for (const id of answeredBy([segment], held)) {
          lastTexts.set(id, segment);
        }
      }
      for (const id of answeredBy(postsIn(segment), held)) unposted.delete(id);
      for (const id of answeredBy(personSendsIn(segment), held)) {
        if (webhookRequests.has(id)) unposted.delete(id);
      }
    }
  }
  return new Set(
    [...lastTexts].flatMap(([event, text]) =>
      unposted.has(event) ? [text] : [],
    ),
  );
}

/**
 * What a text can name each outside message the bot is done with by: its id,
 * and for a webhook request the key of the turn that took it in.
 */
export function finishedOutsideKeys(
  messages: ReadonlyArray<ChatMessage>,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const message of messages) {
    if (!isFinishedOutside(message)) continue;
    keys.add(message.id);
    if (message.finishedInTurn !== undefined) keys.add(message.finishedInTurn);
  }
  return keys;
}

/**
 * The {@link finishedOutsideKeys} that can have a text of `message` drawn as
 * the last words on an outside message. `target` is the message the index says
 * the row is on: the row cannot tell before that message loads.
 */
export function outsideKeysOfTexts(
  message: ChatMessage,
  target: string | undefined,
): ReadonlyArray<string> {
  const unstamped = [target, assistantRowTurnKey(message.id)].filter(
    (key) => typeof key === "string",
  );
  return message.segments.flatMap((segment) => {
    if (segment.kind !== "text" || !isReplyBubble(segment)) return [];
    const named = stampedEvent(segment);
    return named === null ? unstamped : [named];
  });
}

/** The finished webhook requests each turn took in before a row of it, by the row's id. */
function finishedTurnRequests(
  messages: ReadonlyArray<ChatMessage>,
): OutsideTurnEvents {
  const byTurn = new Map<string, ReadonlyArray<string>>();
  const byRow = new Map<string, ReadonlyArray<string>>();
  for (const { id, role, finishedInTurn } of messages) {
    if (finishedInTurn !== undefined) {
      const before = byTurn.get(finishedInTurn) ?? NO_EVENTS;
      byTurn.set(finishedInTurn, [...before, id]);
    }
    const turnKey = role === "assistant" ? assistantRowTurnKey(id) : null;
    if (turnKey !== null) byRow.set(id, byTurn.get(turnKey) ?? NO_EVENTS);
  }
  return byRow;
}

/** The outside messages `segments` are on: the ones they name, else `held`. */
function answeredBy(
  segments: ReadonlyArray<MessageSegment>,
  held: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return segments.flatMap((segment) => {
    const named = stampedEvent(segment);
    if (named !== null) return [named];
    return new Set(held).size === 1 ? held : NO_EVENTS;
  });
}

/** What a segment wrote into a service outside, its subagents' posts included. */
function postsIn(segment: MessageSegment): ReadonlyArray<MessageSegment> {
  if (segment.kind === "subagent") return segment.children.flatMap(postsIn);
  if (segment.kind === "text") {
    return segment.externalReply === undefined ? [] : [segment];
  }
  return segment.kind === "tool" &&
    (segment.connectorPost ?? segment.externalReply) !== undefined
    ? [segment]
    : [];
}

/** The messages a segment sent the person that reached them, its subagents' included. */
function personSendsIn(segment: MessageSegment): ReadonlyArray<MessageSegment> {
  if (segment.kind === "subagent")
    return segment.children.flatMap(personSendsIn);
  return segment.kind === "tool" && personMessageOf(segment)?.reached === true
    ? [segment]
    : [];
}
