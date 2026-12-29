import { Bot } from "lucide-react";
import { describe, expect, it } from "vitest";
import {
  isLeftPanelVisible,
  LEFT_PANEL_DEFINITIONS,
  retainDisplayedPrPanel,
  resolveDisplayedPanelId,
  type LeftPanelAvailabilityContext,
  type LeftPanelMetadataDefinition,
} from "@/components/epic-canvas/sidebar/left-panel-registry";
import { DEFAULT_LEFT_PANEL_ID } from "@/stores/epics/left-panel-store";
import { type RailPanelId } from "@/lib/left-panel-ids";
import { RAIL_REGION_BY_PANEL, type RailEntry } from "@/lib/layout/rail";

/** A rail holding exactly these panels, in this order. */
function railOf(
  panelIds: ReadonlyArray<RailPanelId>,
): ReadonlyArray<RailEntry> {
  return panelIds.map((panelId): RailEntry => ({
    kind: "panel",
    id: RAIL_REGION_BY_PANEL[panelId],
  }));
}

const BASE_CONTEXT: LeftPanelAvailabilityContext = {
  assistantTask: false,
  commentsPanelRevealed: false,
  hasActiveCommentableArtifact: false,
  hasOpenCommentThread: false,
  hasPullRequests: false,
  localHostRunsSimulators: false,
  hasSimulatorRecords: false,
  visibilityOverrideById: {},
};

function context(
  overrides: Partial<LeftPanelAvailabilityContext>,
): LeftPanelAvailabilityContext {
  return { ...BASE_CONTEXT, ...overrides };
}

function definition(panelId: RailPanelId): LeftPanelMetadataDefinition {
  const found = LEFT_PANEL_DEFINITIONS.find(
    (candidate) => candidate.id === panelId,
  );
  if (found === undefined) throw new Error(`No definition for "${panelId}"`);
  return found;
}

function isVisible(
  panelId: RailPanelId,
  overrides: Partial<LeftPanelAvailabilityContext>,
): boolean {
  return isLeftPanelVisible(definition(panelId), context(overrides));
}

