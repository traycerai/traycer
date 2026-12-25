import { describe, expect, it, vi } from "vitest";
import { dayWord } from "../placements";

// The answer link hook beside this reaches React Native.
vi.mock("../../context", () => ({}));

describe("dayWord", () => {
  const now = new Date(2026, 5, 17, 0, 5).getTime();

  it("lowercases today and yesterday by calendar day, not by hours", () => {
    expect(dayWord(now, now)).toBe("today");
    expect(dayWord(new Date(2026, 5, 16, 23, 55).getTime(), now)).toBe(
      "yesterday",
    );
  });

  it("keeps a weekday's capital", () => {
    const at = new Date(2026, 5, 12, 12).getTime();
    expect(dayWord(at, now)).toBe(
      new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(at),
    );
  });
});
