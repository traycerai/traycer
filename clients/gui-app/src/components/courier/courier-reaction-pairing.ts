import {
  isPersonReactionEmoji,
  type PersonReactionEmoji,
} from "@traycer/protocol/host/courier/person-reaction";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  segmentBlockChildren,
  type SegmentBlockNode,
} from "@/stores/chats/segment-block-ids";
import { isTransientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { personReactionOfRow } from "@/lib/chat/person-reaction-rows";

/**
 * The stored record that holds the bot's send `blockId` in an assistant row:
 * what a person's reaction to that bubble names (`onMessageId`). `null` while
 * the row is the live turn's, which has no record yet to name, so its bubbles
 * take no reaction until the turn is stored.
 */
export function sendRecordIdOf(
  model: ChatMessageModel,
  blockId: string,
): string | null {
  const last = model.persistentMessageId;
  if (last === null || isTransientLiveAssistantMessageId(last)) return null;
  return model.sendRecordIds?.get(blockId) ?? last;
}

/** The bubble a person's reaction names: a send's tool block in an assistant row. */
export function courierSendKey(onMessageId: string, onBlockId: string): string {
  return `${onMessageId}\u001f${onBlockId}`;
}

/**
 * The key of the viewer's own reactions. A row names its sender
 * (`senderUserId`) only when another person wrote it (`otherPersonSenderId`),
 * so a reaction row that names none is the viewer's, their pending one too.
 */
export const VIEWER_REACTION_KEY = "";

/** Every reaction a chat's rows hold, each reduced to the one that stands. */
export interface CourierReactions {
  /** The bot's reaction under each person message it reacted to, by message id. */
  readonly botReactionByMessageId: ReadonlyMap<string, PersonReactionEmoji>;
  /**
   * The people's reactions under each bot send, by {@link courierSendKey}, then
   * by the reacting person's user id ({@link VIEWER_REACTION_KEY} for the
   * viewer's own).
   */
  readonly personReactionsBySend: ReadonlyMap<
    string,
    ReadonlyMap<string, PersonReactionEmoji>
  >;
  /**
   * For each bot send, the people whose standing reaction the host has not
   * stored yet: their row still says "Sending". Only sends with one.
   */
  readonly pendingReactionsBySend: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * Who wrote each person message the bot reacted to or took a reaction back
   * from, by message id: their user id, {@link VIEWER_REACTION_KEY} for the
   * viewer. Absent for a message not loaded here.
   */
  readonly reactedMessageSenders: ReadonlyMap<string, string>;
  /**
   * The name each person above goes by, as their own rows name them, by user
   * id. The viewer is never in it.
   */
  readonly personNames: ReadonlyMap<string, string>;
}

export const NO_COURIER_REACTIONS: CourierReactions = {
  botReactionByMessageId: new Map(),
  personReactionsBySend: new Map(),
  pendingReactionsBySend: new Map(),
  reactedMessageSenders: new Map(),
  personNames: new Map(),
};

/**
 * Pairs reactions to the messages they mark, walking `messages` in transcript
 * order so a later reaction replaces an earlier one and a clear (`emoji:
 * null`) removes it. A bot's: the last accepted `traycer_react` call on a
 * person message, one per chat (a chat is one bot). A person's: the last of
 * their reaction rows on a bot send, one per person. A send still on its way
 * is a row here too, so the mark shows at once, pending, and goes if it is
 * refused.
 *
 * Returns {@link NO_COURIER_REACTIONS} when the rows hold none, so a chat
 * without reactions keeps one identity through every streamed token; a chat
 * with some keeps one through {@link courierReactionsEqual}.
 */
export function pairCourierReactions(
  messages: ReadonlyArray<ChatMessageModel>,
): CourierReactions {
  const bot = botReactionsOf(messages);
  const people = personReactionsOf(messages);
  const botReactionByMessageId = standing(bot.latest);
  const personNames = new Map(people.names);
  // Whose message each bot reaction or clear names, for the line that says so;
  // none for an emoji this app draws nothing for.
  const reactedMessageSenders = new Map<string, string>();
  for (const message of messages) {
    const emoji = bot.latest.get(message.id);
    if (
      emoji === undefined ||
      (emoji !== null && !isPersonReactionEmoji(emoji))
    ) {
      continue;
    }
    if (message.role !== "user" || message.agentSenderInfo !== null) continue;
    const sender = message.senderUserId ?? VIEWER_REACTION_KEY;
    reactedMessageSenders.set(message.id, sender);
    const name = nameOfRow(message);
    if (sender !== VIEWER_REACTION_KEY && name !== null) {
      personNames.set(sender, name);
    }
  }
  if (
    botReactionByMessageId.size === 0 &&
    people.bySend.size === 0 &&
    reactedMessageSenders.size === 0
  ) {
    return NO_COURIER_REACTIONS;
  }
  return {
    botReactionByMessageId,
    personReactionsBySend: people.bySend,
    pendingReactionsBySend: people.pendingBySend,
    reactedMessageSenders,
    personNames,
  };
}

/** The name a person's row goes by, or `null` where it names none. */
function nameOfRow(message: ChatMessageModel): string | null {
  const label = message.senderLabel;
  return label === null || label.length === 0 ? null : label;
}

/** The bot's latest reaction on each person message: the last call wins. */
function botReactionsOf(messages: ReadonlyArray<ChatMessageModel>): {
  readonly latest: ReadonlyMap<string, string | null>;
} {
  const latest = new Map<string, string | null>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const segment of message.segments) {
      if (segment.kind !== "tool" || segment.personReaction === undefined) {
        continue;
      }
      latest.set(
        segment.personReaction.messageId,
        segment.personReaction.emoji,
      );
    }
  }
  return { latest };
}

