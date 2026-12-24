import {
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactElement,
  type SetStateAction,
} from "react";

/** How few and how many rows a block has; in between, a row's key ends it. */
const FEWEST_ROWS = 15;
const MOST_ROWS = 40;

/** What a row measures, and the list's width it does so at. */
interface RowHeight {
  readonly px: number;
  readonly width: number;
}

/** Taken for every row until one was drawn: a wide row of the Skills table. */
const NOT_MEASURED: RowHeight = { px: 46, width: 0 };

/**
 * A table's rows, drawn only near the screen: with thousands of them, each
 * letter typed in the search would wait for them all. They stay in the page's
 * own flow, in blocks that keep their height while they are empty. The app's
 * other long lists use `@tanstack/react-virtual`, which gives every row a fixed
 * offset: a heading would no longer stay in view over its rows by itself.
 */
export function RowsNearScreen(props: {
  /** Each with a key of its own. */
  readonly rows: readonly ReactElement[];
  /** The index of a row to draw wherever it is; -1 for none. */
  readonly always: number;
}): ReactElement[] {
  const { rows, always } = props;
  const [listHeight, setListHeight] = useState(NOT_MEASURED);
  const starts = blockStarts(rows);
  return starts.map((start, position) => {
    const block = rows.slice(start, starts[position + 1]);
    return (
      <RowBlock
        key={start === 0 ? "first" : rows[start].key}
        rows={block}
        always={always >= start && always < start + block.length}
        listHeight={listHeight}
        onListHeight={setListHeight}
      />
    );
  });
}

/**
 * Where the blocks begin: at rows picked by their own keys. Counted off by
 * position, a row that comes in would push every later one along, and a row
 * that lands in another block is made anew: it loses the keyboard, and the
 * browser the place to hold for the reader.
 */
function blockStarts(rows: readonly ReactElement[]): readonly number[] {
  const starts: number[] = [];
  rows.forEach((row, index) => {
    const size = index - (starts.at(-1) ?? -MOST_ROWS);
    if (size >= MOST_ROWS || (size >= FEWEST_ROWS && isPicked(row)))
      starts.push(index);
  });
  return starts;
}

/** One row in sixteen, always the same ones. */
function isPicked(row: ReactElement): boolean {
  let hash = 0;
  for (const letter of row.key ?? "")
    hash = (hash * 31 + letter.charCodeAt(0)) % 1_000_003;
  return hash % 16 === 0;
}

function RowBlock(props: {
  readonly rows: readonly ReactElement[];
  readonly always: boolean;
  /** What a row of this list measures, for a block that was not drawn at this width. */
  readonly listHeight: RowHeight;
  readonly onListHeight: Dispatch<SetStateAction<RowHeight>>;
}): ReactElement {
  const { rows, listHeight, onListHeight } = props;
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [ownHeight, setOwnHeight] = useState(NOT_MEASURED);
  useLayoutEffect(() => {
    const block = box.current;
    if (block === null) return;
    // The observer answers after the first paint, which would show no rows.
    if (block.getBoundingClientRect().top <= window.innerHeight) setNear(true);
    const observer = new IntersectionObserver(
      (entries) => {
        const { isIntersecting, boundingClientRect } =
          entries[entries.length - 1];
        const { width, height } = boundingClientRect;
        // While another tab of the app is in front this one has no layout,
        // which is not being far away.
        if (width === 0) return;
        if (block.childElementCount > 0) {
          const measured = { px: height / block.childElementCount, width };
          setOwnHeight(measured);
          // The first block drawn at a width speaks for the others, so the
          // scroll bar does not change under the hand with every block.
          onListHeight((known) => (known.width === width ? known : measured));
        }
        // A focused row stays: without it the keyboard would no longer scroll.
        setNear(isIntersecting || block.contains(document.activeElement));
      },
      {
        root: block.closest("[data-settings-panel-pane]"),
        rootMargin: "100% 0px",
      },
    );
    observer.observe(block);
    return () => observer.disconnect();
  }, [onListHeight]);
  const drawn = props.always || near;
  const { px } = ownHeight.width === listHeight.width ? ownHeight : listHeight;
  return (
    <div ref={box} style={drawn ? undefined : { height: rows.length * px }}>
      {drawn ? rows : null}
    </div>
  );
}
