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
});
