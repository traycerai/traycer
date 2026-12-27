import {
  createContext,
  use,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import type { BeforeNowPair } from "@/components/migration-lesson/before-now-pairs";

/** How the list of the wait stands on the screen. */
export interface ListPlace {
  /** How far the view is scrolled, and the list in it. */
  readonly view: number;
  readonly list: number;
  /** Where the visible part starts, from the start of the list. */
  readonly top: number;
  /** Where each row of Before ends, from the start of the list and in its order. */
  readonly ends: ReadonlyMap<string, number>;
}

/** Hands that over to the lesson, whose list is another one. */
export const ListPlaceContext =
  createContext<RefObject<ListPlace | null> | null>(null);

/**
 * Leaves the row at the top of the visible part where it is when the `pairs` of
 * the wait change, and when the lesson takes the place of the wait: that one
 * gives `null`, and goes on alone from there.
 */
export function useListPlace(pairs: readonly BeforeNowPair[] | null): {
  readonly viewRef: RefObject<HTMLDivElement | null>;
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly onScroll: () => void;
} {
  const placeRef = use(ListPlaceContext);
  const viewRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const view = viewRef.current;
    const list = listRef.current;
    if (placeRef === null || view === null || list === null) return;
    const ends = endsOfRows(list);
    const last = placeRef.current;
    if (last !== null) {
      const way = wayOfTopRow(last, ends);
      if (pairs === null) view.scrollTop = last.view;
      // Untouched where nothing moved: a write ends a scroll that is under way.
      if (pairs === null || way !== 0) list.scrollTop = last.list + way;
    }
    placeRef.current =
      pairs === null ? null : { ...scrollOf(view, list), ends };
  }, [placeRef, pairs]);
  return {
    viewRef,
    listRef,
    onScroll: () => {
      const view = viewRef.current;
      const list = listRef.current;
      const last = placeRef?.current ?? null;
      if (placeRef === null || last === null) return;
      if (view === null || list === null) return;
      placeRef.current = { ...scrollOf(view, list), ends: last.ends };
    },
  };
}

function scrollOf(
  view: HTMLElement,
  list: HTMLElement,
): Omit<ListPlace, "ends"> {
  // A short window scrolls the view too, and the start of the list out of it.
  const hidden =
    view.getBoundingClientRect().top - list.getBoundingClientRect().top;
  return {
    view: view.scrollTop,
    list: list.scrollTop,
    top: list.scrollTop + Math.max(0, hidden),
  };
}

function endsOfRows(list: HTMLElement): ReadonlyMap<string, number> {
  const ends = new Map<string, number>();
  for (const row of list.querySelectorAll<HTMLElement>("[data-old-row]")) {
    ends.set(row.dataset.oldRow ?? "", endOf(row, list));
  }
  return ends;
}

/** By the layout, not by the box on the screen: the window opens with a zoom. */
function endOf(row: HTMLElement, list: HTMLElement): number {
  let end = row.offsetHeight;
  let at: Element | null = row;
  while (at instanceof HTMLElement && at !== list) {
    end += at.offsetTop;
    at = at.offsetParent;
  }
  return end;
}

/** How far the first row in sight has moved, or the next one that is left. */
function wayOfTopRow(
  last: ListPlace,
  ends: ReadonlyMap<string, number>,
): number {
  for (const [chatId, end] of last.ends) {
    const now = ends.get(chatId);
    if (end > last.top && now !== undefined) return now - end;
  }
  return 0;
}
