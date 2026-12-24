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
  /** The row that has the keyboard, or had it last, as while its dialog is open. */
  readonly keyboardRow: string | null;
}

/** 46 px is a wide row of the Skills table. */
export const NOTHING_SEEN: Seen = {
  width: 0,
  heights: new Map(),
  usualHeight: 46,
  drawn: null,
  keyboardRow: null,
};

/** The list on the page at one moment. */
export interface Layout {
  readonly width: number;
  /** From the top of the pane that scrolls. */
  readonly top: number;
  readonly paneHeight: number;
  readonly heights: ReadonlyMap<string, number>;
}

/** Whether each row of the list, as it is now, is drawn. */
export function drawnIn(
  keys: readonly string[],
  { drawn, keyboardRow }: Seen,
): readonly boolean[] {
  if (drawn === null || drawn === "all") return keys.map(() => drawn === "all");
  const inOrder = stillInOrder(drawn, keys);
  // A row that jumped is drawn anew where it lands. Kept, it would make React
  // put the rows it jumped over into the page again, and with them goes the
  // place the browser holds. Only the keyboard's row is worth that.
  return keys.map(
    (key) => inOrder.has(key) || (key === keyboardRow && drawn.includes(key)),
  );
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
  const looked = before.drawn === null ? { ...before, drawn: [] } : before;
  const measured = measuredIn(layout, looked);
  const near = (screens: number) => keysNear(layout, keys, measured, screens);
  const wasDrawn = drawnIn(keys, before);
  const drawnBefore = new Set(keys.filter((_, index) => wasDrawn[index]));
  // A little more than what calls for a look, so that every call is answered.
  const needed = near(1.1);
  const lacksOneOf = (rows: readonly string[]) =>
    rows.some((key) => !drawnBefore.has(key));
  const wanted = new Set(drawnBefore);
  if (!placeIsHeld) {
    if (!lacksOneOf(needed)) return measured;
    needed.forEach((key) => wanted.add(key));
  } else {
    // The keyboard's row stays, or it would no longer scroll; and those beside
    // it, where Tab goes next.
    const keyboardAt = keys.findIndex((key) => key === before.keyboardRow);
    const besideKeyboard =
      keyboardAt === -1
        ? []
        : keys.slice(Math.max(0, keyboardAt - 1), keyboardAt + 2);
    const mayStay = new Set([...near(3), ...besideKeyboard]);
    if (
      !lacksOneOf([...needed, ...besideKeyboard]) &&
      [...drawnBefore].every((key) => mayStay.has(key))
    )
      return measured;
    wanted.clear();
    [...near(2), ...besideKeyboard].forEach((key) => wanted.add(key));
  }
  return { ...measured, drawn: keys.filter((key) => wanted.has(key)) };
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
