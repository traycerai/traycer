import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

const ROWS_IN_BLOCK = 25;

/** What a row that was never drawn is taken to measure. */
const ROW_PX = 52;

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
  const starts = rows.flatMap((_, index) =>
    index % ROWS_IN_BLOCK === 0 ? [index] : [],
  );
  return starts.map((start) => {
    const block = rows.slice(start, start + ROWS_IN_BLOCK);
    return (
      <RowBlock
        key={start}
        rows={block}
        always={always >= start && always < start + block.length}
      />
    );
  });
}

function RowBlock(props: {
  readonly rows: readonly ReactNode[];
  readonly always: boolean;
}): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  // The height kept for each row while the block is empty; null while drawn.
  const [emptyRowPx, setEmptyRowPx] = useState<number | null>(ROW_PX);
  useLayoutEffect(() => {
    const block = box.current;
    if (block === null) return;
    // The observer answers after the first paint, which would show no rows.
    if (block.getBoundingClientRect().top <= window.innerHeight)
      setEmptyRowPx(null);
    const observer = new IntersectionObserver(
      (entries) => {
        const { isIntersecting, boundingClientRect } =
          entries[entries.length - 1];
        // While another tab of the app is in front this one has no layout,
        // which is not being far away.
        if (boundingClientRect.width === 0) return;
        // A focused row stays: without it the keyboard would no longer scroll.
        const near = isIntersecting || block.contains(document.activeElement);
        const rowPx = boundingClientRect.height / block.childElementCount;
        setEmptyRowPx((kept) => (near ? null : (kept ?? rowPx)));
      },
      {
        root: block.closest("[data-settings-panel-pane]"),
        rootMargin: "100% 0px",
      },
    );
    observer.observe(block);
    return () => observer.disconnect();
  }, []);
  const drawn = props.always || emptyRowPx === null;
  return (
    <div
      ref={box}
      style={drawn ? undefined : { height: props.rows.length * emptyRowPx }}
    >
      {drawn ? props.rows : null}
    </div>
  );
}
