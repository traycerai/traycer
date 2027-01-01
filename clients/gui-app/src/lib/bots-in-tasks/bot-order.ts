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

/**
 * The order to save after the bot under `moved` is dropped before the bot
 * under `before`, or at the end (`null`), in a list that shows `shown`: the
 * rank keys of the bots it draws, in the order {@link inBotOrder} drew them
 * from `entries`, the saved order.
 *
 * It keeps the whole saved order, entries no bot in the list answers to
 * included, adds after it the drawn bots it does not name, in the order they
 * are drawn, then takes out `moved` alone and puts it back before `before`
 * or last. Every other two keys keep their order, and none is dropped.
 * `null` when the move changes nothing the list draws, or names a key it
 * does not draw.
 */
export function movedBotOrder(move: {
  readonly entries: ReadonlyArray<string>;
  readonly shown: ReadonlyArray<string>;
  readonly moved: string;
  readonly before: string | null;
}): ReadonlyArray<string> | null {
  const { entries, moved, before } = move;
  const shown = [...new Set(move.shown)];
  const drawn = new Set(shown);
  if (!drawn.has(moved) || moved === before) return null;
  if (before !== null && !drawn.has(before)) return null;
  const saved = new Set(entries);
  const rest = [...entries, ...shown.filter((key) => !saved.has(key))].filter(
    (key) => key !== moved,
  );
  const at = before === null ? rest.length : rest.indexOf(before);
  const next = [...rest.slice(0, at), moved, ...rest.slice(at)];
  const drawnNext = next.filter((key) => drawn.has(key));
  return drawnNext.every((key, index) => key === shown[index]) ? null : next;
}

/**
 * The order to save after the bot under `moved` is dropped before the bot
 * under `before`, or at the end (`null`), in a list that draws its bots
 * sorted: `shown`, the rank keys in the order they are drawn, with `moved`
 * at its new place, and after them the saved `entries` the list does not
 * draw, in their saved order. The sorted list as the person sees it becomes
 * their own order, changed by the one move.
 *
 * `null` when the drop leaves `moved` where it is drawn, or names a key the
 * list does not draw.
 */
export function sortedDropBotOrder(move: {
  readonly entries: ReadonlyArray<string>;
  readonly shown: ReadonlyArray<string>;
  readonly moved: string;
  readonly before: string | null;
}): ReadonlyArray<string> | null {
  const { moved, before } = move;
  const shown = [...new Set(move.shown)];
  const drawn = new Set(shown);
  if (!drawn.has(moved) || moved === before) return null;
  if (before !== null && !drawn.has(before)) return null;
  const rest = shown.filter((key) => key !== moved);
  const at = before === null ? rest.length : rest.indexOf(before);
  const next = [...rest.slice(0, at), moved, ...rest.slice(at)];
  if (next.every((key, index) => key === shown[index])) return null;
  return [...next, ...move.entries.filter((key) => !drawn.has(key))];
}

function inOrderAdded(left: BotRank, right: BotRank): number {
  if (left.createdAt !== right.createdAt) {
    return left.createdAt - right.createdAt;
  }
  if (left.rankKey < right.rankKey) return -1;
  if (left.rankKey > right.rankKey) return 1;
  return 0;
}
