import { describe, expect, it } from "vitest";
import type {
  AntigravityRateLimitWindow,
  ProviderRateLimits,
  ProviderRateLimitWindow,
  RateLimitUnavailableReason,
} from "../schemas";
import { rateLimitUnavailableReasonSchemaV2 } from "../schemas";
import {
  classifyProviderRateLimits,
  classifyProviderRateLimitWindow,
  isTransientProviderRateLimitFailure,
  isTransientRateLimitUnavailableReason,
  liveProviderRateLimitWindows,
  providerRateLimitWindows,
  rateLimitFamilyAffectsModelSlug,
} from "../semantics";

describe("rate limit model family matching", () => {
  it("keeps Gemini pools separate from the shared Claude/GPT pool", () => {
    expect(rateLimitFamilyAffectsModelSlug("Gemini", "gemini-3-pro")).toBe(
      true,
    );
    expect(rateLimitFamilyAffectsModelSlug("Gemini", "claude-opus-4-7")).toBe(
      false,
    );
    expect(
      rateLimitFamilyAffectsModelSlug("Claude/GPT", "claude-opus-4-7"),
    ).toBe(true);
    expect(rateLimitFamilyAffectsModelSlug("Claude/GPT", "gpt-5.2-codex")).toBe(
      true,
    );
    expect(rateLimitFamilyAffectsModelSlug("Claude/GPT", "gemini-3-pro")).toBe(
      false,
    );
  });
});

const NOW = 1_000_000;

function window(
  usedPercent: number,
  durationMinutes: number | null,
  resetsAt: number | null,
): ProviderRateLimitWindow {
  return { usedPercent, durationMinutes, resetsAt };
}

function claude(
  fiveHour: ProviderRateLimitWindow | null,
  sevenDay: ProviderRateLimitWindow | null,
): ProviderRateLimits {
  return {
    provider: "claude-code",
    available: true,
    subscriptionType: null,
    fiveHour,
    sevenDay,
    sevenDayOpus: null,
    sevenDaySonnet: null,
    modelScoped: [],
    extraUsage: null,
  };
}

function codex(
  primary: ProviderRateLimitWindow | null,
  rateLimitReachedType: string | null,
): ProviderRateLimits {
  return {
    provider: "codex",
    available: true,
    planType: null,
    limitId: null,
    limitName: null,
    primary,
    secondary: null,
    extraWindows: [],
    credits: null,
    individualLimit: null,
    resetCredits: null,
    rateLimitReachedType,
  };
}

type AntigravityRateLimits = Extract<
  ProviderRateLimits,
  { provider: "antigravity" }
>;

function antigravityBucket(
  usedPercent: number,
  durationMinutes: number | null,
  resetsAt: number | null,
  bucketId: string,
): AntigravityRateLimitWindow {
  return { usedPercent, durationMinutes, resetsAt, bucketId, windowKind: null };
}

function antigravity(
  groups: AntigravityRateLimits["groups"],
): ProviderRateLimits {
  return {
    provider: "antigravity",
    available: true,
    planName: null,
    groups,
  };
}

function kimi(
  fiveHour: ProviderRateLimitWindow | null,
  weekly: ProviderRateLimitWindow | null,
  monthly: ProviderRateLimitWindow | null,
): ProviderRateLimits {
  return { provider: "kimi", available: true, fiveHour, weekly, monthly };
}

describe("classifyProviderRateLimitWindow", () => {
  it("warns short windows at 80% and long or undated windows at 95%", () => {
    expect(classifyProviderRateLimitWindow(window(79, 300, null))).toBe(
      "healthy",
    );
    expect(classifyProviderRateLimitWindow(window(80, 300, null))).toBe(
      "running_low",
    );
    expect(classifyProviderRateLimitWindow(window(94, 10_080, null))).toBe(
      "healthy",
    );
    expect(classifyProviderRateLimitWindow(window(95, 10_080, null))).toBe(
      "running_low",
    );
    expect(classifyProviderRateLimitWindow(window(94, null, null))).toBe(
      "healthy",
    );
    expect(classifyProviderRateLimitWindow(window(95, null, null))).toBe(
      "running_low",
    );
  });

  it("reports Limited at 100% for every duration", () => {
    expect(classifyProviderRateLimitWindow(window(100, 300, null))).toBe(
      "limited",
    );
    expect(classifyProviderRateLimitWindow(window(100, null, null))).toBe(
      "limited",
    );
  });
});

