import { describe, expect, it } from "vitest";
import { truncateMiddle } from "@/lib/middle-truncation";

/** Every UTF-16 unit one wide, the ellipsis too. */
function truncate(text: string, width: number): string {
  return truncateMiddle({
    text,
    width,
    ellipsisWidth: 1,
    measure: (start, end) => end - start,
  });
}

describe("truncateMiddle", () => {
  it("starts the tail at a separator, the longest inside half the width", () => {
    const branch = "feature/carrier-webhooks/prevent-duplicate-deliveries";
    expect(truncate(branch, 31)).toBe("feature/carrier-web…-deliveries");
    expect(truncate(branch, 45)).toBe(
      "feature/carrier-webhook…-duplicate-deliveries",
    );
  });

  it("drops a head too short to read", () => {
    expect(truncate("feature/prevent-deliveries", 14)).toBe("…-deliveries");
  });

  it("cuts the end when no separator leaves a tail that fits", () => {
    expect(truncate("deliveries", 6)).toBe("deliv…");
  });

  it("never cuts an emoji in two", () => {
    expect(truncate("chart 👩🏽‍💻 v2", 9)).toBe("chart …");
  });
});
