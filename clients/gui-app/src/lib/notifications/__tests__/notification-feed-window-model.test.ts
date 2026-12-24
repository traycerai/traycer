import { describe, expect, it } from "vitest";
import { recentFeedItems } from "../notification-feed-window-model";

describe("recent notification groups", () => {
  const now = new Date(2026, 9, 15, 12).getTime();
  const older = new Date(2026, 9, 10, 12).getTime();

  it("omits Earlier when it is the only dated group", () => {
    const items = recentFeedItems({
      ids: ["older"],
      others: [],
      createdAtByFeedId: new Map([["older", older]]),
      now,
      relocatedIds: new Set(),
      suppressSoleEarlier: true,
    });
    expect(items.map((item) => item.kind)).toEqual(["row"]);
  });

  it("retains the sole Earlier heading in the phone layout", () => {
    const items = recentFeedItems({
      ids: ["older"],
      others: [],
      createdAtByFeedId: new Map([["older", older]]),
      now,
      relocatedIds: new Set(),
      suppressSoleEarlier: false,
    });
    expect(items.map((item) => item.kind)).toEqual(["separator", "row"]);
  });

  it("retains Earlier to distinguish it from today's activity", () => {
    const items = recentFeedItems({
      ids: ["today", "older"],
      others: [],
      createdAtByFeedId: new Map([
        ["today", now],
        ["older", older],
      ]),
      now,
      relocatedIds: new Set(),
      suppressSoleEarlier: true,
    });
    expect(
      items.flatMap((item) => (item.kind === "separator" ? [item.group] : [])),
    ).toEqual(["today", "earlier"]);
  });
});
