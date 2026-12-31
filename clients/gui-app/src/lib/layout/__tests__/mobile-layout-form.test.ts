import { describe, expect, it } from "vitest";
import {
  mobileSidebarFits,
  mobileSidebarStartsOpen,
  resolveMobileLayoutForm,
  type MobileLayoutForm,
  type MobileTileCount,
} from "@/lib/layout/mobile-layout-form";

/** The sidebar's width where the person never resized it. */
const DEFAULT_SIDEBAR_WIDTH = 240;

type Cell = Omit<MobileLayoutForm, "sidebarWidth">;

function atDefaultWidth(cell: Cell): MobileLayoutForm {
  return { ...cell, sidebarWidth: DEFAULT_SIDEBAR_WIDTH };
}

const PHONE_PORTRAIT: Cell = {
  level1: "drawer",
  level2: "bar",
  tiles: 1,
};

/** A landscape screen, as the person left its sidebar. */
function resolve(
  contentWidth: number,
  sidebarOpen: boolean,
  openTiles: MobileTileCount,
): MobileLayoutForm {
  return resolveMobileLayoutForm({
    contentWidth,
    phonePortrait: false,
    portrait: false,
    sidebarOpen,
    openTiles,
    sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  });
}

/** A landscape screen with its sidebar open, at the width the person gave it. */
function resize(
  contentWidth: number,
  sidebarWidth: number,
  openTiles: MobileTileCount,
): MobileLayoutForm {
  return resolveMobileLayoutForm({
    contentWidth,
    phonePortrait: false,
    portrait: false,
    sidebarOpen: true,
    openTiles,
    sidebarWidth,
  });
}

