import { describe, expect, it } from "vitest";
import {
  drawnIn,
  NOTHING_SEEN,
  seenIn,
  type Layout,
  type Seen,
} from "../rows-seen";

const KEYS = Array.from({ length: 200 }, (_, index) => `row-${index}`);

/** A pane of ten rows of 50 px, scrolled down by `scrolled` rows. */
function layoutAt(scrolled: number, focused: string | null): Layout {
  return {
    width: 800,
    top: -scrolled * 50,
    paneHeight: 500,
    heights: new Map(KEYS.map((key) => [key, 50])),
    focused,
  };
}

function lookAt(scrolled: number, before: Seen): Seen {
  return seenIn(layoutAt(scrolled, null), KEYS, before, true);
}

function drawnRows(seen: Seen): readonly number[] {
  if (seen.drawn === "all") throw new Error("every row is drawn");
  return seen.drawn.map((key) => KEYS.indexOf(key));
}

function upTo(first: number, last: number): readonly number[] {
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

describe("which rows are drawn", () => {
  it("are those on the screen and two screens above and below it", () => {
    expect(drawnRows(lookAt(100, NOTHING_SEEN))).toEqual(upTo(80, 129));
  });

  it("stay the same ones until a row within a screen is missing", () => {
    const seen = lookAt(100, NOTHING_SEEN);

    expect(lookAt(105, seen)).toBe(seen);
    expect(drawnRows(lookAt(112, seen))).toEqual(upTo(92, 141));
  });

  it("are only added to while the browser has not held the reader's place yet", () => {
    const seen = lookAt(100, NOTHING_SEEN);

    // Rows came in on top: for a moment the page shows others than before.
    const between = seenIn(layoutAt(20, null), KEYS, seen, false);
    expect(drawnRows(between)).toEqual([...upTo(9, 40), ...upTo(80, 129)]);

    expect(drawnRows(lookAt(100, between))).toEqual(upTo(80, 129));
  });

  it("keep the keyboard's row and the two beside it, however far", () => {
    const seen = seenIn(layoutAt(100, "row-5"), KEYS, NOTHING_SEEN, true);

    expect(drawnRows(seen)).toEqual([4, 5, 6, ...upTo(80, 129)]);
  });

  it("are all of them while there is no layout, and those drawn before stay", () => {
    const hidden = { ...layoutAt(0, null), width: 0 };
    const seen = lookAt(100, NOTHING_SEEN);

    expect(seenIn(hidden, KEYS, NOTHING_SEEN, true).drawn).toBe("all");
    expect(seenIn(hidden, KEYS, seen, true)).toBe(seen);
  });
});

describe("the rows of a list that has changed", () => {
  const seen = lookAt(100, NOTHING_SEEN);

  function drawnOf(keys: readonly string[]): readonly string[] {
    const isDrawn = drawnIn(keys, seen);
    return keys.filter((_, index) => isDrawn[index]);
  }

  it("stay drawn wherever they are now", () => {
    expect(drawnOf(["new-a", "new-b", ...KEYS.slice(0, 190)])).toEqual(
      seen.drawn,
    );
  });

  it("leave out one that jumped from below the reader's eye to above it", () => {
    const jumped = KEYS.filter((key) => key !== "row-110");

    expect(drawnOf(["row-110", ...jumped])).toEqual(
      jumped.filter((key) => seen.drawn.includes(key)),
    );
  });

  it("keep one that jumped down, which moves no other", () => {
    const jumped = KEYS.filter((key) => key !== "row-101");

    expect(drawnOf([...jumped, "row-101"])).toContain("row-101");
  });
});

describe("the height kept for rows that are not drawn", () => {
  const heightsOf = (
    rows: Readonly<Record<string, number>>,
    width: number,
  ) => ({
    ...layoutAt(0, null),
    width,
    heights: new Map(Object.entries(rows)),
  });

  it("is each row's own, and the drawn rows' average for one never drawn", () => {
    const seen = seenIn(
      heightsOf({ "row-0": 40, "row-1": 60 }, 800),
      KEYS,
      NOTHING_SEEN,
      true,
    );
    const later = seenIn(heightsOf({ "row-9": 90 }, 800), KEYS, seen, true);

    expect(later.usualHeight).toBe(50);
    expect(Object.fromEntries(later.heights)).toEqual({
      "row-0": 40,
      "row-1": 60,
      "row-9": 90,
    });
  });

  it("starts anew at another width", () => {
    const wide = seenIn(
      heightsOf({ "row-0": 40 }, 800),
      KEYS,
      NOTHING_SEEN,
      true,
    );
    const narrow = seenIn(heightsOf({ "row-1": 70 }, 400), KEYS, wide, true);

    expect(narrow.usualHeight).toBe(70);
    expect(Object.fromEntries(narrow.heights)).toEqual({ "row-1": 70 });
  });
});
