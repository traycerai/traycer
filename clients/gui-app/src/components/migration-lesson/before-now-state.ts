import {
  countChats,
  type BeforeNowPair,
  type BeforeNowRow,
} from "@/components/migration-lesson/before-now-pairs";

export type BeforeNowSide = "before" | "now";

/** What is lit and what is open, by chat id and once for both sides. */
export interface BeforeNowState {
  readonly lit: {
    readonly chatId: string;
    readonly from: BeforeNowSide;
  } | null;
  /**
   * The chats at the top of Now whose workers are shown, and the old top chats
   * whose chats inside are.
   */
  readonly open: ReadonlySet<string>;
  /** Those of them that show every chat, not the first ones alone. */
  readonly whole: ReadonlySet<string>;
  /** The chats that were changed, or should have been: they are always shown. */
  readonly changed: ReadonlySet<string>;
}

export const NOTHING_LIT_OR_OPEN: BeforeNowState = {
  lit: null,
  open: new Set(),
  whole: new Set(),
  changed: new Set(),
};

/** With more old chats than this Before is folded too. */
const MOST_OLD_UNFOLDED = 50;

/** An open list with more chats than this shows only its first ones. */
const MOST_SHOWN_AT_ONCE = 12;
const FIRST_SHOWN = 10;

export function foldsBefore(pairs: readonly BeforeNowPair[]): boolean {
  return countOld(pairs) > MOST_OLD_UNFOLDED;
}

/** How many chats stood there before. */
export function countOld(pairs: readonly BeforeNowPair[]): number {
  return pairs.reduce((n, pair) => n + countChats(pair.before), 0);
}

/** The chats inside the old top chat of a pair. */
export function oldChatsInside(pair: BeforeNowPair): readonly BeforeNowRow[] {
  return pair.before.slice(1);
}

/** Whether an open list shows only its first chats until it is asked for all. */
export function isListOfMany(rows: readonly BeforeNowRow[]): boolean {
  return countChats(rows) > MOST_SHOWN_AT_ONCE;
}

/** What an open list shows of its rows, and how many chats it leaves out. */
export interface ShownRows {
  readonly rows: readonly BeforeNowRow[];
  readonly more: number;
}

export function shownRows(
  { lit, whole, changed }: BeforeNowState,
  id: string,
  rows: readonly BeforeNowRow[],
): ShownRows {
  if (whole.has(id) || !isListOfMany(rows)) return { rows, more: 0 };
  let n = 0;
  const shown = rows.filter(({ chat }) => {
    // One that only holds the place of the next counts with that one.
    const isFirst = n < FIRST_SHOWN;
    if (!chat.isArchived) n += 1;
    return isFirst || changed.has(chat.id) || lit?.chatId === chat.id;
  });
  return { rows: shown, more: countChats(rows) - countChats(shown) };
}

/** `state` with the chat lit, and what it is folded away in open. */
export function withLit(
  state: BeforeNowState,
  pairs: readonly BeforeNowPair[],
  lit: NonNullable<BeforeNowState["lit"]>,
): BeforeNowState {
  return { ...state, lit, open: openWithChat(state.open, pairs, lit.chatId) };
}

function openWithChat(
  open: ReadonlySet<string>,
  pairs: readonly BeforeNowPair[],
  chatId: string,
): ReadonlySet<string> {
  const isAmong = (rows: readonly BeforeNowRow[]): boolean =>
    rows.some(({ chat }) => chat.id === chatId);
  const isFolded = foldsBefore(pairs);
  const ids = pairs.flatMap((pair) => [
    ...(isFolded && isAmong(oldChatsInside(pair)) ? [pair.id] : []),
    ...pair.now.flatMap(({ top, workers }) =>
      isAmong(workers) ? [top.id] : [],
    ),
  ]);
  return ids.every((id) => open.has(id)) ? open : new Set([...open, ...ids]);
}

/** Opens or folds a list. One that is opened again shows its first ones alone. */
export function withToggled(state: BeforeNowState, id: string): BeforeNowState {
  const open = new Set(state.open);
  const whole = new Set(state.whole);
  if (!open.delete(id)) open.add(id);
  whole.delete(id);
  return { ...state, open, whole };
}

/** Shows every chat of an open list, on both sides of its pair. */
export function withAllShown(
  state: BeforeNowState,
  pairs: readonly BeforeNowPair[],
  id: string,
): BeforeNowState {
  const both = pairs
    .map((pair) => [pair.id, ...pair.now.map(({ top }) => top.id)])
    .filter((ids) => ids.includes(id));
  return { ...state, whole: new Set([...state.whole, ...both.flat()]) };
}
