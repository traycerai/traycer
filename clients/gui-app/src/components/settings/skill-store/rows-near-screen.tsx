import {
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

const ROWS_IN_BLOCK = 25;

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
  readonly rows: readonly ReactNode[];
  /** The index of a row to draw wherever it is; -1 for none. */
  readonly always: number;
}): ReactNode {
  const { rows, always } = props;
  const [listHeight, setListHeight] = useState(NOT_MEASURED);
  // Counted from the end, because rows come in on top: those below stay in
  // their blocks. Counted from the top, each new row would push the last one of
  // every block into the next, which makes it anew: the keyboard on it is lost,
  // and the list moves under the reader.
  const blocks = Math.ceil(rows.length / ROWS_IN_BLOCK);
  return Array.from({ length: blocks }, (_, position) => {
    const blocksBelow = blocks - position - 1;
    const end = rows.length - blocksBelow * ROWS_IN_BLOCK;
    const start = Math.max(0, end - ROWS_IN_BLOCK);
    return (
      <RowBlock
        key={blocksBelow}
        rows={rows.slice(start, end)}
        always={always >= start && always < end}
        listHeight={listHeight}
        onListHeight={setListHeight}
      />
    );
  });
}

function RowBlock(props: {
  readonly rows: readonly ReactNode[];
  readonly always: boolean;
  /** What a row of this list measures, for a block that was not drawn at this width. */
  readonly listHeight: RowHeight;
  readonly onListHeight: Dispatch<SetStateAction<RowHeight>>;
}): ReactNode {
  const { rows, listHeight, onListHeight } = props;
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [ownHeight, setOwnHeight] = useState(NOT_MEASURED);
  useLayoutEffect(() => {
    const block = box.current;
    if (block === null) return;
    // The observer answers after the first paint, which would show no rows.
    if (block.getBoundingClientRect().top <= window.innerHeight) setNear(true);
    const nearness = new IntersectionObserver(
      (entries) => {
        const { isIntersecting, boundingClientRect } =
          entries[entries.length - 1];
        // While another tab of the app is in front this one has no layout,
        // which is not being far away.
        if (boundingClientRect.width === 0) return;
        // A focused row stays: without it the keyboard would no longer scroll.
        setNear(isIntersecting || block.contains(document.activeElement));
      },
      {
        root: block.closest("[data-settings-panel-pane]"),
        rootMargin: "100% 0px",
      },
    );
    const size = new ResizeObserver((entries) => {
      const { width, height } = entries[entries.length - 1].contentRect;
      if (width === 0 || block.childElementCount === 0) return;
      const measured = { px: height / block.childElementCount, width };
      setOwnHeight(measured);
      // The first block drawn at a width speaks for the others, so the scroll
      // bar does not change under the hand with every block.
      onListHeight((known) => (known.width === width ? known : measured));
    });
    nearness.observe(block);
    size.observe(block);
    return () => {
      nearness.disconnect();
      size.disconnect();
    };
  }, [onListHeight]);
  const drawn = props.always || near;
  const { px } = ownHeight.width === listHeight.width ? ownHeight : listHeight;
  return (
    <div ref={box} style={drawn ? undefined : { height: rows.length * px }}>
      {drawn ? rows : null}
    </div>
  );
}
