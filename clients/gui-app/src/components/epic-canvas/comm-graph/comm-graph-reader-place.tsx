import { Component, type ReactNode, type RefObject } from "react";
import {
  commGraphFirstInView,
  commGraphRowsOfList,
} from "@/components/epic-canvas/comm-graph/comm-graph-rows-in-view";

interface CommGraphReaderPlaceProps {
  /** The scrolling list whose children are the rows, and notes. */
  readonly list: RefObject<HTMLDivElement | null>;
  /** Which row to show the reader if none of those from theirs on is left. */
  readonly reading: number;
  readonly children: ReactNode;
}

interface ReaderPlace {
  /** Every drawn row, from the top. */
  readonly rows: ReadonlyArray<Element>;
  /** Which of them is the first in view. */
  readonly first: number;
  /** Where that one starts, from the top of the list. */
  readonly top: number;
}

function topInList(list: HTMLElement, row: Element): number {
  return row.getBoundingClientRect().top - list.getBoundingClientRect().top;
}

/** Whether the rows above `row` are the first of `rows`, as they were. */
function sameRowsBefore(
  list: HTMLElement,
  row: Element,
  rows: ReadonlyArray<Element>,
): boolean {
  const drawn = commGraphRowsOfList(list);
  const above = drawn.slice(0, drawn.indexOf(row));
  return above.every((candidate, index) => candidate === rows[index]);
}

/**
 * Keeps the reader on the row they are on while rows come and go around it. If
 * that row itself leaves, the next one still drawn takes its place, or else the
 * one at `reading`. The very first row is then shown with the notes above it,
 * which can say where the others are.
 *
 * Not every browser does this by itself, and none does at the top of the list,
 * which is where older rows are added.
 *
 * A class because `getSnapshotBeforeUpdate` is the one place React reads the
 * DOM before a commit changes it. Remembering the place from the last scroll
 * event instead would undo whatever the reader scrolled since.
 */
export class CommGraphReaderPlace extends Component<
  CommGraphReaderPlaceProps,
  unknown,
  ReaderPlace | null
> {
  override getSnapshotBeforeUpdate(): ReaderPlace | null {
    const list = this.props.list.current;
    if (list === null) return null;
    const rows = commGraphRowsOfList(list);
    const first = commGraphFirstInView(list, rows);
    if (first === rows.length) return null;
    return { rows, first, top: topInList(list, rows[first]) };
  }

  override componentDidUpdate(
    _previous: CommGraphReaderPlaceProps,
    _state: unknown,
    place: ReaderPlace | null | undefined,
  ): void {
    const { reading } = this.props;
    const list = this.props.list.current;
    if (list === null || place === null || place === undefined) return;
    const { first, rows, top } = place;
    const left = rows.find(
      (candidate, index) => index >= first && list.contains(candidate),
    );
    const row = left ?? commGraphRowsOfList(list).at(reading);
    if (row === undefined) return;
    if (left === undefined && reading === 0) list.scrollTop = 0;
    else list.scrollTop += topInList(list, row) - top;
    // A new row measures its text as it mounts and can change height in the
    // next render. Above the reader's row that moves it, so this takes part in
    // that render too, which brings no row and so asks for no other.
    if (!sameRowsBefore(list, row, rows)) this.forceUpdate();
  }

  override render(): ReactNode {
    return this.props.children;
  }
}
