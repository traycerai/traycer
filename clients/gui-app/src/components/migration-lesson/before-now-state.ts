import {
  countChats,
  type BeforeNowPair,
  type BeforeNowRow,
  type NowGroup,
} from "@/components/migration-lesson/before-now-pairs";

export type BeforeNowSide = "before" | "now";

/** What an open list has shown so far. No answer takes one of its chats away. */
interface ShownSoFar {
  readonly chats: ReadonlySet<string>;
  /** The sides on which it showed all: there it goes on to. */
  readonly whole: ReadonlySet<BeforeNowSide>;
}

/** A list that was opened just now: it shows its first chats. */
export const JUST_OPENED: ShownSoFar = { chats: new Set(), whole: new Set() };

/**
 * What is lit and what is open, by chat id and once for both sides.
 *
 * An old top chat with what stood under it, and the bot it became with its
 * workers, are one list that is drawn on both sides: it has one fold, and what one
 * side has shown stands on the other too. So the two stay level, and a pressed
 * chat has its other row beside it. A chat that became a bot of its own has a list
 * of its own, which moves nothing under Before.
 */
export interface BeforeNowState {
  readonly lit: {
    readonly chatId: string;
    readonly from: BeforeNowSide;
  } | null;
  /** The open lists, by the chat at their top. */
  readonly open: ReadonlyMap<string, ShownSoFar>;
  /**
   * Whether the lists under Before have a fold, `null` while that can change. It is
   * told once: one chat more or less later would fold what the person has open, or
   * open all of it. The wait gets its chats from two places, so there a task is not
   * a small one before all of them have come.
   */
  readonly foldsBefore: boolean | null;
  /** The chats that were changed, or should have been: they are always shown. */
  readonly changed: ReadonlySet<string>;
  /** Its row under Now is brought into sight, once for each new object. */
  readonly sought: { readonly chatId: string } | null;
}

export const NOTHING_LIT_OR_OPEN: BeforeNowState = {
  lit: null,
  open: new Map(),
  foldsBefore: null,
  changed: new Set(),
  sought: null,
};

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
export function foldsBefore(
  state: BeforeNowState,
  pairs: readonly BeforeNowPair[],
): boolean {
  return state.foldsBefore ?? isLarge(countOld(pairs));
}

/** Whether an open list shows only its first chats until it is asked for more. */
export function isListOfMany(rows: readonly BeforeNowRow[]): boolean {
  return countChats(rows) > MOST_SHOWN_AT_ONCE;
}

/** What one side draws below a chat that opens. */
export interface OpenableList {
  readonly side: BeforeNowSide;
  /** The chat it opens with: the same on both sides for the bot it became. */
  readonly topId: string;
  readonly rows: readonly BeforeNowRow[];
}

/** The chats inside the old top chat of a pair. */
export function oldChatsInside({ id, before }: BeforeNowPair): OpenableList {
  return { side: "before", topId: id, rows: before.slice(1) };
}

export function workersOf({ top, workers }: NowGroup): OpenableList {
  return { side: "now", topId: top.id, rows: workers };
}

/** All that opens in the window. */
function listsOf(
  state: BeforeNowState,
  pairs: readonly BeforeNowPair[],
): readonly OpenableList[] {
  const hasFolds = foldsBefore(state, pairs);
  return pairs.flatMap((pair) => [
    ...(hasFolds ? [oldChatsInside(pair)] : []),
    ...pair.now.map(workersOf),
  ]);
}

/** What an open list shows of its rows. */
export interface ShownRows {
  readonly rows: readonly BeforeNowRow[];
  /** How many chats it leaves out. */
  readonly more: number;
  /** The chat before the first one it leaves out. */
  readonly last: string | null;
}

export function allOf(rows: readonly BeforeNowRow[]): ShownRows {
  return { rows, more: 0, last: null };
}

export function shownRows(
  { lit, open, changed }: BeforeNowState,
  { side, topId, rows }: OpenableList,
): ShownRows {
  const soFar = open.get(topId) ?? JUST_OPENED;
  if (soFar.whole.has(side) || !isListOfMany(rows)) return allOf(rows);
  const first = firstOf(rows, FIRST_SHOWN);
  const shown = withThoseAbove(
    rows,
    ({ chat: { id } }) =>
      first.has(id) ||
      soFar.chats.has(id) ||
      changed.has(id) ||
      lit?.chatId === id,
  );
  const together = rows.findIndex((row, at) => shown.at(at) !== row);
  return together === -1
    ? allOf(rows)
    : {
        rows: shown,
        more: countChats(rows) - countChats(shown),
        last: shown[together - 1].chat.id,
      };
}

/**
 * The rows that are `kept`, each with the chats it stands under. Without them it
 * would seem to stand under the chat that is shown before it.
 */
function withThoseAbove(
  rows: readonly BeforeNowRow[],
  kept: (row: BeforeNowRow) => boolean,
): readonly BeforeNowRow[] {
  const shown: BeforeNowRow[] = [];
  let depth = 0;
  for (const row of rows.toReversed()) {
    if (!kept(row) && row.depth >= depth) continue;
    shown.push(row);
    depth = row.depth;
  }
  return shown.reverse();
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
  const closed = listsOf(state, pairs).filter(
    ({ topId, rows }) =>
      !state.open.has(topId) && rows.some(({ chat }) => chat.id === chatId),
  );
  if (closed.length === 0) return state;
  const open = new Map(state.open);
  for (const { topId } of closed) open.set(topId, JUST_OPENED);
  return { ...state, open };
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

/**
 * `state` that holds on to what `pairs` shows: whether Before has folds, and the
 * chats of each open list. `areWhole` says that no chat is still to come.
 */
export function withSeen(
  state: BeforeNowState,
  pairs: readonly BeforeNowPair[],
  areWhole: boolean,
): BeforeNowState {
  if (pairs.length === 0) return state;
  const folds = foldsBefore(state, pairs);
  const told = folds || areWhole ? folds : state.foldsBefore;
  const open = new Map(state.open);
  let isNew = told !== state.foldsBefore;
  for (const list of listsOf(state, pairs)) {
    const soFar = open.get(list.topId);
    // One without a chat can get its first ones later: it has shown nothing yet.
    if (soFar === undefined || list.rows.length === 0) continue;
    const { rows, more } = shownRows(state, list);
    const chats = new Set([...soFar.chats, ...rows.map(({ chat }) => chat.id)]);
    const whole = new Set(soFar.whole);
    if (more === 0) whole.add(list.side);
    if (chats.size === soFar.chats.size && whole.size === soFar.whole.size)
      continue;
    open.set(list.topId, { chats, whole });
    isNew = true;
  }
  return isNew ? { ...state, open, foldsBefore: told } : state;
}

/** Opens or folds a list. One that is opened again shows its first chats. */
export function withToggled(
  state: BeforeNowState,
  { topId }: OpenableList,
): BeforeNowState {
  const open = new Map(state.open);
  if (!open.delete(topId)) open.set(topId, JUST_OPENED);
  return { ...state, open };
}

/** Shows the next chats of an open list. */
export function withMoreShown(
  state: BeforeNowState,
  asked: OpenableList,
): BeforeNowState {
  const soFar = state.open.get(asked.topId) ?? JUST_OPENED;
  const shown = new Set(shownRows(state, asked).rows);
  const next = firstOf(
    asked.rows.filter((row) => !shown.has(row)),
    MORE_AT_ONCE,
  );
  return {
    ...state,
    open: new Map(state.open).set(asked.topId, {
      ...soFar,
      chats: new Set([...soFar.chats, ...next]),
    }),
  };
}
