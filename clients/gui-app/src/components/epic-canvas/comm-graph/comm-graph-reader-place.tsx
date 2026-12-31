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
  readonly scrollTop: number;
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
  private observer?: ResizeObserver;
  private bottom: {
    row: Element;
    scrollTop: number;
    gap: number;
    width: number;
    height: number;
  } | null = null;

  override componentDidMount(): void {
    const list = this.props.list.current;
    if (list === null) return;
    this.observer = new ResizeObserver(() => {
      this.keepBottom(list, list.scrollTop, true);
    });
    this.observer.observe(list);
  }

  override componentWillUnmount(): void {
    this.observer?.disconnect();
    this.bottom = null;
  }

  private keepBottom(
    list: HTMLElement,
    before: number,
    canPlace: boolean,
  ): void {
    const last = this.bottom;
    this.bottom = null;
    const { edge, reading } = this.props;
    if (edge !== "bottom" || list.clientHeight === 0) return;
    const rows = commGraphRowsOfList(list);
    const row = rows.at(reading);
    if (row === undefined) return;

    const { clientHeight: height, clientWidth: width } = list;
    if (last?.row === row && last.scrollTop === before) {
      // A narrower list can wrap the text too. Restore only the gap left
      // after the browser and the commit have each kept the row in place.
      if (width !== last.width || height !== last.height) {
        list.scrollTop += edgeInList(list, row, "bottom") + last.gap - height;
      }
    } else if (
      !canPlace ||
      row !== rows.at(-1) ||
      list.scrollHeight - height - list.scrollTop > 1
    ) {
      return;
    }
    const gap = height - edgeInList(list, row, "bottom");
    this.bottom = { row, scrollTop: list.scrollTop, gap, width, height };
  }

  override getSnapshotBeforeUpdate({
    edge,
    reading,
  }: CommGraphReaderPlaceProps): ReaderPlace | null {
    const list = this.props.list.current;
    if (list === null) return null;
    const rows = commGraphRowsOfList(list);
    const row = rows.at(reading);
    const { scrollTop } = list;
    if (row !== undefined && isInView(list, row)) {
      const offset = edgeInList(list, row, edge);
      return { rows, index: reading, edge, offset, scrollTop };
    }
    const first = commGraphFirstInView(list, rows);
    if (first === rows.length) return null;
    const offset = edgeInList(list, rows[first], "top");
    return { rows, index: first, edge: "top", offset, scrollTop };
  }

  override componentDidUpdate(
    previous: CommGraphReaderPlaceProps,
    _state: unknown,
    place: ReaderPlace | null | undefined,
  ): void {
    const { reading } = this.props;
    const list = this.props.list.current;
    // A scroll can reach the DOM before it reaches the panel's props.
    // A fallback row cannot inherit the old bottom placement.
    const keptBottom =
      place?.edge === "bottom" &&
      list?.contains(place.rows[place.index]) === true;
    if (!keptBottom) this.bottom = null;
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
    list.scrollTop += edgeInList(list, row, edge) - offset;
    const newChildren = previous.children !== this.props.children;
    this.keepBottom(
      list,
      place.scrollTop,
      newChildren && (keptBottom || previous.edge === "top"),
    );
    // Even if the browser held the row still, measuring a preview can move
    // it on the next render. Join that render once. Our own update keeps
    // the same children, so it cannot schedule another.
    if (newChildren) this.forceUpdate();
  }

  override render(): ReactNode {
    return this.props.children;
  }
}
