/**
 * A person's own order of a task's bots, as the cloud serves it: rank keys,
 * `me:<chatId>` for a bot in the person's own projection of the task and
 * `t:<chatId>` for a teammate's bot. A key only places a bot in a list; the
 * row itself is still told apart, opened and authorised by its full identity
 * where it is drawn.
 */

export function ownBotRankKey(chatId: string): string {
  return `me:${chatId}`;
}

export function teammateBotRankKey(chatId: string): string {
  return `t:${chatId}`;
}

/** Where a bot goes in a list the person's order arranges. */
export interface BotRank {
  readonly rankKey: string;
  readonly createdAt: number;
}

/**
 * The one rule every list that follows a person's Bots order draws by.
 *
 * `entries` is the task's served order, or `null` where none is served (an
 * older computer, an order not read, a task the cloud refuses): `bots` then
 * keep the order they came in, which is the list as it was drawn before
 * orders existed.
 *
 * A served order, empty included, lists the bots its entries name, in the
 * entries' order, and after them every other bot in the order bots were
 * added to the task, ties broken on the rank key. Two bots under one key
 * (two teammates' chats sharing a chat id) share its place, in the order
 * they were added.
 */
export function inBotOrder<T>(
  bots: ReadonlyArray<T>,
  rankOf: (bot: T, index: number) => BotRank,
  entries: ReadonlyArray<string> | null,
): ReadonlyArray<T> {
  if (entries === null) return bots;
  const byKey = new Map<string, Array<BotRank & { readonly bot: T }>>();
  bots.forEach((bot, index) => {
    const ranked = { ...rankOf(bot, index), bot };
    const same = byKey.get(ranked.rankKey);
    if (same === undefined) byKey.set(ranked.rankKey, [ranked]);
    else same.push(ranked);
  });
  const placed: T[] = [];
  for (const key of entries) {
    const same = byKey.get(key);
    if (same === undefined) continue;
    byKey.delete(key);
    for (const ranked of same.toSorted(inOrderAdded)) placed.push(ranked.bot);
  }
  const rest = [...byKey.values()].flat().toSorted(inOrderAdded);
  return [...placed, ...rest.map((ranked) => ranked.bot)];
}

/**
 * {@link inBotOrder} for a list of the person's own bots that is already in
 * the order they were added (`botsForPane`): a bot's place in it stands for
 * when it was added, and its own chat id breaks no tie the list has not
 * already broken the same way.
 */
export function ownBotsInOrder<T>(
  bots: ReadonlyArray<T>,
  chatIdOf: (bot: T) => string,
  entries: ReadonlyArray<string> | null,
): ReadonlyArray<T> {
  return inBotOrder(
    bots,
    (bot, index) => ({
      rankKey: ownBotRankKey(chatIdOf(bot)),
      createdAt: index,
    }),
    entries,
  );
}

function inOrderAdded(left: BotRank, right: BotRank): number {
  if (left.createdAt !== right.createdAt) {
    return left.createdAt - right.createdAt;
  }
  if (left.rankKey < right.rankKey) return -1;
  if (left.rankKey > right.rankKey) return 1;
  return 0;
}
