/** What is known of a list's rows, by their keys. */
export interface Seen {
  /** The list's width the heights were measured at. */
  readonly width: number;
  readonly heights: ReadonlyMap<string, number>;
  /** What a row that was never drawn is taken to measure. */
  readonly usualHeight: number;
  /**
   * The drawn rows, from the top down; null before the first look, and all of
   * them when that found no layout.
   */
  readonly drawn: readonly string[] | "all" | null;
}

/** 46 px is a wide row of the Skills table. */
export const NOTHING_SEEN: Seen = {
  width: 0,
  heights: new Map(),
  usualHeight: 46,
  drawn: null,
};

/** The list on the page at one moment. */
export interface Layout {
  readonly width: number;
  /** From the top of the pane that scrolls. */
  readonly top: number;
  readonly paneHeight: number;
  /** The drawn rows' heights. */
  readonly heights: ReadonlyMap<string, number>;
  /** The row that has the keyboard; null for none. */
  readonly focused: string | null;
}

/**
 * Whether each row of the list, as it is now, is drawn. The browser holds the
 * reader's place by the first row on the screen. A row that jumped would take
 * the reader with it, and make React put the rows it jumped over into the page
 * again; so it is drawn anew where it lands. While the top of the whole table is
 * in view there is no place to hold, and every row stays the same element. The
 * list's own top does not tell: a heading that sticks may cover it.
 */
export function drawnIn(
  keys: readonly string[],
  { drawn }: Seen,
  tableTopIsInView: boolean,
): readonly boolean[] {
  if (drawn === null || drawn === "all") return keys.map(() => drawn === "all");
  const stays = tableTopIsInView ? new Set(drawn) : stillInOrder(drawn, keys);
  return keys.map((key) => stays.has(key));
}

interface Chain {
  readonly key: string;
  readonly placeBefore: number;
  readonly length: number;
  readonly above: Chain | null;
}

/** The longest run of rows that stand in the same order as before. */
function stillInOrder(
  before: readonly string[],
  now: readonly string[],
): ReadonlySet<string> {
  const placesBefore = new Map(before.map((key, place) => [key, place]));
  // Of two as long, the later one: rows mostly jump up, so the first is theirs.
  const longest = (chains: readonly Chain[]) =>
    chains.reduce<Chain | null>(
      (best, chain) => (chain.length >= (best?.length ?? 0) ? chain : best),
      null,
    );
  const chains: Chain[] = [];
  for (const key of now) {
    const placeBefore = placesBefore.get(key);
    if (placeBefore === undefined) continue;
    const above = longest(
      chains.filter((chain) => chain.placeBefore < placeBefore),
    );
    chains.push({ key, placeBefore, length: (above?.length ?? 0) + 1, above });
  }
  const rows = new Set<string>();
  for (let chain = longest(chains); chain !== null; chain = chain.above)
    rows.add(chain.key);
  return rows;
}

/**
 * What is known after a look at the page. Until the browser has held the
 * reader's place after a change of the rows (`placeIsHeld`), rows are only
 * added: the ones the reader sees may lie far from where they will be.
 */
export function seenIn(
  layout: Layout,
  keys: readonly string[],
  before: Seen,
  placeIsHeld: boolean,
): Seen {
  // Without a layout, as while another tab of the app is in front, nothing is
  // near or far.
  if (layout.width === 0)
    return before.drawn === null ? { ...before, drawn: "all" } : before;
  const measured = measuredIn(layout, before);
  const near = (screens: number) => keysNear(layout, keys, measured, screens);
  const drawnBefore = new Set(
    before.drawn === "all"
      ? keys
      : before.drawn?.filter((key) => layout.heights.has(key)),
  );
  // The keyboard's row stays, or it would no longer scroll; and those beside
  // it, where Tab goes next.
  const at = layout.focused === null ? -1 : keys.indexOf(layout.focused);
  const besideKeyboard =
    at === -1 ? [] : keys.slice(Math.max(0, at - 1), at + 2);
  // A little more than what calls for a look, so that every call is answered.
  const needed = [...near(1.1), ...besideKeyboard];
  const mayStay = placeIsHeld
    ? new Set([...near(3), ...besideKeyboard])
    : drawnBefore;
  const areFine =
    needed.every((key) => drawnBefore.has(key)) &&
    [...drawnBefore].every((key) => mayStay.has(key));
  const wanted = new Set([
    ...(areFine || !placeIsHeld ? drawnBefore : near(2)),
    ...needed,
  ]);
  const drawn = keys.filter((key) => wanted.has(key));
  return isSameList(drawn, before.drawn) ? measured : { ...measured, drawn };
}

function isSameList(drawn: readonly string[], before: Seen["drawn"]): boolean {
  return (
    Array.isArray(before) &&
    drawn.length === before.length &&
    drawn.every((key, index) => key === before[index])
  );
}

/** The heights with the drawn rows' in them; `before` itself when it has them. */
function measuredIn({ width, heights }: Layout, before: Seen): Seen {
  if (heights.size === 0) return before;
  if (width !== before.width) {
    const sum = [...heights.values()].reduce((a, b) => a + b, 0);
    return { ...before, width, heights, usualHeight: sum / heights.size };
  }
  const known = [...heights].every(
    ([key, height]) => before.heights.get(key) === height,
  );
  return known
    ? before
    : { ...before, heights: new Map([...before.heights, ...heights]) };
}

/** The rows on the screen, and this many screens above and below it. */
function keysNear(
  { top, paneHeight }: Layout,
  keys: readonly string[],
  { heights, usualHeight }: Seen,
  screens: number,
): readonly string[] {
  let bottom = top;
  return keys.filter((key) => {
    const rowTop = bottom;
    bottom += heights.get(key) ?? usualHeight;
    return (
      bottom > -screens * paneHeight && rowTop < (1 + screens) * paneHeight
    );
  });
}
