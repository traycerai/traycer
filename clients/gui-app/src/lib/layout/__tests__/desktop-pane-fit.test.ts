import { describe, expect, it } from "vitest";
import {
  fitDesktopPanes,
  type DesktopPaneFitInput,
  type PaneFitTask,
} from "@/lib/layout/desktop-pane-fit";
import type { TileLayoutNode, TilePane } from "@/stores/epics/canvas/types";

function pane(id: string): TilePane {
  return {
    kind: "pane",
    id,
    tabInstanceIds: [],
    activeTabId: null,
    previewTabId: null,
    activationHistory: [],
  };
}

function row(
  id: string,
  children: ReadonlyArray<TileLayoutNode>,
): TileLayoutNode {
  return { kind: "group", id, direction: "horizontal", children };
}

const SPLIT = row("g", [pane("l"), pane("r")]);

function task(
  tabId: string,
  root: TileLayoutNode,
  share: number,
  panel: PaneFitTask["panel"],
): PaneFitTask {
  return { tabId, share, panel, root, sizesByGroupId: {} };
}

const PANEL: PaneFitTask["panel"] = {
  openPx: 280,
  railPx: 45,
  collapsed: false,
  folded: false,
};
const STRIP = { openPx: 240, railPx: 60, collapsed: false };
const HIDDEN_STRIP = { openPx: 240, railPx: 60, collapsed: true };

function input(
  rowPx: number,
  visible: ReadonlyArray<PaneFitTask>,
  strip: DesktopPaneFitInput["strip"],
): DesktopPaneFitInput {
  return {
    rowPx,
    resized: false,
    dividerPx: 4,
    strip,
    visible,
    stripFold: null,
  };
}

const single = task("single", pane("p"), 1, PANEL);
const split = task("split", SPLIT, 1, PANEL);

describe("what folds", () => {
  it.each([
    {
      name: "nothing when every pane has its target",
      rowPx: 1440,
      visible: [split],
      foldStrip: null,
      foldPanels: [],
    },
    {
      name: "the panel for one thread at 960 beside a 280 panel",
      rowPx: 960,
      visible: [single],
      foldStrip: null,
      foldPanels: ["single"],
    },
    {
      name: "nothing for one thread with its wider target",
      rowPx: 1001,
      visible: [single],
      foldStrip: null,
      foldPanels: [],
    },
    {
      name: "the panel for one thread at 960 beside a saved 400 panel",
      rowPx: 960,
      visible: [task("a", pane("p"), 1, { ...PANEL, openPx: 400 })],
      foldStrip: null,
      foldPanels: ["a"],
    },
    {
      name: "only the panel while the strip can stay open",
      rowPx: 1100,
      visible: [split],
      foldStrip: null,
      foldPanels: ["split"],
    },
    {
      name: "the strip too when the panel's rail is not enough",
      rowPx: 960,
      visible: [split],
      foldStrip: "visible",
      foldPanels: ["split"],
    },
    {
      name: "only the crowded one of two tasks side by side",
      rowPx: 1800,
      visible: [
        task("roomy", pane("p"), 0.5, PANEL),
        task("crowded", SPLIT, 0.5, PANEL),
      ],
      foldStrip: null,
      foldPanels: ["crowded"],
    },
  ])("folds $name", ({ rowPx, visible, foldStrip, foldPanels }) => {
    expect(fitDesktopPanes(input(rowPx, visible, STRIP))).toEqual({
      foldStrip,
      foldPanels,
    });
  });

  it("leaves a strip and a panel the person collapsed out of the answer", () => {
    const collapsed = task("a", SPLIT, 1, { ...PANEL, collapsed: true });

    expect(fitDesktopPanes(input(700, [collapsed], HIDDEN_STRIP))).toEqual({
      foldStrip: null,
      foldPanels: [],
    });
  });
});

