import { describe, expect, it } from "vitest";
import { callerCollisionPadding } from "@/components/ui/safe-area-collision-padding";

const INSETS = { top: 0, right: 0, bottom: 21, left: 47 };

describe("callerCollisionPadding", () => {
  it("is the insets for a caller that passes none", () => {
    expect(callerCollisionPadding(INSETS, undefined, undefined)).toEqual(
      INSETS,
    );
  });

  it.each([
    [12, { top: 12, right: 12, bottom: 21, left: 47 }],
    [
      { left: 60, bottom: 8 },
      { top: 0, right: 0, bottom: 21, left: 60 },
    ],
  ])(
    "takes the larger of the inset and the padding %j on each side",
    (padding, expected) => {
      expect(callerCollisionPadding(INSETS, padding, undefined)).toEqual(
        expected,
      );
    },
  );

  it("keeps the padding as given inside the caller's own boundary", () => {
    expect(callerCollisionPadding(INSETS, 12, document.body)).toBe(12);
  });
});
