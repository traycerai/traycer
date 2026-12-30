import type { MessageSegment } from "@/stores/composer/chat-store";
import { peerSenderTitle } from "@traycer/protocol/agent/agent-sender-reservation";
import { displayTitle } from "@/lib/display-title";

/**
 * The chats of the task a bot's conversation draws its messages with as
 * lines, by the chat id a send names, to the chat the line names: within the
 * conversation's own bot, the chat itself (the bot's chat, or one of its
 * threads); within another bot, that bot's chat, for its threads too. Built
 * by `useCourierExchangePeers`.
 */
export type CourierExchangePeers = ReadonlyMap<string, string>;

export const NO_EXCHANGE_PEERS: CourierExchangePeers = new Map();

/**
 * A line's messages: the ones the bot sent, the ones it was sent, or both
 * (a back and forth with the same chats), how many, and the chats they went
 * to or came from, by id, once each, in order.
 */
export interface CourierExchange {
  /** A received row has no tool segment. If it took in sends, keep their
   * projected line so a jump can still reach the exchange. */
  readonly send?: MessageSegment;
  readonly direction: "sent" | "received" | "both";
  readonly peers: ReadonlyArray<string>;
  /** How many messages the line stands for, at least one. */
  readonly messages: number;
  /**
   * How many of them are sends that did not reach the other chat: refused,
   * failed, or a delivery to another computer that failed or expired
   * (`exchangeLineFailure`).
   */
  readonly failed: number;
  /** The chats those sends went to, once each, in order. */
  readonly failedPeers: ReadonlyArray<string>;
  /**
   * The receiver's message id of the line's first message, as the task's
   * communication log names it: where the conversation opens. `null` for a
   * send with no receipt.
   */
  readonly messageId: string | null;
  /** The receipt's own peer, which can be a thread grouped under a bot. */
  readonly receiptPeer?: {
    readonly agentId: string;
    readonly direction: "sent" | "received";
  };
}

const exchanges = new WeakMap<object, CourierExchange>();

/**
 * The line a projected segment or row draws in place of the messages it
 * stands for, or `null` for one that is no such message.
 */
export function courierExchangeOf(item: object): CourierExchange | null {
  return exchanges.get(item) ?? null;
}

export function markCourierExchange<T extends object>(
  item: T,
  exchange: CourierExchange,
): T {
  exchanges.set(item, exchange);
  return item;
}

/** `peers`, then each of `more` not already in it. */
function joinedExchangePeers(
  peers: ReadonlyArray<string>,
  more: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const joined = [...peers];
  for (const peer of more) if (!joined.includes(peer)) joined.push(peer);
  return joined;
}

/**
 * Two lines drawn one right after the other as one, or `null` when they stay
 * apart: lines one way join whatever chats they name, and lines both ways
 * join only when they name the same chats. The joined line opens where the
 * first one does, or where its next message does when the first has no
 * receipt.
 */
export function joinedExchange(
  line: CourierExchange,
  next: CourierExchange,
): CourierExchange | null {
  const oneWay = line.direction === next.direction && line.direction !== "both";
  if (!oneWay && !samePeers(line.peers, next.peers)) return null;
  // A send with no receipt can open at the next one, in the same conversation.
  const receipt =
    line.messageId !== null || line.peers[0] !== next.peers[0] ? line : next;
  return {
    direction: line.direction === next.direction ? line.direction : "both",
    peers: joinedExchangePeers(line.peers, next.peers),
    messages: line.messages + next.messages,
    failed: line.failed + next.failed,
    failedPeers: joinedExchangePeers(line.failedPeers, next.failedPeers),
    messageId: receipt.messageId,
    ...(receipt.receiptPeer === undefined
      ? {}
      : { receiptPeer: receipt.receiptPeer }),
  };
}

function samePeers(
  a: ReadonlyArray<string>,
  b: ReadonlyArray<string>,
): boolean {
  return a.length === b.length && a.every((peer) => b.includes(peer));
}

/**
 * What a line says around the chats it names: "Messaged A twice", "Heard
 * from A 3 times", "Exchanged 4 messages with A". It counts only the
 * messages of a line naming one chat; one naming several says how it went
 * without a count, as one message does.
 */
export function exchangeLineWords(exchange: CourierExchange): {
  readonly before: string;
  readonly after: string | null;
} {
  const { direction, messages } = exchange;
  const counted = exchange.peers.length === 1 && messages > 1;
  if (direction === "both") {
    return {
      before: counted
        ? `Exchanged ${String(messages)} messages with`
        : "Exchanged messages with",
      after: null,
    };
  }
  const before = direction === "sent" ? "Messaged" : "Heard from";
  if (!counted) return { before, after: null };
  return {
    before,
    after: messages === 2 ? "twice" : `${String(messages)} times`,
  };
}

/**
 * What a line adds for its sends that did not arrive, or `null` when every
 * one did: "not delivered" for a line that is one send, and otherwise how
 * many did not arrive, "2 not delivered". It never names the chats.
 */
export function exchangeLineFailure(exchange: CourierExchange): string | null {
  const { failed, messages } = exchange;
  if (failed === 0) return null;
  return messages === 1 ? "not delivered" : `${String(failed)} not delivered`;
}

/** How many chats a line names before it counts the rest. */
const NAMED_PEERS = 3;

/** The chats a line names: up to three, or two and a count of the others. */
export function namedExchangePeers(
  exchange: CourierExchange,
): ReadonlyArray<string> {
  const { peers } = exchange;
  return peers.length > NAMED_PEERS ? peers.slice(0, NAMED_PEERS - 1) : peers;
}

/** How many of `segments` are lines before the first that is not. */
export function leadingExchangeCount(segments: ReadonlyArray<object>): number {
  const first = segments.findIndex(
    (segment) => courierExchangeOf(segment) === null,
  );
  return first === -1 ? segments.length : first;
}

/**
 * A bot's or a thread's name as a line or a conversation shows it: its
 * title, or "New bot" / "New thread" while it has none. A title that would
 * read as Traycer's is not shown, so the chat is named by its id instead, as
 * the Detailed view names it.
 */
export function courierPeerName(
  chatId: string,
  title: string,
  kind: "bot" | "thread",
): string {
  if (title.length === 0) return displayTitle(title, kind);
  return peerSenderTitle(title) ?? `${chatId.slice(0, 8)}…`;
}
