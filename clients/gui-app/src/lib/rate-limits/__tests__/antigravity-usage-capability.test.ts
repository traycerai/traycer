import { describe, expect, it } from "vitest";
import { supportsAntigravityUsage } from "@/lib/rate-limits/antigravity-usage-capability";

describe("supportsAntigravityUsage", () => {
  it.each([
    [{ major: 6, minor: 0 }, false],
    [{ major: 6, minor: 1 }, true],
    [{ major: 6, minor: 2 }, true],
    [{ major: 5, minor: 9 }, false],
    [false, false],
    [null, false],
  ] as const)("reads %j as %s", (version, expected) => {
    expect(supportsAntigravityUsage(version)).toBe(expected);
  });
});
