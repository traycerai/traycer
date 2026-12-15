import { describe, expect, it } from "vitest";
import {
  listEveryPanel,
  listedInSheet,
  shownCategory,
  switcherCategories,
  type SwitcherCategories,
} from "@/components/epic-canvas/mobile/switcher-categories";
import { LEFT_PANEL_DEFINITIONS } from "@/components/epic-canvas/sidebar/left-panel-registry";
import {
  DEFAULT_RAIL,
  normalizeRail,
  railDividerId,
  railFromPanelIdOrder,
  railStackId,
  visibleRailPanelIds,
} from "@/lib/layout/rail";
import {
  LEFT_PANEL_IDS,
  isRailPanelId,
  type LeftPanelId,
} from "@/lib/left-panel-ids";

const RAIL_PANEL_IDS = LEFT_PANEL_IDS.filter(isRailPanelId);

function ids(categories: SwitcherCategories<LeftPanelId>): {
  bar: ReadonlyArray<string>;
  more: ReadonlyArray<string>;
} {
  return {
    bar: categories.bar.map((definition) => definition.id),
    more: categories.more.map((definition) => definition.id),
  };
}

describe("switcherCategories", () => {
  it("puts every phone panel on the bar in the rail's order, Bots and Threads included, with nothing under More", () => {
    // No override is what `Auto` produces for Pull requests and Comments: the
    // phone reads it as shown rather than applying the rail's presence rule.
    const result = ids(switcherCategories(DEFAULT_RAIL, {}, listEveryPanel));
    expect(result.bar).toEqual(visibleRailPanelIds(DEFAULT_RAIL, () => true));
    expect(result.bar).toContain("bots");
    expect(result.bar).toContain("threads");
    expect(result.bar).toContain("pull-requests");
    expect(result.bar).toContain("comments");
    expect(result.bar).not.toContain("chats");
    expect(result.more).toEqual([]);
  });

  it("follows the user's rail order, not a fixed one", () => {
    const reversed = [...RAIL_PANEL_IDS].reverse();
    const result = ids(
      switcherCategories(railFromPanelIdOrder(reversed), {}, listEveryPanel),
    );
    expect(result.bar).toEqual(reversed);
  });

  it("moves only a panel explicitly turned off into More, in rail order", () => {
    const result = ids(
      switcherCategories(
        DEFAULT_RAIL,
        {
          comments: false,
          sharing: false,
          terminals: false,
          "pull-requests": true,
        },
        listEveryPanel,
      ),
    );
    expect(result.more).toEqual(["terminals", "sharing", "comments"]);
    expect(result.bar).not.toContain("terminals");
    expect(result.bar).toContain("pull-requests");
  });

  it("flattens a stacked rail: each member its own chip in stack order, dividers ignored, off per member", () => {
    const rail = normalizeRail([
      { kind: "panel", id: "railTerminals" },
      { kind: "divider", id: railDividerId(1) },
      { kind: "panel", id: "railGitDiff" },
      { kind: "panel", id: "railPullRequests" },
      { kind: "panel", id: "railBrowsers" },
      {
        kind: "stack",
        id: railStackId(["railGitDiff", "railPullRequests", "railBrowsers"]),
      },
      // Every other panel named, so normalization inserts none into the stack.
      ...(
        [
          "railBots",
          "railArtifacts",
          "railThreads",
          "railSimulators",
          "railFileTree",
          "railSharing",
          "railComments",
        ] as const
      ).map((id) => ({ kind: "panel" as const, id })),
    ]);
    // Positive control: the stack and the divider survived normalization.
    expect(rail.some((entry) => entry.kind === "stack")).toBe(true);
    expect(rail.some((entry) => entry.kind === "divider")).toBe(true);

    const result = ids(
      switcherCategories(rail, { "pull-requests": false }, listEveryPanel),
    );
    expect(result.bar.slice(0, 3)).toEqual([
      "terminals",
      "git-diff",
      "browsers",
    ]);
    expect(result.more).toEqual(["pull-requests"]);
    expect([...result.bar, ...result.more]).toHaveLength(RAIL_PANEL_IDS.length);
  });

  it("keeps every panel reachable, as a chip or under More, whatever is turned off", () => {
    const allOff = Object.fromEntries(
      RAIL_PANEL_IDS.map((panelId) => [panelId, false]),
    );
    for (const overrides of [{}, { terminals: false }, allOff]) {
      const result = ids(
        switcherCategories(DEFAULT_RAIL, overrides, listEveryPanel),
      );
      expect([...result.bar, ...result.more].sort()).toEqual(
        [...RAIL_PANEL_IDS].sort(),
      );
    }
  });

  it("reuses the registry's identity rather than forking the copy", () => {
    for (const definition of switcherCategories(
      DEFAULT_RAIL,
      {},
      listEveryPanel,
    ).bar) {
      expect(LEFT_PANEL_DEFINITIONS).toContain(definition);
    }
  });

  describe("listedInSheet", () => {
    it("lists Bots and leaves Threads out of the sheet, keeping every other rail panel", () => {
      const result = ids(switcherCategories(DEFAULT_RAIL, {}, listedInSheet));
      expect(result.bar).toEqual(
        visibleRailPanelIds(DEFAULT_RAIL, (panelId) => panelId !== "threads"),
      );
      expect(result.bar).toContain("bots");
      expect(result.bar).not.toContain("threads");
      expect(result.more).toEqual([]);
    });

    it("omits Threads from both the bar and More even when switched off in overrides", () => {
      const result = ids(
        switcherCategories(DEFAULT_RAIL, { threads: false }, listedInSheet),
      );
      expect(result.bar).not.toContain("threads");
      expect(result.more).not.toContain("threads");
      expect([...result.bar, ...result.more].sort()).toEqual(
        RAIL_PANEL_IDS.filter((panelId) => panelId !== "threads").sort(),
      );
    });
  });

  describe("shownCategory", () => {
    const drawer = switcherCategories(
      DEFAULT_RAIL,
      { sharing: false },
      listEveryPanel,
    );
    const sheet = switcherCategories(
      DEFAULT_RAIL,
      { sharing: false },
      listedInSheet,
    );
    const subset = switcherCategories(
      DEFAULT_RAIL,
      {},
      (panelId) => panelId !== "bots" && panelId !== "threads",
    );

    it("shows the chosen panel while the list has it", () => {
      expect(shownCategory(drawer, "comments")).toBe("comments");
      expect(shownCategory(drawer, "bots")).toBe("bots");
      expect(shownCategory(drawer, "threads")).toBe("threads");
      expect(shownCategory(sheet, "bots")).toBe("bots");
    });

    it("shows a chosen panel that sits under More", () => {
      expect(shownCategory(drawer, "sharing")).toBe("sharing");
    });

    it("falls back to the sheet's first panel when the chosen panel is threads", () => {
      expect(shownCategory(sheet, "threads")).toBe(ids(sheet).bar[0]);
    });

    it("falls back to the list's first panel when the chosen panel is not listed", () => {
      expect(shownCategory(subset, "bots")).toBe(ids(subset).bar[0]);
    });

    it("falls back to the list's first panel when none is chosen", () => {
      expect(shownCategory(drawer, null)).toBe(ids(drawer).bar[0]);
    });

    it("answers null for a list with no category at all", () => {
      expect(shownCategory({ bar: [], more: [] }, "comments")).toBeNull();
    });
  });
});
