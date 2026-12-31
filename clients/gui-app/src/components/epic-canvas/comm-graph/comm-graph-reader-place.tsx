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
  private bottom: {
    readonly row: Element;
    readonly gap: number;
    scrollTop: number;
  } | null = null;
  private observer: ResizeObserver | null = null;
  private readonly watched = new Set<Element>();

  override componentWillUnmount(): void {
    this.release();
  }

  private release(): void {
    this.props.list.current?.removeAttribute("data-holding-bottom");
    this.observer?.disconnect();
    this.observer = null;
    this.watched.clear();
    this.bottom = null;
  }

  openAtNewest(list: HTMLElement): void {
    list.scrollTop = list.scrollHeight;
    this.holdNewest(list);
  }

  private holdNewest(list: HTMLElement): void {
    const row = list.lastElementChild;
    if (row === null) return;
    // Empty space in a short thread can fill with new messages.
    const gap =
      list.clientHeight === 0 || list.scrollHeight <= list.clientHeight
        ? 0
        : list.clientHeight - edgeInList(list, row, "bottom");
    this.bottom = { row, gap, scrollTop: list.scrollTop };
    // Let the browser anchor ordinary readers. While we own the bottom,
    // exclude the children so native anchoring cannot look like a scroll.
    list.setAttribute("data-holding-bottom", "");
    this.observer ??= new ResizeObserver(() => {
      if (this.stillReading(list)) this.restoreBottom(list);
    });
    this.observer.observe(list);
    this.watchThrough(list, row);
  }

  private watchThrough(list: HTMLElement, row: Element): void {
    const observer = this.observer;
    if (observer === null) return;
    for (const child of this.watched) {
      if (child.parentElement !== list) {
        observer.unobserve(child);
        this.watched.delete(child);
      }
    }
    for (const child of list.children) {
      if (!this.watched.has(child)) {
        observer.observe(child, { box: "border-box" });
        this.watched.add(child);
      }
      if (child === row) break;
    }
  }

  /** A smaller scroll range can clamp our write before its event arrives. */
  private stillReading(list: HTMLElement): boolean {
    const held = this.bottom;
    if (held === null) return false;
    const { scrollTop } = list;
    if (held.scrollTop === scrollTop) return true;
    // Only the extents are rounded. Keep the read-back comparison exact.
    const end = Math.max(0, list.scrollHeight - list.clientHeight);
    if (
      Math.abs(scrollTop - end) <= 1 &&
      (held.scrollTop > end || held.row === list.lastElementChild)
    ) {
      held.scrollTop = scrollTop;
      return true;
    }
    this.release();
    return false;
  }

  /** A queued event at the position we wrote must not select a newer row. */
  onScroll(list: HTMLElement, atEnd: boolean): boolean {
    if (this.stillReading(list)) return true;
    if (atEnd) this.holdNewest(list);
    return false;
  }

  private restoreBottom(list: HTMLElement): void {
    const held = this.bottom;
    if (held === null || list.clientHeight === 0) return;
    const delta =
      edgeInList(list, held.row, "bottom") + held.gap - list.clientHeight;
    // scrollTop is clamped and may be rounded by the browser.
    if (Math.abs(delta) > 1) list.scrollTop += delta;
    held.scrollTop = list.scrollTop;
  }

  override getSnapshotBeforeUpdate({
    edge,
    reading,
  }: CommGraphReaderPlaceProps): ReaderPlace | null {
    const list = this.props.list.current;
    if (list === null) return null;
    const rows = commGraphRowsOfList(list);
    // Resizing can put the held row entirely below the viewport before
    // either the resize notification or a pending text commit.
    if (this.stillReading(list) && this.bottom !== null) {
      const index = rows.indexOf(this.bottom.row);
      if (index >= 0) {
        const offset = edgeInList(list, this.bottom.row, "bottom");
        return { rows, index, edge: "bottom", offset };
      }
    }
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

  // A replay step can replace the last row without moving the scrollbar.
  // Measure its own gap now, since there may be no scroll event.
  private holdReplacement(list: HTMLElement): void {
    const { edge, reading } = this.props;
    if (
      edge === "bottom" &&
      list.scrollHeight - list.clientHeight - list.scrollTop <= 1 &&
      commGraphRowsOfList(list).at(reading) === list.lastElementChild
    ) {
      this.holdNewest(list);
    }
  }

  override componentDidUpdate(
    previous: CommGraphReaderPlaceProps,
    _state: unknown,
    place: ReaderPlace | null | undefined,
  ): void {
    const { reading } = this.props;
    const list = this.props.list.current;
    if (list === null || place === null || place === undefined) return;
    const { edge, index, offset, rows } = place;
    const changed = previous.children !== this.props.children;
    if (this.bottom !== null && list.contains(this.bottom.row)) {
      this.restoreBottom(list);
      if (changed) this.watchThrough(list, this.bottom.row);
    } else {
      const lostBottom = this.bottom !== null;
      if (lostBottom) this.release();
      const left = rows.find(
        (candidate, at) => at >= index && list.contains(candidate),
      );
      if (left === undefined && reading === 0) {
        list.scrollTop = 0;
      } else {
        const row = left ?? commGraphRowsOfList(list).at(reading);
        if (row === undefined) return;
        list.scrollTop += edgeInList(list, row, edge) - offset;
      }
      if (lostBottom) this.holdReplacement(list);
    }
    // Even if the browser held the row still, measuring a preview can move
    // it on the next render. Join that render once. Our own update keeps
    // the same children, so it cannot schedule another.
    if (changed) this.forceUpdate();
  }

  override render(): ReactNode {
    return this.props.children;
  }
}
