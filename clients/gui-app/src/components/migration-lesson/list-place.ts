import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import type { BeforeNowPair } from "@/components/migration-lesson/before-now-pairs";
import type { BeforeNowSide } from "@/components/migration-lesson/before-now-state";

/** How the list of the wait stands on the screen. */
export interface ListPlace {
  /** The side in sight on a phone, `null` where both are. */
  readonly side: BeforeNowSide | null;
  /** How far the view is scrolled, and the list in it. */
  readonly view: number;
  readonly list: number;
  /** Where the visible part starts, from the start of the list. */
  readonly top: number;
  /** Each row of Before, or of that side, from the start of the list and in its order. */
  readonly rows: ReadonlyMap<string, RowPlace>;
}

interface RowPlace {
  readonly start: number;
  readonly end: number;
}

/** Where names stand that never had a place. */
const START: ListPlace = {
  side: null,
  view: 0,
  list: 0,
  top: 0,
  rows: new Map(),
};

/** Hands that over to the lesson, whose list is another one. */
export const ListPlaceContext =
  createContext<RefObject<ListPlace | null> | null>(null);

/**
 * Leaves the row at the top of the visible part where it is when the `pairs` of
 * the wait change, and when the lesson takes the place of the wait: that one
 * gives `null`, and goes on alone from there. The grey shapes of no pairs have no
 * place: the last one with names stays.
 */
export function useListPlace(pairs: readonly BeforeNowPair[] | null): {
  readonly viewRef: RefObject<HTMLDivElement | null>;
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly onScroll: () => void;
} {
  const viewRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const onScroll = useKeptPlace(viewRef, listRef, pairs, null);
  return { viewRef, listRef, onScroll };
}

/**
 * The same on a phone, where the window scrolls as a whole and shows one `side`.
 * The ref goes on what holds the rows.
 */
export function useWindowPlace(
  pairs: readonly BeforeNowPair[] | null,
  side: BeforeNowSide,
): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  const windowRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    windowRef.current =
      ref.current?.closest<HTMLElement>('[data-slot="dialog-content"]') ?? null;
  }, []);
  const onScroll = useKeptPlace(windowRef, windowRef, pairs, side);
  useEffect(() => {
    const scroller = windowRef.current;
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller?.removeEventListener("scroll", onScroll);
    };
  }, [onScroll]);
  return ref;
}

function useKeptPlace(
  viewRef: RefObject<HTMLElement | null>,
  listRef: RefObject<HTMLElement | null>,
  pairs: readonly BeforeNowPair[] | null,
  side: BeforeNowSide | null,
): () => void {
  const placeRef = use(ListPlaceContext);
  /** Whether the names in this list have their place. */
  const isPlaced = useRef(false);
  useLayoutEffect(() => {
    const view = viewRef.current;
    const list = listRef.current;
    if (placeRef === null || view === null || list === null) return;
    if (pairs?.length === 0) {
      isPlaced.current = false;
      return;
    }
    const rows = placesOfRows(list);
    const kept = placeRef.current;
    const last = kept?.side === side ? kept : START;
    const way = wayOfTopRow(last, rows);
    // A phone's window without a place stays where its tabs and a press put it.
    const isToPlace = !isPlaced.current && (side === null || last !== START);
    if (isToPlace) view.scrollTop = last.view;
    // Untouched where nothing moved: a write ends a scroll that is under way.
    if (isToPlace || way !== 0) {
      list.scrollTop = last.list + way;
      // The list stops at its ends: the view around it goes the rest.
      const rest = last.list + way - list.scrollTop;
      if (rest !== 0) view.scrollTop += rest;
    }
    isPlaced.current = true;
    placeRef.current =
      pairs === null ? null : { side, ...scrollOf(view, list), rows };
  }, [viewRef, listRef, placeRef, pairs, side]);
  return useCallback(() => {
    const view = viewRef.current;
    const list = listRef.current;
    const last = placeRef?.current ?? null;
    if (placeRef === null || last === null || !isPlaced.current) return;
    if (view === null || list === null) return;
    placeRef.current = { ...last, ...scrollOf(view, list) };
  }, [viewRef, listRef, placeRef]);
}

function scrollOf(
  view: HTMLElement,
  list: HTMLElement,
): Omit<ListPlace, "side" | "rows"> {
  // A short window scrolls the view too, and the start of the list out of it.
  const hidden =
    view.getBoundingClientRect().top - list.getBoundingClientRect().top;
  return {
    view: view.scrollTop,
    list: list.scrollTop,
    top: list.scrollTop + Math.max(0, hidden),
  };
}

function placesOfRows(list: HTMLElement): ReadonlyMap<string, RowPlace> {
  const rows = new Map<string, RowPlace>();
  for (const row of list.querySelectorAll<HTMLElement>("[data-old-row]")) {
    const start = startOf(row, list);
    rows.set(row.dataset.oldRow ?? "", {
      start,
      end: start + row.offsetHeight,
    });
  }
  return rows;
}

/** By the layout, not by the box on the screen: the window opens with a zoom. */
function startOf(row: HTMLElement, list: HTMLElement): number {
  let start = 0;
  let at: Element | null = row;
  while (at instanceof HTMLElement && at !== list) {
    start += at.offsetTop;
    at = at.offsetParent;
  }
  return start;
}

/**
 * How far the start of the first row in sight has moved, or of the next one that
 * is left. Its end tells less: a row on another step has another height.
 */
function wayOfTopRow(
  last: ListPlace,
  rows: ReadonlyMap<string, RowPlace>,
): number {
  // At the start of a phone's window its title is in sight, and stays.
  if (last.side !== null && last.view === 0) return 0;
  for (const [chatId, { start, end }] of last.rows) {
    const now = rows.get(chatId);
    if (end > last.top && now !== undefined) return now.start - start;
  }
  return 0;
}