interface LatestPersonReaction {
  readonly emoji: string | null;
  /** Its row is not stored yet: it says "Sending". */
  readonly pending: boolean;
}

/** Each person's standing reaction on each bot send: their last row wins. */
function personReactionsOf(messages: ReadonlyArray<ChatMessageModel>): {
  readonly bySend: ReadonlyMap<
    string,
    ReadonlyMap<string, PersonReactionEmoji>
  >;
  readonly pendingBySend: ReadonlyMap<string, ReadonlySet<string>>;
  readonly names: ReadonlyMap<string, string>;
} {
  const sends = personSendKeysOf(messages);
  const latest = new Map<string, Map<string, LatestPersonReaction>>();
  const names = new Map<string, string>();
  for (const message of messages) {
    const reaction = personReactionOfRow(message);
    if (reaction === null) continue;
    const key = courierSendKey(reaction.onMessageId, reaction.onBlockId);
    // A reaction names a bubble only by its address, which nothing checked
    // where an older host stored it: one that names no send to the person
    // here is dropped.
    if (!sends.has(key)) continue;
    const person = message.senderUserId ?? VIEWER_REACTION_KEY;
    const name = nameOfRow(message);
    if (person !== VIEWER_REACTION_KEY && name !== null) {
      names.set(person, name);
    }
    const byPerson = latest.get(key) ?? new Map<string, LatestPersonReaction>();
    // Re-set so a later reaction moves the person to the end, in reaction order.
    byPerson.delete(person);
    byPerson.set(person, {
      emoji: reaction.emoji,
      pending: message.statusLabel === SENDING_STATUS,
    });
    latest.set(key, byPerson);
  }
  const bySend = new Map<string, ReadonlyMap<string, PersonReactionEmoji>>();
  const pendingBySend = new Map<string, ReadonlySet<string>>();
  for (const [key, byPerson] of latest) {
    const left = new Map<string, PersonReactionEmoji>();
    const pending = new Set<string>();
    for (const [person, { emoji, pending: isPending }] of byPerson) {
      if (!isPersonReactionEmoji(emoji)) continue;
      left.set(person, emoji);
      if (isPending) pending.add(person);
    }
    if (left.size > 0) bySend.set(key, left);
    if (pending.size > 0) pendingBySend.set(key, pending);
  }
  return { bySend, pendingBySend, names };
}

/** What a user row the host has not stored yet says under itself. */
const SENDING_STATUS = "Sending";

/**
 * Every bot send to the person the rows hold, by {@link courierSendKey}: the
 * bubbles a person's reaction may name. Sends inside a subagent's card count,
 * as the conversation draws them.
 */
function personSendKeysOf(
  messages: ReadonlyArray<ChatMessageModel>,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const visit = (node: SegmentBlockNode): void => {
      if (
        "kind" in node &&
        node.kind === "tool" &&
        node.agentMessageSend?.receiverAgentId === COURIER_PERSON_RECIPIENT
      ) {
        const record = sendRecordIdOf(message, node.id);
        if (record !== null) keys.add(courierSendKey(record, node.id));
      }
      for (const child of segmentBlockChildren(node)) visit(child);
    };
    for (const segment of message.segments) visit(segment);
  }
  return keys;
}

/**
 * The entries still holding a reaction a person can see: a clear (`null`)
 * removes its key, and so does an emoji outside the six this app draws (a
 * newer client's, or a malformed row's), which stands but is drawn as nothing.
 */
function standing<K>(
  latest: ReadonlyMap<K, string | null>,
): ReadonlyMap<K, PersonReactionEmoji> {
  const left = new Map<K, PersonReactionEmoji>();
  for (const [key, emoji] of latest) {
    if (isPersonReactionEmoji(emoji)) left.set(key, emoji);
  }
  return left;
}

/**
 * Whether two pairings hold the same reactions, pending marks, senders and
 * names, in the same order: a chat's rows change on every streamed token, and
 * a pairing equal to the last one is kept so nothing that reads it redraws.
 */
export function courierReactionsEqual(
  a: CourierReactions,
  b: CourierReactions,
): boolean {
  return (
    a === b ||
    (mapsEqual(a.botReactionByMessageId, b.botReactionByMessageId, same) &&
      mapsEqual(a.personReactionsBySend, b.personReactionsBySend, (x, y) =>
        mapsEqual(x, y, same),
      ) &&
      mapsEqual(
        a.pendingReactionsBySend,
        b.pendingReactionsBySend,
        setsEqual,
      ) &&
      mapsEqual(a.reactedMessageSenders, b.reactedMessageSenders, same) &&
      mapsEqual(a.personNames, b.personNames, same))
  );
}

function same<T>(a: T, b: T): boolean {
  return a === b;
}

/** Equal keys in the same order, each pair of values equal. */
function mapsEqual<K, V>(
  a: ReadonlyMap<K, V>,
  b: ReadonlyMap<K, V>,
  valuesEqual: (a: V, b: V) => boolean,
): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  const right = b.entries();
  for (const [key, value] of a) {
    const next = right.next();
    if (next.done === true) return false;
    const [otherKey, otherValue] = next.value;
    if (key !== otherKey || !valuesEqual(value, otherValue)) return false;
  }
  return true;
}

function setsEqual<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}