describe("resolveMobileLayoutForm", () => {
  // The device matrix, one row per device and orientation in its order, by
  // content width, before the person touches the sidebar.
  it.each<[string, number, boolean, Cell]>([
    ["402 portrait", 402, true, PHONE_PORTRAIT],
    [
      "750 landscape",
      750,
      false,
      { level1: "hidden", level2: { column: 256 }, tiles: 1 },
    ],
    ["440 portrait", 440, true, PHONE_PORTRAIT],
    [
      "832 landscape",
      832,
      false,
      { level1: "hidden", level2: { column: 256 }, tiles: 1 },
    ],
    ["382 portrait", 382, true, PHONE_PORTRAIT],
    [
      "594 landscape",
      594,
      false,
      { level1: "hidden", level2: "menu", tiles: 1 },
    ],
    [
      "669 portrait",
      669,
      false,
      { level1: "hidden", level2: { column: 256 }, tiles: 1 },
    ],
    [
      "867 landscape",
      867,
      false,
      { level1: "hidden", level2: { column: 256 }, tiles: 1 },
    ],
    [
      "744 portrait",
      744,
      false,
      { level1: "hidden", level2: { column: 256 }, tiles: 1 },
    ],
    [
      "1133 landscape",
      1133,
      false,
      { level1: "expanded", level2: { column: 256 }, tiles: 1 },
    ],
    [
      "834 portrait",
      834,
      false,
      { level1: "hidden", level2: { column: 256 }, tiles: 1 },
    ],
    [
      "1210 landscape",
      1210,
      false,
      { level1: "expanded", level2: { column: 256 }, tiles: 1 },
    ],
  ])(
    "answers the matrix cell at %s",
    (cell, contentWidth, phonePortrait, form) => {
      const portrait = cell.endsWith("portrait");
      expect(
        resolveMobileLayoutForm({
          contentWidth,
          phonePortrait,
          portrait,
          sidebarOpen: mobileSidebarStartsOpen({ contentWidth, portrait }),
          openTiles: 1,
          sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
        }),
      ).toEqual(atDefaultWidth(form));
    },
  );

  // The open iPhone Duo on its side: 952 less its 84 status column.
  it.each<[boolean, MobileTileCount, Cell]>([
    [false, 1, { level1: "hidden", level2: { column: 256 }, tiles: 1 }],
    [true, 1, { level1: "expanded", level2: { column: 220 }, tiles: 1 }],
    [false, 2, { level1: "hidden", level2: "menu", tiles: 2 }],
    [true, 2, { level1: "hidden", level2: "menu", tiles: 2 }],
  ])(
    "answers the Duo with its sidebar open: %s and %i tiles open",
    (sidebarOpen, openTiles, form) => {
      expect(resolve(868, sidebarOpen, openTiles)).toEqual(
        atDefaultWidth(form),
      );
    },
  );

  // No matrix cell sits on a threshold, so each is held on both of its sides.
  it.each<[number, boolean, Cell]>([
    [443, false, PHONE_PORTRAIT],
    [444, false, { level1: "hidden", level2: "menu", tiles: 1 }],
    [603, false, { level1: "hidden", level2: "menu", tiles: 1 }],
    [604, false, { level1: "hidden", level2: { column: 220 }, tiles: 1 }],
    [639, false, { level1: "hidden", level2: { column: 220 }, tiles: 1 }],
    [640, false, { level1: "hidden", level2: { column: 256 }, tiles: 1 }],
    [623, true, { level1: "hidden", level2: { column: 220 }, tiles: 1 }],
    [624, true, { level1: "expanded", level2: "menu", tiles: 1 }],
    [843, true, { level1: "expanded", level2: "menu", tiles: 1 }],
    [844, true, { level1: "expanded", level2: { column: 220 }, tiles: 1 }],
    [880, true, { level1: "expanded", level2: { column: 256 }, tiles: 1 }],
  ])(
    "answers a landscape viewport of %i with its sidebar open: %s",
    (width, sidebarOpen, form) => {
      expect(resolve(width, sidebarOpen, 1)).toEqual(atDefaultWidth(form));
    },
  );

  it("gives phone portrait the bar at a width that would otherwise earn the sidebar", () => {
    expect(
      resolveMobileLayoutForm({
        contentWidth: 466,
        phonePortrait: true,
        portrait: true,
        sidebarOpen: false,
        openTiles: 2,
        sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      }),
    ).toEqual(atDefaultWidth(PHONE_PORTRAIT));
  });

  it("shows one tile upright at a width that fits two on its side, with the column beside it", () => {
    expect(
      resolveMobileLayoutForm({
        contentWidth: 1032,
        phonePortrait: false,
        portrait: true,
        sidebarOpen: true,
        openTiles: 2,
        sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      }),
    ).toEqual(
      atDefaultWidth({
        level1: "expanded",
        level2: { column: 256 },
        tiles: 1,
      }),
    );
  });

  it("folds the column at the two-tile threshold only while two show", () => {
    expect(resolve(767, false, 2)).toEqual(
      atDefaultWidth({
        level1: "hidden",
        level2: { column: 256 },
        tiles: 1,
      }),
    );
    expect(resolve(768, false, 2)).toEqual(
      atDefaultWidth({
        level1: "hidden",
        level2: "menu",
        tiles: 2,
      }),
    );
  });

  it("puts an open sidebar away for the second tile until both fit beside it", () => {
    expect(resolve(1007, true, 2)).toEqual(
      atDefaultWidth({
        level1: "hidden",
        level2: "menu",
        tiles: 2,
      }),
    );
    expect(resolve(1008, true, 2)).toEqual(
      atDefaultWidth({
        level1: "expanded",
        level2: "menu",
        tiles: 2,
      }),
    );
  });

  it.each<[string, number, MobileTileCount, number]>([
    ["one pane", 700, 1, 316],
    ["two panes", 1100, 2, 332],
  ])(
    "cuts a wider docked sidebar to what leaves %s its minimum",
    (_panes, contentWidth, openTiles, drawn) => {
      expect(resize(contentWidth, 400, openTiles)).toMatchObject({
        level1: "expanded",
        tiles: openTiles,
        sidebarWidth: drawn,
      });
    },
  );

  it.each<[number, Cell["level2"]]>([
    [300, { column: 256 }],
    [301, { column: 220 }],
    [336, { column: 220 }],
    [337, "menu"],
  ])(
    "narrows the column as the docked sidebar widens to %i",
    (sidebarWidth, level2) => {
      expect(resize(940, sidebarWidth, 1)).toMatchObject({
        level2,
        sidebarWidth,
      });
    },
  );

  it.each([
    { sidebarWidth: 100, drawn: 192 },
    { sidebarWidth: 500, drawn: 400 },
  ])(
    "draws a sidebar width of $sidebarWidth as $drawn",
    ({ sidebarWidth, drawn }) => {
      expect(resize(1210, sidebarWidth, 1).sidebarWidth).toBe(drawn);
    },
  );

  it.each<[number, number, MobileLayoutForm["level1"], number]>([
    [624, 400, "expanded", 240],
    [623, 192, "hidden", 192],
    [623, 500, "hidden", 400],
  ])(
    "decides whether the sidebar fits at 240: %i with a width of %i",
    (contentWidth, sidebarWidth, level1, drawn) => {
      expect(resize(contentWidth, sidebarWidth, 1)).toMatchObject({
        level1,
        sidebarWidth: drawn,
      });
    },
  );
});

describe("mobileSidebarStartsOpen", () => {
  it("starts open only on its side, with room for a column and a pane too", () => {
    const starts = (contentWidth: number, portrait: boolean) =>
      mobileSidebarStartsOpen({ contentWidth, portrait });
    expect(starts(879, false)).toBe(false);
    expect(starts(880, false)).toBe(true);
    expect(starts(1032, true)).toBe(false);
  });
});

describe("mobileSidebarFits", () => {
  it("counts the second tile only on its side", () => {
    const fits = (contentWidth: number, portrait: boolean) =>
      mobileSidebarFits({ contentWidth, portrait, openTiles: 2 });
    expect(fits(1007, false)).toBe(false);
    expect(fits(1008, false)).toBe(true);
    expect(fits(624, true)).toBe(true);
    expect(fits(623, true)).toBe(false);
  });
});
