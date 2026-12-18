import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefCallback,
} from "react";
import { PANEL_PANE_SELECTOR } from "@/components/settings/use-settings-anchor-reveal";

/**
 * Which rows of the Sandboxes list are live: within one pane height of the
 * pane's visible part, or touched (focused or pressed) since the panel
 * opened. Only a live row reads its host and holds its actions; a row at rest
 * shows what a row shows before its host has answered.
 */
export interface SandboxRowWindow {
  /** The `ref` of the list's `<ul>`, whose first children are the rows. */
  readonly attachList: RefCallback<HTMLUListElement>;
  readonly live: (index: number, rowId: string) => boolean;
  /** A row a person focused or pressed stays live for the panel's life. */
  readonly holdRow: (rowId: string) => void;
}

interface Reach {
  /** First and last row index in reach; `last < first` before a measure. */
  readonly first: number;
  readonly last: number;
}

const UNMEASURED: Reach = { first: 0, last: -1 };

export function useSandboxRowWindow(rowCount: number): SandboxRowWindow {
  const [list, setList] = useState<HTMLUListElement | null>(null);
  const [reach, setReach] = useState<Reach>(UNMEASURED);
  // Every row a person touched, by sandbox id: a row with work (an action in
  // flight or failed, its toast, focus, a selection) is never put to rest,
  // wherever the page scrolls or a search moves it.
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());
  const holdRow = useCallback((rowId: string): void => {
    setHeld((current) =>
      current.has(rowId) ? current : new Set(current).add(rowId),
    );
  }, []);
  const rowCountRef = useRef(rowCount);
  const frame = useRef<number | null>(null);

  const measure = useCallback((): void => {
    if (list === null) return;
    const next = measureReach(list, rowCountRef.current);
    setReach((previous) =>
      previous.first === next.first && previous.last === next.last
        ? previous
        : next,
    );
  }, [list]);

  // After every commit: a filter or a row's own change moves the rows.
  useLayoutEffect(() => {
    rowCountRef.current = rowCount;
    measure();
  });

  useLayoutEffect(() => {
    if (list === null) return;
    const pane = list.closest(PANEL_PANE_SELECTOR);
    const scroller: HTMLElement | Window =
      pane instanceof HTMLElement ? pane : window;
    const schedule = (): void => {
      if (frame.current !== null) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        measure();
      });
    };
    scroller.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const resize = new ResizeObserver(schedule);
    resize.observe(list);
    if (pane instanceof HTMLElement) resize.observe(pane);
    return () => {
      scroller.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      resize.disconnect();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [list, measure]);

  return {
    attachList: setList,
    live: (index, rowId) =>
      (index >= reach.first && index <= reach.last) || held.has(rowId),
    holdRow,
  };
}

/** The rows within one pane height of the pane's visible part, from layout. */
function measureReach(list: HTMLUListElement, rowCount: number): Reach {
  const pane = list.closest(PANEL_PANE_SELECTOR);
  const view =
    pane === null
      ? { top: 0, bottom: window.innerHeight }
      : pane.getBoundingClientRect();
  const height = view.bottom - view.top;
  const rows = list.children;
  const count = Math.min(rowCount, rows.length);
  const first = firstIndex(
    count,
    (index) => rows[index].getBoundingClientRect().bottom >= view.top - height,
  );
  const last =
    firstIndex(
      count,
      (index) => rows[index].getBoundingClientRect().top > view.bottom + height,
    ) - 1;
  return { first, last };
}

/** The first index in `[0, count)` for which `test` holds; `count` if none. */
function firstIndex(count: number, test: (index: number) => boolean): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (test(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}