describe("the width a pane gets", () => {
  // A lone pane is kept at 480: 1001 = strip 240 + seam 1 + panel 280 + 480.
  it.each([
    { rowPx: 1000, foldPanels: ["single"] },
    { rowPx: 1001, foldPanels: [] },
  ])(
    "keeps a lone pane wider than a split one at $rowPx",
    ({ rowPx, foldPanels }) => {
      expect(fitDesktopPanes(input(rowPx, [single], STRIP)).foldPanels).toEqual(
        foldPanels,
      );
    },
  );

  // 1065 = strip rail 60 + seam 1 + panel 280 + divider 4 + two panes of 360.
  it.each([
    { rowPx: 1064, foldPanels: ["split"] },
    { rowPx: 1065, foldPanels: [] },
  ])("counts the seam and the divider at $rowPx", ({ rowPx, foldPanels }) => {
    expect(
      fitDesktopPanes(input(rowPx, [split], HIDDEN_STRIP)).foldPanels,
    ).toEqual(foldPanels);
  });

  // The inner pair gets the outer group's saved part of the 1455px left:
  // at 0.6 each inner pane is under 360 for an even outer split, not at 0.6.
  it.each([
    { saved: {}, foldPanels: ["nested"] },
    { saved: { outer: [0.6, 0.4] }, foldPanels: [] },
  ])(
    "shares a nested split by the saved fractions $saved",
    ({ saved, foldPanels }) => {
      const nested: PaneFitTask = {
        ...task(
          "nested",
          row("outer", [row("inner", [pane("a"), pane("b")]), pane("c")]),
          1,
          PANEL,
        ),
        sizesByGroupId: saved,
      };

      expect(
        fitDesktopPanes(input(1800, [nested], HIDDEN_STRIP)).foldPanels,
      ).toEqual([]);
      expect(
        fitDesktopPanes(input(1600, [nested], HIDDEN_STRIP)).foldPanels,
      ).toEqual(foldPanels);
    },
  );

  it("gives the panes of a vertical split the whole width", () => {
    const stacked = task(
      "stacked",
      {
        kind: "group",
        id: "v",
        direction: "vertical",
        children: [pane("top"), pane("bottom")],
      },
      1,
      PANEL,
    );

    expect(fitDesktopPanes(input(960, [stacked], STRIP))).toEqual({
      foldStrip: null,
      foldPanels: [],
    });
  });
});

describe("recovery", () => {
  // 1065 folds and unfolds apart: 16px more per pane opens a folded panel.
  it.each([
    { rowPx: 1096, foldPanels: ["split"] },
    { rowPx: 1097, foldPanels: [] },
  ])(
    "keeps a folded panel folded until there is room to spare at $rowPx",
    ({ rowPx, foldPanels }) => {
      const folded = task("split", SPLIT, 1, { ...PANEL, folded: true });

      expect(
        fitDesktopPanes(input(rowPx, [folded], HIDDEN_STRIP)).foldPanels,
      ).toEqual(foldPanels);
    },
  );

  // With the panel on its rail the strip opens at 1010 = 240 + 1 + 45 + 4 + 2 * 360.
  it.each([
    { rowPx: 1041, foldStrip: "visible" },
    { rowPx: 1042, foldStrip: null },
  ])(
    "keeps a folded strip folded until there is room to spare at $rowPx",
    ({ rowPx, foldStrip }) => {
      expect(
        fitDesktopPanes({
          ...input(rowPx, [split], STRIP),
          resized: true,
          stripFold: { heldBy: [split], reopened: false },
        }).foldStrip,
      ).toBe(foldStrip);
    },
  );
});

describe("a strip folded for a task that is no longer on screen", () => {
  it.each([
    {
      name: "holds through a switch with no resize",
      rowPx: 1440,
      resized: false,
      foldStrip: "held",
    },
    {
      name: "holds through a resize that leaves that task crowded",
      rowPx: 1000,
      resized: true,
      foldStrip: "held",
    },
    {
      name: "ends at a resize that gives that task its room",
      rowPx: 1440,
      resized: true,
      foldStrip: null,
    },
  ])("$name", ({ rowPx, resized, foldStrip }) => {
    expect(
      fitDesktopPanes({
        ...input(rowPx, [single], STRIP),
        resized,
        stripFold: { heldBy: [split], reopened: false },
      }).foldStrip,
    ).toBe(foldStrip);
  });
});
