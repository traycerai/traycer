import {
  countChats,
  type BeforeNowPair,
  type BeforeNowRow,
  type NowGroup,
} from "@/components/migration-lesson/before-now-pairs";

export type BeforeNowSide = "before" | "now";

/** What is lit and what is open, by chat id and once for both sides. */
export interface BeforeNowState {
  readonly lit: {
    readonly chatId: string;
    readonly from: BeforeNowSide;
  } | null;
  /**
   * The chats at the top of a side whose list is open, by {@link onSide}: what is
   * inside an old top chat, and the workers under Now.
   */
  readonly open: ReadonlySet<string>;
  /** Those of them whose list showed all: so it goes on. */
  readonly whole: ReadonlySet<string>;
  /** The chats an open list has shown, by side too: no answer takes one away. */
  readonly seen: ReadonlySet<string>;
  /** The chats that were changed, or should have been: they are always shown. */
  readonly changed: ReadonlySet<string>;
  /** Its row under Now is brought into sight, once for each new object. */
  readonly sought: { readonly chatId: string } | null;
}

export const NOTHING_LIT_OR_OPEN: BeforeNowState = {
  lit: null,
  open: new Set(),
  whole: new Set(),
  seen: new Set(),
  changed: new Set(),
  sought: null,
};

export function onSide(side: BeforeNowSide, chatId: string): string {
  return `${side} ${chatId}`;
}

/** A task with more chats than this is folded under Before too. */
const MOST_UNFOLDED = 50;

/** An open list with more chats than this shows only its first ones. */
const MOST_SHOWN_AT_ONCE = 12;
const FIRST_SHOWN = 10;

/** How many more one press shows, and how many a search shows at first. */
export const MORE_AT_ONCE = 50;

export function isLarge(chats: number): boolean {
  return chats > MOST_UNFOLDED;
}

/** How many chats stood there before. */
export function countOld(pairs: readonly BeforeNowPair[]): number {
  return pairs.reduce((n, pair) => n + countChats(pair.before), 0);
}

/** Whether the chats inside an old top chat are folded away until it is opened. */
export function foldsBefore(pairs: readonly BeforeNowPair[]): boolean {
  return isLarge(countOld(pairs));
}

/** Whether an open list shows only its first chats until it is asked for more. */
export function isListOfMany(rows: readonly BeforeNowRow[]): boolean {
  return countChats(rows) > MOST_SHOWN_AT_ONCE;
}

/** What opens below a chat at the top of a side. */
export interface OpenableList {
  readonly side: BeforeNowSide;
  readonly topId: string;
  /** Its place in {@link BeforeNowState.open}. */
  readonly key: string;
  readonly rows: readonly BeforeNowRow[];
}

/** The chats inside the old top chat of a pair. */
export function oldChatsInside(pair: BeforeNowPair): OpenableList {
  return listOf("before", pair.id, pair.before.slice(1));
}

export function workersOf({ top, workers }: NowGroup): OpenableList {
  return listOf("now", top.id, workers);
}

function listOf(
  side: BeforeNowSide,
  topId: string,
  rows: readonly BeforeNowRow[],
): OpenableList {
  return { side, topId, key: onSide(side, topId), rows };
}

function listsOf(pair: BeforeNowPair): readonly OpenableList[] {
  return [oldChatsInside(pair), ...pair.now.map(workersOf)];
}

/** What an open list shows of its rows. */
export interface ShownRows {
  readonly rows: readonly BeforeNowRow[];
  /** How many chats it leaves out. */
  readonly more: number;
  /** How many of `rows` stand after the first one that is left out. */
  readonly further: number;
}

export function allOf(rows: readonly BeforeNowRow[]): ShownRows {
  return { rows, more: 0, further: 0 };
}

export function shownRows(
  { lit, seen, whole, changed }: BeforeNowState,
  { side, key, rows }: OpenableList,
): ShownRows {
  if (whole.has(key) || !isListOfMany(rows)) return allOf(rows);
  const first = firstOf(rows, FIRST_SHOWN);
  const shown = rows.filter(
    ({ chat: { id } }) =>
      first.has(id) ||
      seen.has(onSide(side, id)) ||
      changed.has(id) ||
      lit?.chatId === id,
  );
  const together = rows.findIndex((row, at) => shown.at(at) !== row);
  return together === -1
    ? allOf(rows)
    : {
        rows: shown,
        more: countChats(rows) - countChats(shown),
        further: shown.length - together,
      };
}

/** The first `count` chats. One that only holds the place of the next is no more. */
function firstOf(
  rows: readonly BeforeNowRow[],
  count: number,
): ReadonlySet<string> {
  const ids = new Set<string>();
  let left = count;
  for (const { chat } of rows) {
    if (left === 0) break;
    ids.add(chat.id);
    if (!chat.isArchived) left -= 1;
  }
  return ids;
}

