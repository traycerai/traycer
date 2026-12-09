import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_USAGE_REQUIREMENT,
  supportsAntigravityUsage,
} from "@/lib/rate-limits/antigravity-usage-capability";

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

  it("requires the 6.1 line of host.getRateLimitUsage", () => {
    expect(ANTIGRAVITY_USAGE_REQUIREMENT).toEqual({
      method: "host.getRateLimitUsage",
      version: { major: 6, minor: 1 },
    });
  });
});
