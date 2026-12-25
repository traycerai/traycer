import {
  Fragment,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  defaultRangeExtractor,
  observeElementOffset,
  useVirtualizer,
  type Range,
} from "@tanstack/react-virtual";
import type { GitChangedFile } from "@traycer/protocol/host";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import type { GitListScrollerValue } from "./git-list-scroller-context";

const FINE_POINTER_ROW_PX = 24;
const COARSE_POINTER_ROW_PX = 44;
const ROWS_BEYOND_THE_EDGE = 8;
/** A longer list draws only the rows near the screen. */
const WINDOWED_LIST_MIN_FILES = 101;

function estimateRowHeight(): number {
  return isCoarsePointer() ? COARSE_POINTER_ROW_PX : FINE_POINTER_ROW_PX;
}

function readPlace(
  list: HTMLElement | null,
  scroller: HTMLElement | null,
  setTop: (top: number) => void,
  setRowHeight: (height: number) => void,
): void {
  // A hidden panel has no layout to read.
  if (list === null || scroller === null || scroller.clientHeight === 0) {
    return;
  }
  const offset =
    list.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  setTop(offset + scroller.scrollTop);
  // A row's height follows the interface's font size, so it is read, not
  // assumed, for the rows not drawn yet.
  const row = list.querySelector(":scope > [data-index]");
  if (row !== null) setRowHeight(row.getBoundingClientRect().height);
}

/**
 * The room of rows out of sight. A block of its own, because the browser stops
 * holding the view in place when the row it holds changes its own margin.
 */
function Spacer(props: { readonly height: number }): ReactNode {
  return (
    <div
      aria-hidden
      // Scroll anchoring must hold on to a row, never an empty block.
      className="[overflow-anchor:none]"
      style={{ height: props.height }}
    />
  );
}

/**
 * A list that the panel's scroller scrolls along with its headers and the lists
 * around it. A short one draws every row. A long one draws the rows near the
 * screen and stands spacers in for the rest, so the drawn rows stay in the
 * page's own flow. One component does both: a list that crosses the line keeps
 * its rows, and with them the focus and the view.
 */
