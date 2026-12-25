import { describe, expect, it } from "vitest";
import { keepItems } from "../keep-items";

describe("keepItems", () => {
  const first = { id: "a" };
  const second = { id: "b" };

  it("keeps the last list while the items are the same in order", () => {
    const last = [first, second];
    expect(keepItems(last, [first, second])).toBe(last);
  });

  it.each([
    ["another order", [second, first]],
    ["a shorter list", [first]],
    ["an equal copy of an item", [first, { id: "b" }]],
  ])("takes the next list for %s", (_name, next) => {
    expect(keepItems([first, second], next)).toBe(next);
  });
});
