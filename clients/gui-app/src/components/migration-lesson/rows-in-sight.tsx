import {
  createContext,
  Fragment,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import {
  remInPx,
  rowsOutOfSight,
} from "@/components/migration-lesson/list-place";

/** With more rows than this only those in sight are in the page. */
const MOST_ROWS = 120;

/** How far above and below the visible part rows are drawn too, in rem. */
const SPARE = 14;

/** One row of a list. It draws exactly one element. */
export interface ListRow {
  readonly key: string;
  /** The chat whose place in the list it tells, `null` for none. */
  readonly placeOf: string | null;
  /** In rem, while nothing in it takes another line. */
  readonly height: number;
  /** It is in the page wherever the list is scrolled to. */
  readonly isKept: boolean;
  readonly draw: () => ReactNode;
}

/** The part of the screen that rows are drawn for, in px. */
interface Sight {
  readonly top: number;
  readonly bottom: number;
  readonly rem: number;
}

/** What the list does with the rows in one element. */
interface Run {
  /** Draws those that are in sight. */
  readonly look: (sight: Sight) => void;
  /** Keeps the row at `target`, the last one that was focused or pressed. */
  readonly touch: (target: Node) => void;
  readonly forget: () => void;
}

type Runs = Map<Element, Run>;

interface List {
  readonly isLong: boolean;
  readonly runs: RefObject<Runs>;
}

const ListContext = createContext<List | null>(null);

/** What is in the page of some rows of a long list. */
interface Drawn {
  /** The rows in sight: from the first to before the second. */
  readonly from: number;
  readonly to: number;
  /**
   * The key of the row that was focused or pressed last. It stays, for the focus,
   * an open list and a pull end with their row. So do the rows beside it, where
   * the next Tab goes.
   */
  readonly touched: string | null;
  /** How many px a row is higher than it says, by key. */
  readonly extra: ReadonlyMap<string, number>;
}

const NOTHING_DRAWN: Drawn = {
  from: 0,
  to: 0,
  touched: null,
  extra: new Map(),
};

/** One row in the page, or one empty block for rows that are not. */
interface Part {
  readonly from: number;
  readonly to: number;
  readonly isRow: boolean;
}

/**
 * Around all `rows` of one scrolled list. In a long one each run of rows out of
 * sight is one empty block of their height, so the browser lays the list out as
 * if all were there.
 */
export function LongList(props: {
  readonly rows: number;
  readonly children: ReactNode;
}): ReactNode {
  const isLong = props.rows > MOST_ROWS;
  const runs = useRef<Runs>(new Map());
  useLayoutEffect(() => {
    if (isLong) lookAt(runs.current);
  });
  useEffect(() => {
    const all = runs.current;
    const onTouch = ({ target }: Event): void => {
      if (!(target instanceof Node)) return;
      const run = [...all].find(([around]) => around.contains(target))?.[1];
      // One in a window that was opened from a row is in no run.
      if (run === undefined) return;
      for (const other of all.values()) if (other !== run) other.forget();
      run.touch(target);
    };
    window.addEventListener("focusin", onTouch);
    window.addEventListener("pointerdown", onTouch, true);
    return () => {
      window.removeEventListener("focusin", onTouch);
      window.removeEventListener("pointerdown", onTouch, true);
    };
  }, []);
  useEffect(() => {
    if (!isLong) return undefined;
    const all = runs.current;
    const lookNow = (): void => {
      // At once: the frame that shows the scroll shows its rows too.
      flushSync(() => {
        lookAt(all);
      });
    };
    const onScroll = ({ target }: Event): void => {
      if (!(target instanceof Node)) return;
      if ([...all.keys()].some((some) => target.contains(some))) lookNow();
    };
    const sizes = new ResizeObserver(lookNow);
    for (const scroller of scrollersAround(all)) sizes.observe(scroller);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      sizes.disconnect();
    };
  }, [isLong]);
  return <ListContext value={{ isLong, runs }}>{props.children}</ListContext>;
}

/** Some rows of the list around, one under the other. */
export function RowsInSight(props: {
  readonly rows: readonly ListRow[];
  /** The name of the group they are, `null` where they are none. */
  readonly group: string | null;
  readonly className: string;
}): ReactNode {
  const { rows, group } = props;
  const list = use(ListContext);
  const element = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState(NOTHING_DRAWN);
  const parts = partsOf(rows, list?.isLong === true ? drawn : null);
  useLayoutEffect(() => {
    const around = element.current;
    const runs = list?.runs.current;
    if (around === null || runs === undefined) return undefined;
    for (const [at, { from, to, isRow }] of parts.entries()) {
      if (isRow) continue;
      rowsOutOfSight.set(around.children[at], (rem) =>
        rows.slice(from, to).map((row) => ({
          chatId: row.placeOf,
          height: heightOf(row, drawn, rem),
        })),
      );
    }
    runs.set(around, {
      look: (sight) => {
        const next = drawnFor(around, { rows, parts, drawn }, sight);
        if (next !== drawn) setDrawn(({ touched }) => ({ ...next, touched }));
      },
      touch: (target) => {
        const at = [...around.children].findIndex((e) => e.contains(target));
        const touched = at === -1 ? null : rows[parts[at].from].key;
        setDrawn((last) =>
          last.touched === touched ? last : { ...last, touched },
        );
      },
      forget: () => {
        setDrawn((last) =>
          last.touched === null ? last : { ...last, touched: null },
        );
      },
    });
    return () => {
      runs.delete(around);
    };
  });
  return (
    <div
      ref={element}
      role={group === null ? undefined : "group"}
      aria-label={group ?? undefined}
      className={props.className}
    >
      {parts.map(({ from, to, isRow }) =>
        isRow ? (
          <Fragment key={rows[from].key}>{rows[from].draw()}</Fragment>
        ) : (
          <div
            // By the row after it: a block never moves a row that stays.
            key={`before ${rows.at(to)?.key ?? "the end"}`}
            data-rows-out-of-sight
            // The browser would hold on to it after a far jump, and jump again
            // each time it gets another height.
            className="[overflow-anchor:none]"
            style={{ height: blockHeight(rows.slice(from, to), drawn) }}
          />
        ),
      )}
    </div>
  );
}

