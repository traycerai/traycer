import {
  isPersonReactionEmoji,
  personReactionOfContent,
  type PersonReaction,
  type PersonReactionEmoji,
} from "@traycer/protocol/host/courier/person-reaction";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  segmentBlockChildren,
  type SegmentBlockNode,
} from "@/stores/chats/segment-block-ids";
import { isTransientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";

/**
 * The person's reaction a row carries, or `null` for every other row. A
 * reaction is a PERSON's send whose content is one `personReaction` node: it
 * is a mark under the bot's bubble it names, never a bubble of its own. A row
 * another agent sent is never one, whatever its content: the node says nothing
 * about who sent it.
 */
export function personReactionOfRow(
  model: ChatMessageModel,
): PersonReaction | null {
  if (model.role !== "user" || model.structuredContent === null) return null;
  if (model.agentSenderInfo !== null) return null;
  return personReactionOfContent(model.structuredContent);
}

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
}

export const NO_COURIER_REACTIONS: CourierReactions = {
  botReactionByMessageId: new Map(),
  personReactionsBySend: new Map(),
};

/**
 * Pairs reactions to the messages they mark, walking `messages` in transcript
 * order so a later reaction replaces an earlier one and a clear (`emoji:
 * null`) removes it. A bot's: the last accepted `traycer_react` call on a
 * person message, one per chat (a chat is one bot). A person's: the last of
 * their reaction rows on a bot send, one per person. A send still on its way
 * is a row here too, so the mark shows at once and goes if it is refused.
 *
 * Returns {@link NO_COURIER_REACTIONS} when the rows hold none, so a chat
 * without reactions keeps one identity through every streamed token.
 */
export function pairCourierReactions(
  messages: ReadonlyArray<ChatMessageModel>,
): CourierReactions {
  const botReactionByMessageId = botReactionsOf(messages);
  const personReactionsBySend = personReactionsOf(messages);
  if (botReactionByMessageId.size === 0 && personReactionsBySend.size === 0) {
    return NO_COURIER_REACTIONS;
  }
  return { botReactionByMessageId, personReactionsBySend };
}

/** The bot's standing reaction on each person message: the last call wins. */
function botReactionsOf(
  messages: ReadonlyArray<ChatMessageModel>,
): ReadonlyMap<string, PersonReactionEmoji> {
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
  return standing(latest);
}

/** Each person's standing reaction on each bot send: their last row wins. */
function personReactionsOf(
  messages: ReadonlyArray<ChatMessageModel>,
): ReadonlyMap<string, ReadonlyMap<string, PersonReactionEmoji>> {
  const sends = personSendKeysOf(messages);
  const latest = new Map<string, Map<string, string | null>>();
  for (const message of messages) {
    const reaction = personReactionOfRow(message);
    if (reaction === null) continue;
    const key = courierSendKey(reaction.onMessageId, reaction.onBlockId);
    // A reaction names a bubble only by its address, which nothing checked
    // where an older host stored it: one that names no send to the person
    // here is dropped.
    if (!sends.has(key)) continue;
    const byPerson = latest.get(key) ?? new Map<string, string | null>();
    // Re-set so a later reaction moves the person to the end, in reaction order.
    byPerson.delete(message.senderUserId ?? VIEWER_REACTION_KEY);
    byPerson.set(message.senderUserId ?? VIEWER_REACTION_KEY, reaction.emoji);
    latest.set(key, byPerson);
  }
  const bySend = new Map<string, ReadonlyMap<string, PersonReactionEmoji>>();
  for (const [key, byPerson] of latest) {
    const left = standing(byPerson);
    if (left.size > 0) bySend.set(key, left);
  }
  return bySend;
}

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
