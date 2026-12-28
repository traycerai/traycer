import {
  createContext,
  use,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import type { BeforeNowPair } from "@/components/migration-lesson/before-now-pairs";
import type { BeforeNowState } from "@/components/migration-lesson/before-now-state";

/** How the list of the wait stands on the screen. */
export interface ListPlace {
  /** How far the view is scrolled, and the list in it. */
  readonly view: number;
  readonly list: number;
  /** Where the visible part starts, from the start of the list. */
  readonly top: number;
  /** Each row of Before, or of a phone's side, from the start of the list and in its order. */
  readonly rows: ReadonlyMap<string, RowPlace>;
}

/** What moves the rows of the wait. */
export interface DrawnWait {
  readonly pairs: readonly BeforeNowPair[];
  readonly state: BeforeNowState;
}

interface RowPlace {
  readonly start: number;
  readonly end: number;
}

/** Where names stand that never had a place. */
const START: ListPlace = { view: 0, list: 0, top: 0, rows: new Map() };

/**
 * The rows an empty block stands for, from its top. A long list has them only
 * where they are in sight.
 */
export const rowsOutOfSight = new WeakMap<
  Element,
  (rem: number) => readonly {
    /** `null` for a row that tells no chat's place. */
    readonly chatId: string | null;
    readonly height: number;
  }[]
>();

/** Hands that over to the lesson, whose list is another one. */
export const ListPlaceContext =
  createContext<RefObject<ListPlace | null> | null>(null);

/**
 * Leaves the row at the top of the visible part where it is when the pairs of the
 * `wait` change, and when the lesson takes the place of the wait: that one gives
 * `null`, and goes on alone from there. A pressed chat stays where it is too, also
 * when that opens a list of workers above it. The grey shapes of no pairs have no
 * place: the last one with names stays.
 */
export function useListPlace(wait: DrawnWait | null): {
  readonly viewRef: RefObject<HTMLDivElement | null>;
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly onScroll: () => void;
} {
  const placeRef = use(ListPlaceContext);
  const viewRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** Whether the names in this list have their place. */
  const isPlaced = useRef(false);
  const pairs = wait?.pairs ?? null;
  const lit = wait?.state.lit ?? null;
  const open = wait?.state.open ?? null;
  const whole = wait?.state.whole ?? null;
  const drawn = useRef({ pairs, lit });
  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = { pairs, lit };
    const view = viewRef.current;
    const list = listRef.current;
    if (placeRef === null || view === null || list === null) return;
    if (pairs?.length === 0) {
      isPlaced.current = false;
      return;
    }
    const rows = placesOfRows(list);
    const last = placeRef.current ?? START;
    let way = 0;
    if (before.pairs !== pairs || !isPlaced.current) {
      way = wayOfTopRow(last, rows);
    } else if (before.lit !== lit && lit !== null) {
      way = wayOfRow(last, rows, lit.chatId);
    }
    if (!isPlaced.current) view.scrollTop = last.view;
    // Untouched where nothing moved: a write ends a scroll that is under way.
    if (!isPlaced.current || way !== 0) {
      list.scrollTop = last.list + way;
      // The list stops at its ends: the view around it goes the rest.
      const rest = last.list + way - list.scrollTop;
      if (rest !== 0) view.scrollTop += rest;
    }
    isPlaced.current = true;
    placeRef.current =
      pairs === null ? null : { ...scrollOf(view, list), rows };
  }, [placeRef, pairs, lit, open, whole]);
  return {
    viewRef,
    listRef,
    onScroll: () => {
      const view = viewRef.current;
      const list = listRef.current;
      const last = placeRef?.current ?? null;
      if (placeRef === null || last === null || !isPlaced.current) return;
      if (view === null || list === null) return;
      placeRef.current = { ...scrollOf(view, list), rows: last.rows };
    },
  };
}

function scrollOf(
  view: HTMLElement,
  list: HTMLElement,
): Omit<ListPlace, "rows"> {
  // A short window scrolls the view too, and the start of the list out of it.
  const hidden =
    view.getBoundingClientRect().top - list.getBoundingClientRect().top;
  return {
    view: view.scrollTop,
    list: list.scrollTop,
    top: list.scrollTop + Math.max(0, hidden),
  };
}

export function placesOfRows(list: HTMLElement): ReadonlyMap<string, RowPlace> {
  const rows = new Map<string, RowPlace>();
  const rem = remInPx();
  for (const row of list.querySelectorAll<HTMLElement>(
    "[data-old-row], [data-rows-out-of-sight]",
  )) {
    let start = startOf(row, list);
    const hidden = rowsOutOfSight.get(row)?.(rem);
    if (hidden === undefined) {
      const end = start + row.offsetHeight;
      rows.set(row.dataset.oldRow ?? "", { start, end });
    }
    for (const { chatId, height } of hidden ?? []) {
      const end = start + height;
      if (chatId !== null) rows.set(chatId, { start, end });
      start = end;
    }
  }
  return rows;
}

export function remInPx(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}

/** By the layout, not by the box on the screen: the window opens with a zoom. */
export function startOf(row: HTMLElement, list: HTMLElement): number {
  let start = 0;
  let at: Element | null = row;
  while (at instanceof HTMLElement && at !== list) {
    start += at.offsetTop;
    at = at.offsetParent;
  }
  return start;
}

function wayOfRow(
  last: ListPlace,
  rows: ReadonlyMap<string, RowPlace>,
  chatId: string,
): number {
  const before = last.rows.get(chatId);
  const now = rows.get(chatId);
  return before === undefined || now === undefined
    ? 0
    : now.start - before.start;
}

/**
 * How far the start of the first row in sight has moved, or of the next one that
 * is left. Its end tells less: a row on another step has another height.
 */
export function wayOfTopRow(
  last: Pick<ListPlace, "top" | "rows">,
  rows: ReadonlyMap<string, RowPlace>,
): number {
  for (const [chatId, { start, end }] of last.rows) {
    const now = rows.get(chatId);
    if (end > last.top && now !== undefined) return now.start - start;
  }
  return 0;
}