function partsOf(
  rows: readonly ListRow[],
  drawn: Drawn | null,
): readonly Part[] {
  if (drawn === null)
    return rows.map((_, at) => ({ from: at, to: at + 1, isRow: true }));
  const touchedAt = rows.findIndex(({ key }) => key === drawn.touched);
  const parts: Part[] = [];
  for (const [at, row] of rows.entries()) {
    const isRow =
      row.isKept ||
      (at >= drawn.from && at < drawn.to) ||
      (touchedAt !== -1 && Math.abs(at - touchedAt) <= 1);
    const last = parts.at(-1);
    if (isRow || last === undefined || last.isRow)
      parts.push({ from: at, to: at + 1, isRow });
    else parts[parts.length - 1] = { ...last, to: at + 1 };
  }
  return parts;
}

function heightOf(row: ListRow, { extra }: Drawn, rem: number): number {
  return row.height * rem + (extra.get(row.key) ?? 0);
}

function blockHeight(rows: readonly ListRow[], { extra }: Drawn): string {
  let rem = 0;
  let px = 0;
  for (const row of rows) {
    rem += row.height;
    px += extra.get(row.key) ?? 0;
  }
  return `calc(${String(rem)}rem + ${String(px)}px)`;
}

/** What of the `rows` is in sight, as `parts` of them stand in `around`. */
function drawnFor(
  around: HTMLElement,
  now: {
    readonly rows: readonly ListRow[];
    readonly parts: readonly Part[];
    readonly drawn: Drawn;
  },
  sight: Sight,
): Drawn {
  const { rows, parts, drawn } = now;
  let from = rows.length;
  let to = 0;
  const extra = new Map(drawn.extra);
  const box = around.getBoundingClientRect();
  const isNear =
    // The side a phone does not show.
    around.closest("[hidden]") === null &&
    box.bottom >= sight.top &&
    box.top <= sight.bottom;
  for (const [at, part] of isNear ? parts.entries() : []) {
    const { top, bottom } = around.children[at].getBoundingClientRect();
    if (part.isRow) {
      const { key, height } = rows[part.from];
      const more = bottom - top - height * sight.rem;
      if (more > 1) extra.set(key, more);
      else extra.delete(key);
    }
    let start = top;
    for (let index = part.from; index < part.to; index++) {
      const end = part.isRow
        ? bottom
        : start + heightOf(rows[index], drawn, sight.rem);
      if (end > sight.top && start < sight.bottom) {
        from = Math.min(from, index);
        to = index + 1;
      }
      start = end;
    }
  }
  if (to === 0) from = 0;
  const isSame =
    from === drawn.from &&
    to === drawn.to &&
    extra.size === drawn.extra.size &&
    [...extra].every(([key, more]) => drawn.extra.get(key) === more);
  return isSame ? drawn : { ...drawn, from, to, extra };
}

function lookAt(runs: Runs): void {
  let top = 0;
  let bottom = window.innerHeight;
  for (const scroller of scrollersAround(runs)) {
    const box = scroller.getBoundingClientRect();
    top = Math.max(top, box.top);
    bottom = Math.min(bottom, box.bottom);
  }
  const rem = remInPx();
  const spare = SPARE * rem;
  const sight = { top: top - spare, bottom: bottom + spare, rem };
  for (const { look } of [...runs.values()]) look(sight);
}

/** The elements that can hide a part of the list. All its runs share them. */
function scrollersAround(runs: Runs): readonly Element[] {
  const [some] = runs.keys();
  const found: Element[] = [];
  for (let at: Element | null = some; at !== null; at = at.parentElement)
    if (/auto|scroll|hidden|clip/.test(getComputedStyle(at).overflowY))
      found.push(at);
  return found;
}

/** Where the Tab key can stop. */
const STOPS =
  'a[href], button:enabled:not([tabindex="-1"]), input:enabled:not([tabindex="-1"])';

/**
 * Stands right before a list of so many rows, in front of a long one, and is seen
 * only when Tab reaches it. It goes to what comes after the list.
 */
export function SkipList(props: { readonly rows: number }): ReactNode {
  return props.rows <= MOST_ROWS ? null : (
    <div className="relative">
      <button
        type="button"
        onClick={({ currentTarget }) => {
          const list = currentTarget.parentElement?.nextElementSibling;
          const stops =
            currentTarget
              .closest('[role="dialog"]')
              ?.querySelectorAll<HTMLElement>(STOPS) ?? [];
          [...stops]
            .find(
              (stop) =>
                // Exactly: a stop inside the list follows its start too.
                list?.compareDocumentPosition(stop) ===
                Node.DOCUMENT_POSITION_FOLLOWING,
            )
            ?.focus();
        }}
        className="sr-only focus-visible:not-sr-only focus-visible:absolute focus-visible:top-1 focus-visible:right-3 focus-visible:z-30 focus-visible:rounded-md focus-visible:bg-popover focus-visible:px-2 focus-visible:py-1 focus-visible:text-ui-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden"
      >
        Skip the list
      </button>
    </div>
  );
}
