import { describe, expect, it } from "vitest";
import {
  listedInSheet,
  shownCategory,
  switcherCategories,
  withWorkersCategory,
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
  it("puts every phone panel on the bar in the rail's order, with nothing under More", () => {
    // No override is what `Auto` produces for Pull requests and Comments: the
    // phone reads it as shown rather than applying the rail's presence rule.
    const result = ids(switcherCategories(DEFAULT_RAIL, {}, listedInSheet));
    expect(result.bar).toEqual(
      visibleRailPanelIds(DEFAULT_RAIL, () => true).filter(
        (id) => !["bots", "threads", "skills"].includes(id),
      ),
    );
    expect(result.bar).toContain("pull-requests");
    expect(result.bar).toContain("comments");
    expect(result.more).toEqual([]);
  });

  it("follows the user's rail order, not a fixed one", () => {
    const reversed = [...RAIL_PANEL_IDS].reverse();
    const result = ids(
      switcherCategories(railFromPanelIdOrder(reversed), {}, listedInSheet),
    );
    expect(result.bar).toEqual(
      reversed.filter((id) => !["bots", "threads", "skills"].includes(id)),
    );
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
        listedInSheet,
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
          "railArtifacts",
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
      switcherCategories(rail, { "pull-requests": false }, listedInSheet),
    );
    expect(result.bar.slice(0, 3)).toEqual([
      "terminals",
      "git-diff",
      "browsers",
    ]);
    expect(result.more).toEqual(["pull-requests"]);
    expect([...result.bar, ...result.more]).toHaveLength(
      RAIL_PANEL_IDS.length - 3,
    );
  });

  it("keeps every panel reachable, as a chip or under More, whatever is turned off", () => {
    const allOff = Object.fromEntries(
      RAIL_PANEL_IDS.map((panelId) => [panelId, false]),
    );
    for (const overrides of [{}, { terminals: false }, allOff]) {
      const result = ids(
        switcherCategories(DEFAULT_RAIL, overrides, listedInSheet),
      );
      expect([...result.bar, ...result.more].sort()).toEqual(
        RAIL_PANEL_IDS.filter(
          (panelId) => !["bots", "threads", "skills"].includes(panelId),
        ).sort(),
      );
    }
  });

  it("lists Bots, Threads and Skills too when the caller keeps every panel, as the phone's drawer does", () => {
    const result = ids(switcherCategories(DEFAULT_RAIL, {}, () => true));

    expect(result.bar).toEqual(visibleRailPanelIds(DEFAULT_RAIL, () => true));
    expect(result.bar).toEqual(
      expect.arrayContaining(["bots", "threads", "skills"]),
    );
  });

  it("reuses the registry's identity rather than forking the copy", () => {
    for (const definition of switcherCategories(DEFAULT_RAIL, {}, listedInSheet)
      .bar) {
      expect(LEFT_PANEL_DEFINITIONS).toContain(definition);
    }
  });

  describe("shownCategory", () => {
    const sheet = switcherCategories(DEFAULT_RAIL, {}, listedInSheet);
    const drawer = switcherCategories(
      DEFAULT_RAIL,
      { sharing: false },
      () => true,
    );

    it("shows the chosen panel while the list has it", () => {
      expect(shownCategory(sheet, "comments")).toBe("comments");
      expect(shownCategory(drawer, "skills")).toBe("skills");
    });

    it("shows a chosen panel that sits under More", () => {
      expect(shownCategory(drawer, "sharing")).toBe("sharing");
    });

    it.each(["bots", "threads", "skills"] as const)(
      "falls back to the sheet's first panel for %s, which the sheet has no tab for",
      (chosen) => {
        expect(shownCategory(sheet, chosen)).toBe(ids(sheet).bar[0]);
      },
    );

    it("falls back to the list's first panel when none is chosen", () => {
      expect(shownCategory(sheet, null)).toBe(ids(sheet).bar[0]);
      expect(shownCategory(drawer, null)).toBe(ids(drawer).bar[0]);
    });

    it("answers null for a list with no category at all", () => {
      expect(shownCategory({ bar: [], more: [] }, "comments")).toBeNull();
    });
  });
});

describe("withWorkersCategory", () => {
  const rail = switcherCategories(DEFAULT_RAIL, {}, listedInSheet);
  const sheet = withWorkersCategory(rail);

  it("puts the Workers chip first on the bar, ahead of the rail's panels", () => {
    expect(ids(sheet).bar).toEqual(["chats", ...ids(rail).bar]);
    expect(sheet.bar[0].title).toBe("Workers");
  });

  it("keeps Workers on the bar when every rail panel is turned off, and leaves More as it was", () => {
    const allOff = Object.fromEntries(
      RAIL_PANEL_IDS.map((panelId) => [panelId, false]),
    );
    const railOnly = switcherCategories(DEFAULT_RAIL, allOff, listedInSheet);
    const result = ids(withWorkersCategory(railOnly));
    expect(result.bar).toEqual(["chats"]);
    expect(result.more).toEqual(ids(railOnly).more);
  });

  it("shows Workers when chosen, and as the first chip when nothing the sheet lists is chosen", () => {
    expect(shownCategory(sheet, "chats")).toBe("chats");
    expect(shownCategory(sheet, "comments")).toBe("comments");
    expect(shownCategory(sheet, null)).toBe("chats");
    for (const chosen of ["bots", "threads", "skills"] as const) {
      expect(shownCategory(sheet, chosen)).toBe("chats");
    }
  });
});