export function GitWindowedFileRows(props: {
  readonly files: ReadonlyArray<GitChangedFile>;
  readonly listScroller: GitListScrollerValue;
  readonly renderRow: (index: number, file: GitChangedFile) => ReactNode;
}): ReactNode {
  "use no memo";
  const { files } = props;
  const { scroller, content } = props.listScroller;
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const long = files.length >= WINDOWED_LIST_MIN_FILES;
  // How far below the top of the scroller's content this list begins.
  const [top, setTop] = useState(0);
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  // Under a finger or a mouse button: a row being dragged has to stay on the
  // page until it is dropped, wherever focus and the view go meanwhile.
  const [pressedPath, setPressedPath] = useState<string | null>(null);
  const indexByPath = useMemo(
    () => new Map(files.map((file, index) => [file.path, index])),
    [files],
  );
  // The files that were near the screen at the last two commits.
  const nearRef = useRef<ReadonlyArray<ReadonlyArray<string>>>([[], []]);
  // The ends of the list, so Tab from a header reaches its first or last file,
  // and the focused row with its neighbours, so focus survives scrolling away
  // and Tab goes on to the next file. The files that were near the screen are
  // drawn once more, so the row the browser holds in place is still there when
  // many rows are added above it.
  const rangeExtractor = (range: Range): number[] => {
    const indexes = new Set(defaultRangeExtractor(range));
    const kept = [0, files.length - 1];
    const focused = indexByPath.get(focusedPath ?? "");
    if (focused !== undefined) kept.push(focused - 1, focused, focused + 1);
    for (const path of [pressedPath, ...nearRef.current.flat()]) {
      const index = indexByPath.get(path ?? "");
      if (index !== undefined) kept.push(index);
    }
    for (const index of kept) {
      if (index >= 0 && index < files.length) indexes.add(index);
    }
    return [...indexes].sort((a, b) => a - b);
  };
  // Both are asked for once per file whenever the virtualizer lays the list
  // out again, which a new key function makes it do on every render.
  const getItemKey = useCallback((index: number) => files[index].path, [files]);
  const [readRowHeight, setReadRowHeight] = useState<number | null>(null);
  const rowHeight = readRowHeight ?? estimateRowHeight();
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: files.length,
    enabled: long,
    getItemKey,
    getScrollElement: () => scroller,
    estimateSize: () => rowHeight,
    scrollMargin: top,
    // A list that has just grown long is already inside a measured scroller.
    initialRect: { width: 0, height: scroller?.clientHeight ?? 0 },
    // A list mounted partway down, such as a section opened again.
    initialOffset: () => scroller?.scrollTop ?? 0,
    // The scroller belongs to every header and list in it, and the browser's
    // scroll anchoring holds the view, so no one list ever writes to it.
    scrollToFn: () => undefined,
    overscan: ROWS_BEYOND_THE_EDGE,
    rangeExtractor,
    // A hidden panel reads as scrolled to the top, and comes back where it was.
    observeElementOffset: (instance, callback) =>
      observeElementOffset(instance, (offset, isScrolling) => {
        const hidden = instance.scrollElement?.clientHeight === 0;
        callback(
          hidden ? (instance.scrollOffset ?? offset) : offset,
          isScrolling,
        );
      }),
    // Unrounded: at most font sizes a row is not a whole number of pixels, and
    // the spacers have to add up to what the rows in the flow take. A hidden
    // panel measures every row as zero.
    measureElement: (element) =>
      element.getBoundingClientRect().height || rowHeight,
  });

  useLayoutEffect(() => {
    // A short list draws every row. In the commit where it grows long it draws
    // those once more, so focus and the view hold while it finds its place.
    if (!long) {
      const drawn = files.map((file) => file.path);
      nearRef.current = [drawn, drawn];
      return;
    }
    const { range } = virtualizer;
    if (range === null) return;
    nearRef.current = [
      nearRef.current[1],
      files
        .slice(range.startIndex, range.endIndex + 1)
        .map((file) => file.path),
    ];
  });
  // With each new set of files, and whenever something above grows or shrinks
  // without rendering this list.
  useLayoutEffect(() => {
    if (long) readPlace(list, scroller, setTop, setReadRowHeight);
  }, [files, long, list, scroller]);
  useLayoutEffect(() => {
    if (!long || content === null) return;
    const observer = new ResizeObserver(() => {
      readPlace(list, scroller, setTop, setReadRowHeight);
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [long, content, list, scroller]);

  useLayoutEffect(() => {
    virtualizer.measure();
  }, [readRowHeight, virtualizer]);

  const rows = long
    ? virtualizer.getVirtualItems()
    : files.map((_, index) => ({ index, start: 0, end: 0 }));
  let drawnTo = long ? top : 0;
  return (
    <div ref={setList} role="list" data-testid="git-flat-file-list">
      {rows.map((row) => {
        const file = files[row.index];
        const gap = row.start - drawnTo;
        drawnTo = row.end;
        return (
          <Fragment key={file.path}>
            {gap > 0 ? <Spacer height={gap} /> : null}
            <div
              ref={long ? virtualizer.measureElement : undefined}
              // Says which file of how many, also for the rows not drawn.
              role="listitem"
              aria-setsize={files.length}
              aria-posinset={row.index + 1}
              data-index={row.index}
              onPointerDown={() => {
                setPressedPath(file.path);
                const held = new AbortController();
                const release = (): void => {
                  held.abort();
                  setPressedPath(null);
                };
                const options = { signal: held.signal };
                window.addEventListener("pointerup", release, options);
                window.addEventListener("pointercancel", release, options);
              }}
              onFocus={() => setFocusedPath(file.path)}
              onBlur={(event) => {
                // Focus on its way to another row: letting go here would take
                // that row away before focus reaches it.
                if (list?.contains(event.relatedTarget)) return;
                // A window losing focus blurs the row but leaves it active.
                if (document.activeElement === event.target) return;
                setFocusedPath((current) =>
                  current === file.path ? null : current,
                );
              }}
            >
              {props.renderRow(row.index, file)}
            </div>
          </Fragment>
        );
      })}
      {/* With no layout, as in a hidden panel, no row is drawn and this holds
          the height of the whole list. */}
      {long ? (
        <Spacer height={virtualizer.getTotalSize() - (drawnTo - top)} />
      ) : null}
    </div>
  );
}
