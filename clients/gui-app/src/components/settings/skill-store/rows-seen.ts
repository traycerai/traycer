/** What is known of a list's rows, by their keys. */
export interface Seen {
  /** The list's width the heights were measured at. */
  readonly width: number;
  readonly heights: ReadonlyMap<string, number>;
  /** What a row that was never drawn is taken to measure. */
  readonly usualHeight: number;
  /** The drawn rows, from the top down; all of them without a layout. */
  readonly drawn: readonly string[] | "all";
  /** The first one on the screen. */
  readonly topRow: string | null;
}

/** 46 px is a wide row of the Skills table. */
export const NOTHING_SEEN: Seen = {
  width: 0,
  heights: new Map(),
  usualHeight: 46,
  drawn: [],
  topRow: null,
};

/** The list on the page at one moment. */
export interface Layout {
  readonly width: number;
  /** From the top of the pane that scrolls. */
  readonly top: number;
  readonly paneHeight: number;
  readonly heights: ReadonlyMap<string, number>;
  readonly focused: string | null;
}

/** Whether each row of the list, as it is now, is drawn. */
export function drawnIn(
  keys: readonly string[],
  { drawn, topRow }: Seen,
): readonly boolean[] {
  if (drawn === "all") return keys.map(() => true);
  const known = new Set(drawn);
  const fromTopRow = new Set(
    topRow === null ? [] : drawn.slice(drawn.indexOf(topRow)),
  );
  const top = topRow === null ? -1 : keys.indexOf(topRow);
  // A row that jumps from below the reader's eye to above it is drawn anew
  // there. React would put every row it jumped over into the page again, and
  // with them goes the place the browser holds.
  return keys.map(
    (key, index) => known.has(key) && !(index < top && fromTopRow.has(key)),
  );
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
    return before.drawn.length === 0 ? { ...before, drawn: "all" } : before;
  const measured = measuredIn(layout, before);
  const near = (screens: number) => keysNear(layout, keys, measured, screens);
  const drawnBefore = new Set(before.drawn === "all" ? [] : before.drawn);
  // A little more than what calls for a look, so that every call is answered.
  const lacksOne = near(1.1).some((key) => !drawnBefore.has(key));
  const wanted = new Set(drawnBefore);
  if (!placeIsHeld) {
    if (!lacksOne) return measured;
    near(1.1).forEach((key) => wanted.add(key));
  } else {
    // The keyboard's row stays, or it would no longer scroll; and those beside
    // it, where Tab goes next.
    const focused = layout.focused === null ? -1 : keys.indexOf(layout.focused);
    const besideFocus =
      focused === -1 ? [] : keys.slice(Math.max(0, focused - 1), focused + 2);
    const mayStay = new Set([...near(3), ...besideFocus]);
    if (!lacksOne && [...drawnBefore].every((key) => mayStay.has(key)))
      return measured;
    wanted.clear();
    [...near(2), ...besideFocus].forEach((key) => wanted.add(key));
  }
  return {
    ...measured,
    drawn: keys.filter((key) => wanted.has(key)),
    topRow: placeIsHeld ? (near(0).at(0) ?? null) : before.topRow,
  };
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
