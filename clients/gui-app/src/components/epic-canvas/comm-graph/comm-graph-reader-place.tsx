import { Component, type ReactNode, type RefObject } from "react";
import {
  commGraphFirstInView,
  commGraphRowsOfList,
} from "@/components/epic-canvas/comm-graph/comm-graph-rows-in-view";
import type { CommGraphRowEdge } from "@/lib/comm-graph/comm-graph-drawn-rows";

interface CommGraphReaderPlaceProps {
  /** The scrolling list whose children are the rows, and notes. */
  readonly list: RefObject<HTMLDivElement | null>;
  /** Which of the rows the reader is on. */
  readonly reading: number;
  /** Which edge of it is kept in place. */
  readonly edge: CommGraphRowEdge;
  readonly children: ReactNode;
}

interface ReaderPlace {
  /** Every drawn row, from the top. */
  readonly rows: ReadonlyArray<Element>;
  /** Which of them is kept in place, and by which edge. */
  readonly index: number;
  readonly edge: CommGraphRowEdge;
  /** Where that edge is, from the top of the list. */
  readonly offset: number;
}

function edgeInList(
  list: HTMLElement,
  row: Element,
  edge: CommGraphRowEdge,
): number {
  return row.getBoundingClientRect()[edge] - list.getBoundingClientRect().top;
}

function isInView(list: HTMLElement, row: Element): boolean {
  return (
    edgeInList(list, row, "bottom") > 0 &&
    edgeInList(list, row, "top") < list.clientHeight
  );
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
 * Keeps the row the reader is on in place while rows come and go around it, or
 * grow as their texts come in. If it leaves, the next one still drawn takes its
 * place, or else the one the reader is on from then on. The very first row is
 * then shown with the notes above it, which can say where the others are.
 *
 * Not every browser does this by itself, and none does at the top of the list,
 * which is where older rows are added.
 *
 * A class because `getSnapshotBeforeUpdate` is the one place React reads the
 * DOM before a commit changes it. Remembering the place from the last scroll
 * event instead would undo whatever the reader scrolled since. Where that took
 * their row out of view, it is the first in view that stays.
 */
export class CommGraphReaderPlace extends Component<
  CommGraphReaderPlaceProps,
  unknown,
  ReaderPlace | null
> {
  override getSnapshotBeforeUpdate({
    edge,
    reading,
  }: CommGraphReaderPlaceProps): ReaderPlace | null {
    const list = this.props.list.current;
    if (list === null) return null;
    const rows = commGraphRowsOfList(list);
    const row = rows.at(reading);
    if (row !== undefined && isInView(list, row)) {
      const offset = edgeInList(list, row, edge);
      return { rows, index: reading, edge, offset };
    }
    const first = commGraphFirstInView(list, rows);
    if (first === rows.length) return null;
    const offset = edgeInList(list, rows[first], "top");
    return { rows, index: first, edge: "top", offset };
  }

  override componentDidUpdate(
    _previous: CommGraphReaderPlaceProps,
    _state: unknown,
    place: ReaderPlace | null | undefined,
  ): void {
    const { reading } = this.props;
    const list = this.props.list.current;
    if (list === null || place === null || place === undefined) return;
    const { edge, index, offset, rows } = place;
    const left = rows.find(
      (candidate, at) => at >= index && list.contains(candidate),
    );
    if (left === undefined && reading === 0) {
      list.scrollTop = 0;
      return;
    }
    const row = left ?? commGraphRowsOfList(list).at(reading);
    if (row === undefined) return;
    const moved = edgeInList(list, row, edge) - offset;
    list.scrollTop += moved;
    // A row measures its text as that comes in and can change height in the next
    // render. Above the reader's row that moves it, so this takes part in that
    // render too, which moves nothing further and so asks for no other.
    if (Math.abs(moved) >= 1 || !sameRowsBefore(list, row, rows)) {
      this.forceUpdate();
    }
  }

  override render(): ReactNode {
    return this.props.children;
  }
}
