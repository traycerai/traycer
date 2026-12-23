import { describe, expect, it } from "vitest";
import { projectLandingLayout } from "../landing-layout";

describe("projectLandingLayout", () => {
  it("clears a draft selection from a strip-order-only layout", () => {
    const { layout } = projectLandingLayout({
      stripOrder: [
        { kind: "draft", id: "D" },
        { kind: "epic", id: "E" },
      ],
      activeItemId: "tab:draft:D",
    });
    expect(layout).toMatchObject({
      stripOrder: [{ kind: "epic", id: "E" }],
      activeItemId: null,
    });
  });

  it("keeps a non-draft selection in a strip-order-only layout", () => {
    const { layout } = projectLandingLayout({
      stripOrder: [
        { kind: "draft", id: "D" },
        { kind: "epic", id: "E" },
      ],
      activeItemId: "tab:epic:E",
    });
    expect(layout).toMatchObject({ activeItemId: "tab:epic:E" });
  });

  it("carries a draft's split as its placement, and nothing of the group or customization an older layout saved", () => {
    const split = {
      kind: "split",
      id: "split-d-e",
      left: { kind: "tab", ref: { kind: "draft", id: "D" } },
      right: { kind: "tab", ref: { kind: "epic", id: "E" } },
      focusedSide: "left",
      routeBackingSide: "left",
      leftRatio: 0.5,
    };

    const projected = projectLandingLayout({
      version: 2,
      items: [split],
      activeItemId: "split-d-e",
      activationHistory: [{ kind: "draft", id: "D" }],
      customizations: { "draft:D": { color: "slate", groupId: "work" } },
      groups: { work: { name: "Work" } },
    });

    expect(projected.hasDraft).toBe(true);
    expect(projected.placements).toEqual([
      {
        ref: { kind: "draft", id: "D" },
        index: 0,
        historyIndex: 0,
        placement: { split },
      },
    ]);
  });
});
