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
function layoutAt(scrolled: number): Layout {
  return {
    width: 800,
    top: -scrolled * 50,
    paneHeight: 500,
    heights: new Map(KEYS.map((key) => [key, 50])),
    focused: null,
  };
}

/** As while another tab of the app is in front. */
function hidden(): Layout {
  return { ...layoutAt(0), width: 0 };
}

function lookAt(scrolled: number, before: Seen): Seen {
  return seenIn(layoutAt(scrolled), KEYS, before, true);
}

function drawnRows(seen: Seen): readonly number[] {
  if (seen.drawn === null || seen.drawn === "all")
    throw new Error("no rows are told of");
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
    const between = seenIn(layoutAt(20), KEYS, seen, false);
    expect(drawnRows(between)).toEqual([...upTo(9, 40), ...upTo(80, 129)]);

    expect(drawnRows(lookAt(100, between))).toEqual(upTo(80, 129));
  });

  it("keep the keyboard's row and the two beside it, however far, while it has the keyboard", () => {
    const layout = { ...layoutAt(100), focused: "row-5" };
    const seen = seenIn(layout, KEYS, NOTHING_SEEN, true);

    expect(drawnRows(seen)).toEqual([4, 5, 6, ...upTo(80, 129)]);
    expect(drawnRows(lookAt(100, seen))).toEqual(upTo(80, 129));
  });

  it("are all of them when the first look finds no layout, until there is one", () => {
    const all = seenIn(hidden(), KEYS, NOTHING_SEEN, true);

    expect(all.drawn).toBe("all");
    expect(drawnRows(lookAt(100, all))).toEqual(upTo(80, 129));
  });

  it.each([
    { where: "on the screen", scrolled: 100 },
    { where: "far from it", scrolled: 1000 },
  ])("stay as they are while a list $where has no layout", ({ scrolled }) => {
    const seen = lookAt(scrolled, NOTHING_SEEN);

    expect(seenIn(hidden(), KEYS, seen, true)).toBe(seen);
  });
});

describe("the rows of a list that has changed", () => {
  const seen = lookAt(100, NOTHING_SEEN);
  const drawnBefore = drawnRows(seen).map((index) => KEYS[index]);

  function drawnOf(keys: readonly string[]): readonly string[] {
    const isDrawn = drawnIn(keys, seen, false);
    return keys.filter((_, index) => isDrawn[index]);
  }

  it("stay drawn wherever they are now", () => {
    expect(drawnOf(["new-a", "new-b", ...KEYS.slice(0, 190)])).toEqual(
      drawnBefore,
    );
  });

  it.each([
    { jumped: ["row-110"], to: "the top" },
    { jumped: ["row-85", "row-120"], to: "the top" },
    { jumped: ["row-101"], to: "the end" },
  ])("leave out $jumped, which jumped to $to", ({ jumped, to }) => {
    const others = KEYS.filter((key) => !jumped.includes(key));

    expect(
      drawnOf(
        to === "the top" ? [...jumped, ...others] : [...others, ...jumped],
      ),
    ).toEqual(drawnBefore.filter((key) => !jumped.includes(key)));
  });

  it("all stay while the list's own top is in view, also one that jumped", () => {
    const top = lookAt(0, NOTHING_SEEN);
    const jumped = ["row-10", ...KEYS.filter((key) => key !== "row-10")];

    expect(drawnIn(jumped, top, true)).toEqual(
      jumped.map((key) => top.drawn?.includes(key)),
    );
  });

  it("are told of in their new order, so that one that jumped stays when the list's top has left the view", () => {
    const top = lookAt(0, NOTHING_SEEN);
    const jumped = ["row-10", ...KEYS.filter((key) => key !== "row-10")];

    const after = seenIn(layoutAt(0), jumped, top, true);

    expect(drawnIn(jumped, after, false)[0]).toBe(true);
  });

  it("keep the rows that were jumped over, not as many that jumped", () => {
    const three = { ...NOTHING_SEEN, drawn: ["a", "b", "c", "d"] };

    expect(drawnIn(["c", "d", "a", "b"], three, false)).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });

  it("have one that jumped drawn anew at once where it lands near the screen", () => {
    const near = lookAt(6, NOTHING_SEEN);
    const jumped = ["row-10", ...KEYS.filter((key) => key !== "row-10")];
    expect(drawnIn(jumped, near, false)[0]).toBe(false);
    const heights = new Map(layoutAt(6).heights);
    heights.delete("row-10");

    const after = seenIn({ ...layoutAt(6), heights }, jumped, near, false);

    expect(drawnIn(jumped, after, false).slice(0, 27)).toEqual(
      Array.from({ length: 27 }, () => true),
    );
  });
});

describe("the height kept for rows that are not drawn", () => {
  const heightsOf = (
    rows: Readonly<Record<string, number>>,
    width: number,
  ) => ({
    ...layoutAt(0),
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
