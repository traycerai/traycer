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
 * A line's messages: the ones the bot sent, or the ones it was sent, and the
 * chats they went to or came from, by id, once each, in order.
 */
export interface CourierExchange {
  readonly direction: "sent" | "received";
  readonly peers: ReadonlyArray<string>;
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
export function joinedExchangePeers(
  peers: ReadonlyArray<string>,
  more: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const joined = [...peers];
  for (const peer of more) if (!joined.includes(peer)) joined.push(peer);
  return joined;
}

/**
 * Whether every segment of `segments` is a line naming the chats the bot
 * messaged: a turn that tells the person nothing.
 */
export function isExchangeOnly(segments: ReadonlyArray<object>): boolean {
  return (
    segments.length > 0 &&
    segments.every((segment) => courierExchangeOf(segment) !== null)
  );
}

/** How many of `segments` are lines before the first that is not. */
export function leadingExchangeCount(segments: ReadonlyArray<object>): number {
  const first = segments.findIndex(
    (segment) => courierExchangeOf(segment) === null,
  );
  return first === -1 ? segments.length : first;
}
