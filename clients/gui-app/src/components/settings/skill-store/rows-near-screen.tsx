import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { drawnIn, NOTHING_SEEN, seenIn, type Layout } from "./rows-seen";

const PANE = "[data-settings-panel-pane]";

/**
 * A table's rows, drawn only near the screen: with thousands of them, each
 * letter typed in the search would wait for them all. They stay in the page's
 * own flow, each under its own key, with an empty space where rows are not
 * drawn. So a row that stays drawn stays the same element, whatever comes, goes
 * or moves around it: the keyboard stays on it, and the browser holds the
 * reader's place.
 *
 * The app's other long lists use `@tanstack/react-virtual`. Here it would need
 * one instance for each heading's rows, told anew where they begin with every
 * fold above them, and it draws nothing in a test without a made-up layout.
 */
export function RowsNearScreen(props: {
  /** Each draws one element, and has a key of its own. */
  readonly rows: readonly ReactElement[];
  /** The keys of rows to draw wherever they are. */
  readonly always: ReadonlySet<string>;
}): ReactNode {
  const { rows, always } = props;
  const list = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(NOTHING_SEEN);
  const children = useRef<readonly ReactElement[]>([]);
  const listed = useRef(rows);
  const placeIsHeld = useRef(false);
  const look = useCallback(() => {
    if (list.current === null) return;
    const layout = layoutOf(list.current, children.current);
    const keys = listed.current.map(keyOf);
    const held = placeIsHeld.current;
    setSeen((before) => seenIn(layout, keys, before, held));
  }, []);

  const tableTopIsInView = useSyncExternalStore(tellNobody, () => {
    const table = list.current?.closest("[role=table]") ?? null;
    return table === null || topInPane(table) >= 0;
  });
  const drawn: ReactElement[] = [];
  const isDrawn = drawnIn(rows.map(keyOf), seen, tableTopIsInView);
  let space = 0;
  const closeSpace = (below: string) => {
    if (space > 0)
      drawn.push(<EmptySpace key={`space over ${below}`} height={space} />);
    space = 0;
  };
  rows.forEach((row, index) => {
    if (!isDrawn[index] && !always.has(keyOf(row))) {
      space += seen.heights.get(keyOf(row)) ?? seen.usualHeight;
      return;
    }
    closeSpace(keyOf(row));
    drawn.push(row);
  });
  closeSpace("");

  useLayoutEffect(() => {
    // The browser moves the page for the changed rows while it draws the next
    // frame, so the place is held in the one after it.
    placeIsHeld.current = false;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        placeIsHeld.current = true;
        look();
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [rows, look]);
  useLayoutEffect(() => {
    children.current = drawn;
    listed.current = rows;
    look();
    if (list.current === null) return;
    // A new one each time, which tells at once of a space that has stayed near.
    const observer = new IntersectionObserver(look, {
      root: list.current.closest(PANE),
      rootMargin: "100% 0px",
    });
    for (const [index, child] of drawn.entries())
      if (child.type === EmptySpace)
        observer.observe(list.current.children[index]);
    return () => observer.disconnect();
  });
  useLayoutEffect(() => {
    if (list.current === null) return;
    const observer = new ResizeObserver(look);
    observer.observe(list.current);
    return () => observer.disconnect();
  }, [look]);
  useLayoutEffect(() => {
    // Tab goes only to a row that is drawn, and a held Tab reaches the last of
    // them before the observer answers. It may come from a heading, too.
    const table = list.current?.closest<HTMLElement>("[role=table]");
    table?.addEventListener("focusin", look);
    return () => table?.removeEventListener("focusin", look);
  }, [look]);
  return <div ref={list}>{drawn}</div>;
}

/** Where the page is scrolled to is read with each drawing. By itself it calls for none. */
function tellNobody(): () => void {
  return () => {};
}

/** The browser holds the reader's place by a row, never by a space. */
function EmptySpace(props: { readonly height: number }): ReactNode {
  return (
    <div className="[overflow-anchor:none]" style={{ height: props.height }} />
  );
}

function keyOf(row: ReactElement): string {
  return String(row.key);
}

function layoutOf(
  list: HTMLElement,
  children: readonly ReactElement[],
): Layout {
  const heights = new Map<string, number>();
  let focused: string | null = null;
  children.forEach((child, index) => {
    if (child.type === EmptySpace) return;
    const row = list.children[index];
    heights.set(keyOf(child), row.getBoundingClientRect().height);
    if (row.contains(document.activeElement)) focused = keyOf(child);
  });
  return {
    width: list.getBoundingClientRect().width,
    top: topInPane(list),
    paneHeight:
      list.closest(PANE)?.getBoundingClientRect().height ?? window.innerHeight,
    heights,
    focused,
  };
}

/** Where the element begins, from the top of the pane that scrolls. */
function topInPane(element: Element): number {
  const pane = element.closest(PANE)?.getBoundingClientRect();
  return element.getBoundingClientRect().top - (pane?.top ?? 0);
}