describe("classifyProviderRateLimits", () => {
  it("uses the most severe live window in a mixed snapshot", () => {
    expect(
      classifyProviderRateLimits(
        claude(window(80, 300, NOW + 1), window(96, 10_080, NOW + 1)),
        NOW,
      ),
    ).toBe("running_low");
  });

  it("ignores expired windows and becomes Unknown when all have expired", () => {
    const mixed = claude(
      window(100, 300, NOW - 1),
      window(40, 10_080, NOW + 1),
    );
    expect(liveProviderRateLimitWindows(mixed, NOW)).toEqual([
      window(40, 10_080, NOW + 1),
    ]);
    expect(classifyProviderRateLimits(mixed, NOW)).toBe("healthy");
    expect(
      classifyProviderRateLimits(
        claude(window(100, 300, NOW), window(96, 10_080, NOW - 1)),
        NOW,
      ),
    ).toBe("unknown");
  });

  it("returns Unknown for missing or unavailable detail", () => {
    expect(classifyProviderRateLimits(claude(null, null), NOW)).toBe("unknown");
    expect(
      classifyProviderRateLimits(
        { provider: "claude-code", available: false, reason: "timeout" },
        NOW,
      ),
    ).toBe("unknown");
  });

  it("honors a provider-authoritative hard-limit signal", () => {
    expect(
      classifyProviderRateLimits(
        codex(window(12, 300, NOW + 1), "primary"),
        NOW,
      ),
    ).toBe("limited");
  });

  it("discards an authoritative signal from a fully expired capture", () => {
    expect(
      classifyProviderRateLimits(
        codex(window(100, 300, NOW - 1), "primary"),
        NOW,
      ),
    ).toBe("unknown");
  });

  it("treats an OpenCode rate-limited window as limited even at a low percent", () => {
    expect(
      classifyProviderRateLimits(
        {
          provider: "opencode",
          available: true,
          credentialGeneration: "gen-1",
          fiveHour: {
            status: "rate-limited",
            usedPercent: 12,
            resetsAt: NOW + 1,
            durationMinutes: 300,
          },
          weekly: {
            status: "ok",
            usedPercent: 8,
            resetsAt: NOW + 1,
            durationMinutes: 10_080,
          },
          monthly: {
            status: "ok",
            usedPercent: 4,
            resetsAt: NOW + 1,
            durationMinutes: null,
          },
        },
        NOW,
      ),
    ).toBe("limited");
  });

  it("does not treat an expired OpenCode rate-limited window as limited", () => {
    expect(
      classifyProviderRateLimits(
        {
          provider: "opencode",
          available: true,
          credentialGeneration: "gen-1",
          fiveHour: {
            status: "rate-limited",
            usedPercent: 12,
            resetsAt: NOW - 1,
            durationMinutes: 300,
          },
          weekly: {
            status: "ok",
            usedPercent: 8,
            resetsAt: NOW - 1,
            durationMinutes: 10_080,
          },
          monthly: {
            status: "ok",
            usedPercent: 4,
            resetsAt: NOW - 1,
            durationMinutes: null,
          },
        },
        NOW,
      ),
    ).toBe("unknown");
  });
});

describe("providerRateLimitWindows / classifyProviderRateLimits for antigravity", () => {
  it("flattens every group's windows in wire order", () => {
    const rateLimits = antigravity([
      {
        displayName: "Gemini Models",
        description: null,
        windows: [
          antigravityBucket(10, 300, NOW + 1, "gemini-5h"),
          antigravityBucket(20, 10_080, NOW + 1, "gemini-weekly"),
        ],
      },
      {
        displayName: "Claude and GPT models",
        description: null,
        windows: [antigravityBucket(30, 300, NOW + 1, "3p-5h")],
      },
    ]);
    expect(providerRateLimitWindows(rateLimits)).toEqual([
      antigravityBucket(10, 300, NOW + 1, "gemini-5h"),
      antigravityBucket(20, 10_080, NOW + 1, "gemini-weekly"),
      antigravityBucket(30, 300, NOW + 1, "3p-5h"),
    ]);
  });

  // Every window feeds the shared severity rollup, not only the first
  // (Gemini) group's - the severity is account-wide, and a window in a later
  // group is exactly as authoritative as one in the first.
  it("reflects a limited window in a non-first group, not just the first group's", () => {
    const rateLimits = antigravity([
      {
        displayName: "Gemini Models",
        description: null,
        windows: [antigravityBucket(10, 300, NOW + 1, "gemini-5h")],
      },
      {
        displayName: "Claude and GPT models",
        description: null,
        windows: [antigravityBucket(100, 300, NOW + 1, "3p-5h")],
      },
    ]);
    expect(classifyProviderRateLimits(rateLimits, NOW)).toBe("limited");
  });

  it("stays healthy when every group's windows are well under their thresholds", () => {
    const rateLimits = antigravity([
      {
        displayName: "Gemini Models",
        description: null,
        windows: [antigravityBucket(10, 300, NOW + 1, "gemini-5h")],
      },
      {
        displayName: "Claude and GPT models",
        description: null,
        windows: [antigravityBucket(15, 300, NOW + 1, "3p-5h")],
      },
    ]);
    expect(classifyProviderRateLimits(rateLimits, NOW)).toBe("healthy");
  });

  it("returns no windows for a snapshot whose groups all report none", () => {
    expect(
      providerRateLimitWindows(
        antigravity([
          { displayName: "Gemini Models", description: null, windows: [] },
        ]),
      ),
    ).toEqual([]);
  });
});

