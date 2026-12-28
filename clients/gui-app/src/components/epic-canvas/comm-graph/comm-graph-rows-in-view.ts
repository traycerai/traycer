import type { CommGraphRowsInView } from "@/lib/comm-graph/comm-graph-drawn-rows";

/**
 * The rows of the list, without a note that stands among them. The reader is
 * never on a note: rows that come in below it would push away what they read.
 */
export function commGraphRowsOfList(list: HTMLElement): ReadonlyArray<Element> {
  return Array.from(list.children).filter(
    (child) => !child.hasAttribute("data-comm-graph-list-note"),
  );
}

/**
 * The first of `rows` in view, or `rows.length` with none. The rows stand one
 * below the other, so halving finds it by measuring a few of them.
 */
export function commGraphFirstInView(
  list: HTMLElement,
  rows: ReadonlyArray<Element>,
): number {
  const listTop = list.getBoundingClientRect().top;
  let from = 0;
  let to = rows.length;
  while (from < to) {
    const middle = Math.floor((from + to) / 2);
    if (rows[middle].getBoundingClientRect().bottom > listTop) to = middle;
    else from = middle + 1;
  }
  return from;
}

/** What of the list's rows the reader has in view, or `null` with none. */
export function commGraphRowsInView(
  list: HTMLElement,
): CommGraphRowsInView | null {
  const rows = commGraphRowsOfList(list);
  const first = commGraphFirstInView(list, rows);
  if (first === rows.length) return null;
  const { clientHeight, scrollHeight, scrollTop } = list;
  const below = scrollHeight - clientHeight - scrollTop;
  return {
    first,
    isNearTop: scrollTop <= clientHeight,
    isNearBottom: below <= clientHeight,
    isAtBottom: below <= 1,
  };
}
