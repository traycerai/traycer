import { describe, expect, it } from "vitest";
import { viewEyeWordsFit } from "@/components/courier/view-eye-slot";

describe("viewEyeWordsFit", () => {
  it("requires 16 px beyond the words before opening", () => {
    expect(viewEyeWordsFit({ free: 115, words: 100, fitBefore: false })).toBe(
      false,
    );
    expect(viewEyeWordsFit({ free: 116, words: 100, fitBefore: false })).toBe(
      true,
    );
  });

  it("keeps the words down to 4 px of margin once open, and drops below 4 px", () => {
    expect(viewEyeWordsFit({ free: 104, words: 100, fitBefore: true })).toBe(
      true,
    );
    expect(viewEyeWordsFit({ free: 103, words: 100, fitBefore: true })).toBe(
      false,
    );
  });

  it("stays closed across the 4..15 px hysteresis band when previously closed", () => {
    expect(viewEyeWordsFit({ free: 104, words: 100, fitBefore: false })).toBe(
      false,
    );
    expect(viewEyeWordsFit({ free: 110, words: 100, fitBefore: false })).toBe(
      false,
    );
  });
});