describe("providerRateLimitWindows / classifyProviderRateLimits for kimi", () => {
  it("returns the served windows in 5-hour, weekly, monthly order and drops the null ones", () => {
    const fiveHour = window(10, 300, NOW + 1);
    const weekly = window(20, 10_080, NOW + 1);
    const monthly = window(30, 43_200, NOW + 1);
    expect(providerRateLimitWindows(kimi(fiveHour, weekly, monthly))).toEqual([
      fiveHour,
      weekly,
      monthly,
    ]);
    expect(providerRateLimitWindows(kimi(null, weekly, null))).toEqual([
      weekly,
    ]);
    expect(providerRateLimitWindows(kimi(null, null, null))).toEqual([]);
  });

  it("feeds only the live windows to the severity rollup", () => {
    const live = window(40, 10_080, NOW + 1);
    expect(
      liveProviderRateLimitWindows(
        kimi(window(100, 300, NOW - 1), live, null),
        NOW,
      ),
    ).toEqual([live]);
  });

  it("is limited when a window other than the first is at 100%", () => {
    expect(
      classifyProviderRateLimits(
        kimi(window(10, 300, NOW + 1), null, window(100, 43_200, NOW + 1)),
        NOW,
      ),
    ).toBe("limited");
  });

  it("is Unknown, not Healthy, when the snapshot carries no window", () => {
    expect(classifyProviderRateLimits(kimi(null, null, null), NOW)).toBe(
      "unknown",
    );
  });
});

// The distinction is load-bearing on both sides of the wire (see
// `isTransientRateLimitUnavailableReason`'s doc comment): `usage_fetch_failed`
// / `timeout` / `connection_failed` describe a failed ATTEMPT and must not
// replace a previously retained reading; every other reason is authoritative.
// Iterating the live v2 enum (rather than a fixed local list) means a reason
// added to the enum later is automatically exercised here too - it cannot go
// silently unclassified.
const TRANSIENT_REASONS: ReadonlySet<RateLimitUnavailableReason> = new Set([
  "usage_fetch_failed",
  "timeout",
  "connection_failed",
]);

describe("isTransientRateLimitUnavailableReason / isTransientProviderRateLimitFailure", () => {
  it("classifies every value of the v2 reason enum", () => {
    // Positive control: a loop over an empty/miscollected list would pass
    // vacuously and prove nothing - guard against that before trusting the
    // loop below.
    expect(rateLimitUnavailableReasonSchemaV2.options.length).toBeGreaterThan(
      0,
    );
    for (const reason of rateLimitUnavailableReasonSchemaV2.options) {
      expect(isTransientRateLimitUnavailableReason(reason)).toBe(
        TRANSIENT_REASONS.has(reason),
      );
    }
  });

  it("mirrors the same classification at the snapshot level for every unavailable reason", () => {
    for (const reason of rateLimitUnavailableReasonSchemaV2.options) {
      const rateLimits: ProviderRateLimits = {
        provider: "claude-code",
        available: false,
        reason,
      };
      expect(isTransientProviderRateLimitFailure(rateLimits)).toBe(
        TRANSIENT_REASONS.has(reason),
      );
    }
  });

  it("is never transient for an available: true snapshot - it IS the reading", () => {
    expect(
      isTransientProviderRateLimitFailure(claude(window(10, 300, null), null)),
    ).toBe(false);
  });
});