/** `state` with what the chat is folded away in open. */
export function withOpen(
  state: BeforeNowState,
  pairs: readonly BeforeNowPair[],
  chatId: string,
): BeforeNowState {
  const isFolded = foldsBefore(pairs);
  const lists = pairs.flatMap(listsOf);
  const topIds = new Set(
    lists
      .filter(
        ({ side, rows }) =>
          (side === "now" || isFolded) &&
          rows.some(({ chat }) => chat.id === chatId),
      )
      .map(({ topId }) => topId),
  );
  const keys = lists
    .filter(({ topId }) => topIds.has(topId))
    .map(({ key }) => key);
  return keys.every((key) => state.open.has(key))
    ? state
    : { ...state, open: new Set([...state.open, ...keys]) };
}

/** `state` with a chat lit that was pressed. */
export function withLit(
  state: BeforeNowState,
  pairs: readonly BeforeNowPair[],
  lit: NonNullable<BeforeNowState["lit"]>,
): BeforeNowState {
  return { ...withOpen(state, pairs, lit.chatId), lit, sought: null };
}

/**
 * `state` with a chat in sight that was just changed, or refused: what it is
 * folded away in is open, its row is there also behind "Show more", and the one
 * under Now is scrolled to. A phone has to show that side.
 */
export function withChanged(
  state: BeforeNowState,
  pairs: readonly BeforeNowPair[],
  chatId: string,
): BeforeNowState {
  return {
    ...withOpen(state, pairs, chatId),
    changed: new Set([...state.changed, chatId]),
    sought: { chatId },
  };
}

/** `state` that holds on to what its open lists show of `pairs`. */
export function withSeen(
  state: BeforeNowState,
  pairs: readonly BeforeNowPair[],
): BeforeNowState {
  const seen = new Set(state.seen);
  const whole = new Set(state.whole);
  for (const list of pairs.flatMap(listsOf)) {
    // One without a chat can get its first ones later: it has shown nothing yet.
    if (!state.open.has(list.key) || list.rows.length === 0) continue;
    const { rows, more } = shownRows(state, list);
    if (more === 0) whole.add(list.key);
    for (const { chat } of rows) {
      seen.add(onSide(list.side, chat.id));
      // While it is not known what a chat is, it stands on both sides.
      if (chat.kind === "not-known") seen.add(onSide("now", chat.id));
    }
  }
  return seen.size === state.seen.size && whole.size === state.whole.size
    ? state
    : { ...state, whole, seen };
}

/** Opens or folds a list, on both sides. One that is opened again shows its first. */
export function withToggled(
  state: BeforeNowState,
  pairs: readonly BeforeNowPair[],
  pressed: OpenableList,
): BeforeNowState {
  const open = new Set(state.open);
  const whole = new Set(state.whole);
  const seen = new Set<string>();
  for (const list of pairs.flatMap(listsOf)) {
    const { side, topId, key } = list;
    if (topId === pressed.topId) {
      whole.delete(key);
      if (state.open.has(pressed.key)) open.delete(key);
      else open.add(key);
    } else if (open.has(key)) {
      for (const { chat } of shownRows(state, list).rows)
        seen.add(onSide(side, chat.id));
    }
  }
  return { ...state, open, whole, seen };
}

/**
 * Shows more chats of an open list. The other side of its pair shows all that
 * this one shows then, and with its last ones its own last ones too.
 */
export function withMoreShown(
  state: BeforeNowState,
  pairs: readonly BeforeNowPair[],
  asked: OpenableList,
): BeforeNowState {
  const pair = pairs.find((each) =>
    listsOf(each).some(({ key }) => key === asked.key),
  );
  if (pair === undefined) return state;
  const open = new Set(state.open).add(oldChatsInside(pair).key);
  const seen = new Set(state.seen);
  const next = { ...state, open, seen };
  const showNextOf = (list: OpenableList): void => {
    const { rows } = shownRows(next, list);
    const shown = new Set(rows.map(({ chat }) => chat.id));
    const rest = list.rows.filter(({ chat }) => !shown.has(chat.id));
    for (const id of [...shown, ...firstOf(rest, MORE_AT_ONCE)])
      seen.add(onSide("before", id)).add(onSide("now", id));
  };
  showNextOf(asked);
  if (shownRows(next, asked).more === 0)
    listsOf(pair)
      .filter(({ key }) => open.has(key))
      .filter((list) => shownRows(next, list).more <= MORE_AT_ONCE)
      .forEach(showNextOf);
  return next;
}
