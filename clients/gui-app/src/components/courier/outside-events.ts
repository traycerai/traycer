import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

/**
 * The messages from outside each turn holds, by the id of the turn's row: none
 * for a turn that holds anything else, or whose own messages are not loaded.
 */
export type OutsideTurnEvents = ReadonlyMap<string, ReadonlyArray<string>>;

export const NO_EVENTS: ReadonlyArray<string> = [];
const NO_TURN_EVENTS: OutsideTurnEvents = new Map();
const NO_TEXTS: ReadonlySet<string> = new Set();

/** `messages` are all of the chat's loaded rows, those a view leaves out too. */
export function outsideTurnEvents(
  messages: ReadonlyArray<ChatMessage>,
): OutsideTurnEvents {
  if (!messages.some((message) => message.externalMessage !== undefined)) {
    return NO_TURN_EVENTS;
  }
  const events = new Map<string, ReadonlyArray<string>>();
  let turnKey: string | null = null;
  // `null` once the turn holds a message that is not from outside.
  let held: ReadonlyArray<string> | null = NO_EVENTS;
  let arrived: ChatMessage[] = [];
  for (const message of messages) {
    if (message.role === "user") arrived.push(message);
    if (message.role !== "assistant") continue;
    const key = assistantRowTurnKey(message.id);
    if (key === null || key !== turnKey) held = NO_EVENTS;
    turnKey = key;
    if (arrived.some(({ externalMessage }) => externalMessage === undefined)) {
      held = null;
    }
    held = held === null ? null : [...held, ...arrived.map(({ id }) => id)];
    arrived = [];
    events.set(message.id, held ?? NO_EVENTS);
  }
  return events;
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
 * nothing there for, by segment id: nobody outside got them. A post that names
 * no message counts for every one its turn holds.
 */
export function unpostedOutsideTexts(
  messages: ReadonlyArray<ChatMessage>,
): ReadonlySet<string> {
  const unposted = new Set(
    messages
      .filter(({ externalMessage }) => externalMessage?.ended === true)
      .map(({ id }) => id),
  );
  if (unposted.size === 0) return NO_TEXTS;
  const turnEvents = outsideTurnEvents(messages);
  const lastTexts = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const segment of message.segments) {
      const event = stampedEvent(segment);
      if (segment.kind === "text" && event !== null) {
        lastTexts.set(event, segment.id);
      }
      for (const post of postsIn(segment)) {
        const named = stampedEvent(post);
        const answered =
          named === null ? (turnEvents.get(message.id) ?? NO_EVENTS) : [named];
        for (const id of answered) unposted.delete(id);
      }
    }
  }
  return new Set(
    [...lastTexts].flatMap(([event, id]) => (unposted.has(event) ? [id] : [])),
  );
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
