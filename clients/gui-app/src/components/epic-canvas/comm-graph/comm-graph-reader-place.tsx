import { Component, type ReactNode, type RefObject } from "react";

interface CommGraphReaderPlaceProps {
  /** The scrolling list whose children are the rows. */
  readonly list: RefObject<HTMLDivElement | null>;
  readonly children: ReactNode;
}

interface ReaderPlace {
  /** The first row in view, and every drawn row after it. */
  readonly rows: ReadonlyArray<Element>;
  /** Where the first of them starts, from the top of the list. */
  readonly top: number;
}

function topInList(list: HTMLElement, row: Element): number {
  return row.getBoundingClientRect().top - list.getBoundingClientRect().top;
}

/**
 * Keeps the reader on the row they are on while rows come and go around it. If
 * that row itself leaves, the next one still drawn takes its place.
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
    const listTop = list.getBoundingClientRect().top;
    const rows = Array.from(list.children);
    const first = rows.findIndex(
      (row) => row.getBoundingClientRect().bottom > listTop,
    );
    if (first === -1) return null;
    return { rows: rows.slice(first), top: topInList(list, rows[first]) };
  }

  override componentDidUpdate(
    previous: CommGraphReaderPlaceProps,
    _state: unknown,
    place: ReaderPlace | null | undefined,
  ): void {
    // A new row measures its text as it mounts and can change height in the
    // next render. Taking part in that render keeps the place through it too;
    // its props are these ones, so it asks for no other.
    if (previous !== this.props) this.forceUpdate();
    const list = this.props.list.current;
    if (list === null || place === null || place === undefined) return;
    const row = place.rows.find((candidate) => list.contains(candidate));
    if (row === undefined) return;
    list.scrollTop += topInList(list, row) - place.top;
  }

  override render(): ReactNode {
    return this.props.children;
  }
}