describe("epic left panel registry", () => {
  it("gives Bots the bot icon", () => {
    expect(definition("bots").icon).toBe(Bot);
  });

  it("keeps Bots as the default first panel, with no Workers or Threads panel", () => {
    expect(LEFT_PANEL_DEFINITIONS.map((entry) => entry.id)).toEqual([
      "bots",
      "terminals",
      "browsers",
      "simulators",
      "artifacts",
      "git-diff",
      "pull-requests",
      "file-tree",
      "sharing",
      "comments",
    ]);
    expect(LEFT_PANEL_DEFINITIONS[0]?.id).toBe(DEFAULT_LEFT_PANEL_ID);
    expect(DEFAULT_LEFT_PANEL_ID).toBe("bots");
  });

  it("always exposes non-contextual panels", () => {
    // `git-diff` and `file-tree` stay in the registry so persisted
    // layouts keep resolving to a valid definition, but they are gated
    // until a real backend RPC lands. They are intentionally excluded
    // from the always-visible set.
    const alwaysVisiblePanelIds: ReadonlyArray<RailPanelId> = [
      "bots",
      "terminals",
      "browsers",
      "artifacts",
      "sharing",
    ];
    expect(
      alwaysVisiblePanelIds.every((panelId) => isVisible(panelId, {})),
    ).toBe(true);
  });

  it("shows comments only after reveal with a commentable active artifact", () => {
    expect(isVisible("comments", { hasActiveCommentableArtifact: true })).toBe(
      false,
    );
    expect(isVisible("comments", { commentsPanelRevealed: true })).toBe(false);
    expect(
      isVisible("comments", {
        commentsPanelRevealed: true,
        hasActiveCommentableArtifact: true,
      }),
    ).toBe(true);
  });

  it("shows comments for an open thread nobody revealed, unless the user switched them off", () => {
    expect(isVisible("comments", { hasOpenCommentThread: true })).toBe(true);
    expect(
      isVisible("comments", {
        hasOpenCommentThread: true,
        visibilityOverrideById: { comments: false },
      }),
    ).toBe(false);
  });

  it("hides pull requests until the epic has one", () => {
    expect(isVisible("pull-requests", {})).toBe(false);
    expect(isVisible("pull-requests", { hasPullRequests: true })).toBe(true);
  });

  it("shows Mobile simulators when this machine runs them or the task holds a record", () => {
    expect(isVisible("simulators", {})).toBe(false);
    expect(isVisible("simulators", { localHostRunsSimulators: true })).toBe(
      true,
    );
    expect(isVisible("simulators", { hasSimulatorRecords: true })).toBe(true);
    expect(
      isVisible("simulators", {
        localHostRunsSimulators: true,
        visibilityOverrideById: { simulators: false },
      }),
    ).toBe(false);
  });

  it("leaves the Bots, folder and sharing panels out of the assistant task, whatever is true or checked", () => {
    const missing: ReadonlyArray<RailPanelId> = [
      "bots",
      "simulators",
      "git-diff",
      "pull-requests",
      "file-tree",
      "sharing",
    ];
    const kept: ReadonlyArray<RailPanelId> = [
      "artifacts",
      "terminals",
      "browsers",
      "comments",
    ];
    const everything: Partial<LeftPanelAvailabilityContext> = {
      commentsPanelRevealed: true,
      hasActiveCommentableArtifact: true,
      hasPullRequests: true,
      localHostRunsSimulators: true,
      hasSimulatorRecords: true,
      visibilityOverrideById: {
        simulators: true,
        "git-diff": true,
        "pull-requests": true,
        "file-tree": true,
        sharing: true,
      },
    };
    const visibleIn = (assistantTask: boolean): ReadonlyArray<RailPanelId> =>
      [...missing, ...kept].filter((panelId) =>
        isVisible(panelId, { ...everything, assistantTask }),
      );

    expect(visibleIn(true)).toEqual(kept);
    expect(visibleIn(false)).toEqual([...missing, ...kept]);
    expect(resolveDisplayedPanelId(visibleIn(true), "bots")).toBe("artifacts");
  });

  describe("visibility overrides", () => {
    it("reveals a presence-gated panel the user checked", () => {
      expect(
        isVisible("pull-requests", {
          visibilityOverrideById: { "pull-requests": true },
        }),
      ).toBe(true);
      expect(
        isVisible("comments", { visibilityOverrideById: { comments: true } }),
      ).toBe(true);
    });

    it("hides a panel the user unchecked, whatever its own rule says", () => {
      expect(
        isVisible("terminals", {
          visibilityOverrideById: { terminals: false },
        }),
      ).toBe(false);
      expect(
        isVisible("pull-requests", {
          hasPullRequests: true,
          visibilityOverrideById: { "pull-requests": false },
        }),
      ).toBe(false);
    });

    it("leaves unlisted panels on their own rule", () => {
      const overrides: Partial<LeftPanelAvailabilityContext> = {
        visibilityOverrideById: { terminals: false },
      };
      expect(isVisible("browsers", overrides)).toBe(true);
      expect(isVisible("pull-requests", overrides)).toBe(false);
    });

    it("carries a hint for every panel that can be forced on", () => {
      // A forced-on panel can legitimately be empty, and the menu explains why.
      // Any panel that is ever auto-hidden therefore owes the user a reason.
      const contexts = [
        context({}),
        context({ hasPullRequests: true }),
        context({ localHostRunsSimulators: true }),
        context({ hasSimulatorRecords: true }),
        context({
          commentsPanelRevealed: true,
          hasActiveCommentableArtifact: true,
        }),
      ];
      for (const entry of LEFT_PANEL_DEFINITIONS) {
        const alwaysAutoVisible = contexts.every((candidate) =>
          entry.isAutoVisible(candidate),
        );
        expect(entry.forcedOnHint === null).toBe(alwaysAutoVisible);
      }
    });
  });

  describe("resolveDisplayedPanelId", () => {
    it("draws the active panel when it is visible", () => {
      expect(
        resolveDisplayedPanelId(
          ["bots", "terminals", "artifacts", "sharing"],
          "artifacts",
        ),
      ).toBe("artifacts");
    });

    it("falls back to the default panel when the active one is hidden", () => {
      expect(resolveDisplayedPanelId(["terminals", "bots"], "sharing")).toBe(
        DEFAULT_LEFT_PANEL_ID,
      );
    });

    it("falls back to the first visible panel when the default is hidden too", () => {
      // Hiding Bots must not resurrect it: the body renders whatever is
      // still in the rail, and the rail highlights that same icon.
      expect(resolveDisplayedPanelId(["terminals", "sharing"], "bots")).toBe(
        "terminals",
      );
    });

    it("reports nothing visible", () => {
      expect(resolveDisplayedPanelId([], "bots")).toBeNull();
    });
  });

  describe("retainDisplayedPrPanel", () => {
    it("retains PRs while the user is looking at them", () => {
      const retained = retainDisplayedPrPanel(
        railOf(["bots", "pull-requests", "terminals"]),
        "pull-requests",
        context({}),
      );

      expect(retained.hasPullRequests).toBe(true);
    });

    it("retains PRs when they are the panel the body falls back to", () => {
      // Every panel before Pull Requests is hidden, so the body lands on PRs
      // even though nothing selected it.
      const retained = retainDisplayedPrPanel(
        railOf(["sharing", "pull-requests"]),
        "terminals",
        context({
          visibilityOverrideById: { sharing: false, terminals: false },
        }),
      );

      expect(retained.hasPullRequests).toBe(true);
    });

    it("does not retain PRs behind a panel the body is actually drawing", () => {
      const retained = retainDisplayedPrPanel(
        railOf(["bots", "pull-requests"]),
        "bots",
        context({}),
      );

      expect(retained.hasPullRequests).toBe(false);
    });

    it("does not bypass an explicit Pull Requests hide", () => {
      const retained = retainDisplayedPrPanel(
        railOf(["bots", "pull-requests"]),
        "pull-requests",
        context({
          visibilityOverrideById: { "pull-requests": false },
        }),
      );

      expect(retained.hasPullRequests).toBe(false);
    });
  });
});
