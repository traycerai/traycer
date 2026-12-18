import { describe, expect, it } from "vitest";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import { downgradeResponseAcrossMajors } from "@traycer/protocol/framework/index";
import { providersRefreshProfileStatusUpgradeV30ToV40 } from "@traycer/protocol/host/rate-limit/contracts";
import {
  agentGetProviderProfileRateLimitsResponseSchemaV7,
  agentGetProviderProfileRateLimitsResponseSchemaV8,
  agentGetProviderProfileRateLimitsUpgradeV70ToV80,
} from "@traycer/protocol/host/agent/profiles";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  degradeProviderRateLimitsToV151,
  providerRateLimitsSchema,
  providerRateLimitsSchemaV151,
  providersConsumeRateLimitResetCreditRequestSchema,
  providersConsumeRateLimitResetCreditResponseSchema,
  providersRefreshProfileStatusResponseSchema,
  providersRefreshProfileStatusResponseSchemaV30,
  rateLimitUnavailableReasonSchemaV2,
  rateLimitUnavailableReasonSchemaV3,
  rateLimitUsageRequestSchemaV40,
  rateLimitUsageResponseSchemaV60,
  type ProviderRateLimits,
} from "@traycer/protocol/host/rate-limit/schemas";

describe("providers.consumeRateLimitResetCredit schemas", () => {
  it("accepts a profile-scoped idempotent Codex reset request and every upstream outcome", () => {
    expect(
      providersConsumeRateLimitResetCreditRequestSchema.parse({
        providerId: "codex",
        profileId: "personal",
        idempotencyKey: "reset-attempt-1",
        creditId: "credit-1",
      }),
    ).toEqual({
      providerId: "codex",
      profileId: "personal",
      idempotencyKey: "reset-attempt-1",
      creditId: "credit-1",
    });

    expect(
      providersConsumeRateLimitResetCreditRequestSchema.parse({
        providerId: "codex",
        profileId: null,
        idempotencyKey: "reset-attempt-ambient",
      }),
    ).toEqual({
      providerId: "codex",
      profileId: null,
      idempotencyKey: "reset-attempt-ambient",
      creditId: null,
    });

    ["reset", "nothingToReset", "noCredit", "alreadyRedeemed"].forEach(
      (outcome) => {
        expect(
          providersConsumeRateLimitResetCreditResponseSchema.parse({ outcome }),
        ).toEqual({ outcome });
      },
    );
  });

  it("rejects another provider and an empty idempotency key", () => {
    expect(
      providersConsumeRateLimitResetCreditRequestSchema.safeParse({
        providerId: "claude-code",
        profileId: null,
        idempotencyKey: "attempt",
      }).success,
    ).toBe(false);
    expect(
      providersConsumeRateLimitResetCreditRequestSchema.safeParse({
        providerId: "codex",
        profileId: null,
        idempotencyKey: "",
      }).success,
    ).toBe(false);
    expect(
      providersConsumeRateLimitResetCreditRequestSchema.safeParse({
        providerId: "codex",
        profileId: null,
        idempotencyKey: "attempt",
        creditId: "",
      }).success,
    ).toBe(false);
  });
});

// `providerRateLimitsSchema` is a plain `z.union`, not a `z.discriminatedUnion`,
// because its "unavailable" arm's `provider` field ranges over the full
// provider-id enum, which overlaps the `"codex"` / `"claude-code"` literals the
// other two arms use as their tag. A `z.discriminatedUnion` with that overlap
// throws a raw (non-`ZodError`) "Duplicate discriminator value" error the first
// time it's parsed - `safeParse` can't catch it, so these tests must call
// `.parse()`/`.safeParse()` for real to catch a regression back to
// `discriminatedUnion`.
describe("providerRateLimitsSchema", () => {
  it("parses an available codex snapshot with per-limit breakdown and reset credits", () => {
    const codex = {
      provider: "codex" as const,
      available: true as const,
      planType: "plus",
      limitId: "plus-primary",
      limitName: "Plus",
      primary: {
        usedPercent: 42,
        resetsAt: 1735689600000,
        durationMinutes: 300,
      },
      secondary: null,
      extraWindows: [
        {
          limitId: "plus-secondary",
          limitName: "Plus (weekly)",
          primary: {
            usedPercent: 12,
            resetsAt: 1735776000000,
            durationMinutes: 10080,
          },
          secondary: null,
        },
      ],
      credits: { hasCredits: true, unlimited: false, balance: "10.00" },
      individualLimit: null,
      resetCredits: {
        availableCount: 2,
        credits: [
          {
            id: "credit-1",
            resetType: "codexRateLimits",
            status: "available",
            grantedAt: 1735689600000,
            expiresAt: 1735776000000,
            title: "Manual reset",
            description: null,
          },
        ],
      },
      rateLimitReachedType: null,
    };
    expect(providerRateLimitsSchema.parse(codex)).toEqual(codex);
  });

  it("parses an available claude-code snapshot with window durations", () => {
    const claudeCode = {
      provider: "claude-code" as const,
      available: true as const,
      subscriptionType: "max",
      fiveHour: { usedPercent: 10, resetsAt: null, durationMinutes: 300 },
      sevenDay: null,
      sevenDayOpus: null,
      sevenDaySonnet: null,
      modelScoped: [
        {
          displayName: "Opus",
          usedPercent: 5,
          resetsAt: null,
          durationMinutes: null,
        },
      ],
      extraUsage: null,
    };
    expect(providerRateLimitsSchema.parse(claudeCode)).toEqual(claudeCode);
  });

  it("parses an available openrouter snapshot", () => {
    const openRouter = {
      provider: "openrouter" as const,
      available: true as const,
      limit: 100,
      limitRemaining: 40,
      dailySpend: 1.5,
      weeklySpend: 10.25,
      monthlySpend: 42,
      totalCredits: 100,
      totalUsage: 58,
      balance: 42,
    };
    expect(providerRateLimitsSchema.parse(openRouter)).toEqual(openRouter);
  });

  it("parses an available kilocode snapshot", () => {
    const kiloCode = {
      provider: "kilocode" as const,
      available: true as const,
      creditBalance: 25.5,
      passState: "active",
    };
    expect(providerRateLimitsSchema.parse(kiloCode)).toEqual(kiloCode);
  });

  it("parses an unavailable snapshot for a provider id shared with an available arm", () => {
    const unavailable = {
      provider: "codex" as const,
      available: false as const,
      reason: "timeout" as const,
    };
    expect(providerRateLimitsSchema.parse(unavailable)).toEqual(unavailable);

    const claudeUnavailable = {
      provider: "claude-code" as const,
      available: false as const,
      reason: "rate_limits_not_available" as const,
    };
    expect(providerRateLimitsSchema.parse(claudeUnavailable)).toEqual(
      claudeUnavailable,
    );
  });

  it("parses an unavailable snapshot with the insufficient_permissions reason", () => {
    const unavailable = {
      provider: "droid" as const,
      available: false as const,
      reason: "insufficient_permissions" as const,
    };
    expect(providerRateLimitsSchema.parse(unavailable)).toEqual(unavailable);
  });

  it("rejects a reason outside the closed unavailable-reason set", () => {
    const invalid = {
      provider: "codex" as const,
      available: false as const,
      reason: "not_logged_in",
    };
    expect(providerRateLimitsSchema.safeParse(invalid).success).toBe(false);
  });
});

describe("rateLimitUnavailableReasonSchemaV2 / rateLimitUnavailableReasonSchemaV3", () => {
  it("keeps v2 rejecting not_signed_in while v3 accepts it and every v2 reason", () => {
    expect(
      rateLimitUnavailableReasonSchemaV2.safeParse("not_signed_in").success,
    ).toBe(false);
    for (const reason of rateLimitUnavailableReasonSchemaV2.options) {
      expect(rateLimitUnavailableReasonSchemaV2.safeParse(reason).success).toBe(
        true,
      );
      expect(rateLimitUnavailableReasonSchemaV3.safeParse(reason).success).toBe(
        true,
      );
    }
    expect(
      rateLimitUnavailableReasonSchemaV3.safeParse("not_signed_in").success,
    ).toBe(true);
  });
});

describe("grok rate-limit arm", () => {
  const grokAvailableWithPeriod = {
    provider: "grok" as const,
    available: true as const,
    subscriptionTier: "SuperGrok",
    periodType: "USAGE_PERIOD_TYPE_WEEKLY",
    periodStart: 1753142400000,
    periodEnd: 1753747200000,
    period: {
      usedPercent: 12,
      resetsAt: 1753747200000,
      durationMinutes: 10080,
    },
    monthlyLimit: null,
    onDemandCap: 0,
    onDemandUsed: 0,
    prepaidBalance: 0,
  };

  const grokAvailablePeriodLess = {
    provider: "grok" as const,
    available: true as const,
    subscriptionTier: "SuperGrok",
    periodType: "USAGE_PERIOD_TYPE_WEEKLY",
    periodStart: 1753142400000,
    periodEnd: 1753747200000,
    period: null,
    monthlyLimit: null,
    onDemandCap: null,
    onDemandUsed: null,
    prepaidBalance: null,
  };

  it("parses a grok-available snapshot on the live union and 6.1 response", () => {
    expect(providerRateLimitsSchema.parse(grokAvailableWithPeriod)).toEqual(
      grokAvailableWithPeriod,
    );
    expect(providerRateLimitsSchema.parse(grokAvailablePeriodLess)).toEqual(
      grokAvailablePeriodLess,
    );
    expect(
      rateLimitUsageResponseSchemaV60.parse({
        totalTokens: 0,
        remainingTokens: 0,
        providerRateLimits: grokAvailableWithPeriod,
      }),
    ).toMatchObject({
      providerRateLimits: { provider: "grok", available: true },
    });
  });

  it("rejects a grok period whose reset disagrees with its period end", () => {
    expect(
      providerRateLimitsSchema.safeParse({
        ...grokAvailableWithPeriod,
        period: {
          ...grokAvailableWithPeriod.period,
          resetsAt: grokAvailableWithPeriod.periodEnd + 1,
        },
      }).success,
    ).toBe(false);
  });

  it("rejects a grok period with no reset when its period end is known", () => {
    expect(
      providerRateLimitsSchema.safeParse({
        ...grokAvailableWithPeriod,
        period: {
          ...grokAvailableWithPeriod.period,
          resetsAt: null,
        },
      }).success,
    ).toBe(false);
  });
});

describe("Hugging Face rate-limit arm", () => {
  const huggingFaceAvailable = {
    provider: "huggingface" as const,
    available: true as const,
    includedUsd: 2,
    usedUsd: 0.5,
    remainingIncludedUsd: 1.5,
    limitUsd: 10,
    remainingLimitUsd: 9.5,
    numRequests: 42,
    periodStart: "2026-08-01T00:00:00.000Z",
    periodEnd: "2026-09-01T00:00:00.000Z",
  };

  // The spend-only shape: an account with no included allowance and no spend
  // limit. Every derived field is null rather than a misleading zero.
  const huggingFaceSpendOnly = {
    ...huggingFaceAvailable,
    includedUsd: null,
    remainingIncludedUsd: null,
    limitUsd: null,
    remainingLimitUsd: null,
    numRequests: null,
    periodStart: null,
    periodEnd: null,
  };

  it("accepts a Hugging Face arm on the live union and 6.1 response", () => {
    for (const snapshot of [huggingFaceAvailable, huggingFaceSpendOnly]) {
      expect(providerRateLimitsSchema.parse(snapshot)).toEqual(snapshot);
      expect(
        rateLimitUsageResponseSchemaV60.parse({
          totalTokens: 0,
          remainingTokens: 0,
          providerRateLimits: snapshot,
        }),
      ).toMatchObject({ providerRateLimits: snapshot });
    }
  });

  it("requires usedUsd - the one field the endpoint always carries", () => {
    const { usedUsd: _omitted, ...withoutUsed } = huggingFaceAvailable;
    expect(() => providerRateLimitsSchema.parse(withoutUsed)).toThrow();
  });
});

describe("OpenCode rate-limit arm", () => {
  const openCodeAvailable = {
    provider: "opencode" as const,
    available: true as const,
    credentialGeneration: "gen-opencode-1",
    fiveHour: {
      status: "ok" as const,
      usedPercent: 10,
      resetsAt: 1_784_678_400_000,
      durationMinutes: 300,
    },
    weekly: {
      status: "rate-limited" as const,
      usedPercent: 20,
      resetsAt: 1_785_283_200_000,
      durationMinutes: 10_080,
    },
    monthly: {
      status: "ok" as const,
      usedPercent: 30,
      resetsAt: 1_787_011_200_000,
      durationMinutes: null,
    },
  };

  const openCodeUnavailable = {
    provider: "opencode" as const,
    available: false as const,
    reason: "timeout" as const,
    credentialGeneration: "gen-opencode-1",
  };

  it("accepts an OpenCode arm and generation on the live union and 6.1 response", () => {
    expect(providerRateLimitsSchema.parse(openCodeAvailable)).toEqual(
      openCodeAvailable,
    );
    expect(providerRateLimitsSchema.parse(openCodeUnavailable)).toEqual(
      openCodeUnavailable,
    );
    expect(
      rateLimitUsageResponseSchemaV60.parse({
        totalTokens: 0,
        remainingTokens: 0,
        providerRateLimits: openCodeAvailable,
      }),
    ).toMatchObject({ providerRateLimits: openCodeAvailable });
    expect(() =>
      providerRateLimitsSchema.parse({
        ...openCodeAvailable,
        credentialGeneration: undefined,
      }),
    ).toThrow();
  });
});

// `host.getRateLimitUsage`'s `force` opt-out (see
// `rateLimitUsageRequestSchemaV40`'s doc comment). ABSENT means force, so the
// field is `.optional()` rather than `.default(true)` specifically to stay
// ABSENT (not merely `undefined`) on a request that never opts out.
describe("rateLimitUsageRequestSchemaV40 force opt-out", () => {
  it("parses force: true and force: false", () => {
    expect(
      rateLimitUsageRequestSchemaV40.parse({
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        force: true,
      }).force,
    ).toBe(true);
    expect(
      rateLimitUsageRequestSchemaV40.parse({
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        force: false,
      }).force,
    ).toBe(false);
  });

  it("leaves force ABSENT - not merely undefined - when the caller omits it", () => {
    const parsed = rateLimitUsageRequestSchemaV40.parse({
      accountContext: DEFAULT_ACCOUNT_CONTEXT,
    });
    expect("force" in parsed).toBe(false);
    expect(parsed.force).toBeUndefined();
  });
});

describe("cursor rate-limit arm", () => {
  const CYCLE_START = 1786921855000;
  const CYCLE_END = 1789600255000;

  const CYCLE_MINUTES = (CYCLE_END - CYCLE_START) / 60_000;

  const cursorAvailable = {
    provider: "cursor",
    available: true,
    cycleStart: CYCLE_START,
    cycleEnd: CYCLE_END,
    // The two Spending-page buckets; the blended included-usage pool travels
    // as the money fields below, never as a window.
    cursorModels: {
      usedPercent: 6.0925,
      resetsAt: CYCLE_END,
      durationMinutes: CYCLE_MINUTES,
    },
    otherModels: {
      usedPercent: 38.446,
      resetsAt: CYCLE_END,
      durationMinutes: CYCLE_MINUTES,
    },
    includedLimitUsd: 400,
    usedUsd: 314.08,
    remainingUsd: 85.92,
    bonusUsedUsd: null,
    onDemandLimitType: "user",
    // Cents on the wire: a $1 on-demand limit arrives as individualLimit 100.
    onDemandLimitUsd: 1,
    onDemandUsedUsd: null,
    onDemandRemainingUsd: 1,
    displayMessage: "You've used 79% of your included usage",
  } as const;

  it("rides the live union and 6.1 response", () => {
    expect(providerRateLimitsSchema.parse(cursorAvailable)).toEqual(
      cursorAvailable,
    );
    expect(
      rateLimitUsageResponseSchemaV60.parse({
        totalTokens: 0,
        remainingTokens: 0,
        providerRateLimits: cursorAvailable,
      }),
    ).toMatchObject({ providerRateLimits: cursorAvailable });
  });

  // The wire-boundary invariant: the host synthesizes each window's reset
  // FROM the cycle end, so they can never disagree on the same payload.
  it("rejects a measured bucket whose resetsAt disagrees with cycleEnd", () => {
    for (const key of ["cursorModels", "otherModels"] as const) {
      expect(() =>
        providerRateLimitsSchema.parse({
          ...cursorAvailable,
          [key]: { ...cursorAvailable[key], resetsAt: CYCLE_END + 1 },
        }),
      ).toThrow();
    }
  });

  it("accepts an unmeasured snapshot that keeps only the cycle bounds", () => {
    const unmeasured = {
      ...cursorAvailable,
      cursorModels: null,
      otherModels: null,
      includedLimitUsd: null,
      usedUsd: null,
      remainingUsd: null,
    };
    expect(providerRateLimitsSchema.parse(unmeasured)).toEqual(unmeasured);
  });
});

describe("antigravity rate-limit arm", () => {
  const antigravityAvailable = {
    provider: "antigravity" as const,
    available: true as const,
    planName: "Google AI Pro",
    groups: [
      {
        displayName: "Gemini Models",
        description: "Gemini 3 Pro and Gemini 3 Flash",
        windows: [
          {
            usedPercent: 12,
            resetsAt: 1_735_689_600_000,
            durationMinutes: 300,
            bucketId: "gemini-5h",
            windowKind: "5h",
          },
          {
            usedPercent: 40,
            resetsAt: 1_736_294_400_000,
            durationMinutes: 10_080,
            bucketId: "gemini-weekly",
            windowKind: "weekly",
          },
        ],
      },
      {
        displayName: "Claude and GPT models",
        description: null,
        windows: [
          {
            usedPercent: 8,
            resetsAt: 1_735_689_600_000,
            durationMinutes: 300,
            bucketId: "3p-5h",
            windowKind: "5h",
          },
        ],
      },
    ],
  };

  it("parses an antigravity arm on the live union and 6.1 response", () => {
    expect(providerRateLimitsSchema.parse(antigravityAvailable)).toEqual(
      antigravityAvailable,
    );
    expect(
      rateLimitUsageResponseSchemaV60.parse({
        totalTokens: 0,
        remainingTokens: 0,
        providerRateLimits: antigravityAvailable,
      }),
    ).toMatchObject({ providerRateLimits: antigravityAvailable });
  });
});

describe("kimi arm, not_signed_in, and surviving rate-limit downgrade bridges", () => {
  const WINDOW_5H = {
    usedPercent: 12,
    resetsAt: 1_735_689_600_000,
    durationMinutes: 300,
  };
  const WINDOW_WEEKLY = {
    usedPercent: 40,
    resetsAt: 1_736_294_400_000,
    durationMinutes: 10_080,
  };
  const WINDOW_MONTHLY = {
    usedPercent: 4,
    resetsAt: 1_738_368_000_000,
    durationMinutes: 43_200,
  };

  const kimiAvailable = {
    provider: "kimi" as const,
    available: true as const,
    fiveHour: WINDOW_5H,
    weekly: WINDOW_WEEKLY,
    monthly: WINDOW_MONTHLY,
  };

  const kimiUnsupported = {
    provider: "kimi" as const,
    available: false as const,
    reason: "unsupported_provider" as const,
  };

  const antigravityAvailable = {
    provider: "antigravity" as const,
    available: true as const,
    planName: "Google AI Pro",
    groups: [],
  };

  const codexUnavailable = {
    provider: "codex" as const,
    available: false as const,
    reason: "cli_not_found" as const,
  };

  const notSignedIn = {
    provider: "claude-code" as const,
    available: false as const,
    reason: "not_signed_in" as const,
  };

  const notAvailable = { ...notSignedIn, reason: "rate_limits_not_available" };

  const DOWNGRADE_UNSUPPORTED_ERROR = {
    code: "DOWNGRADE_UNSUPPORTED" as const,
    message:
      "Reading this provider's rate limits requires a newer Traycer client.",
  };

  const usage = (providerRateLimits: ProviderRateLimits | null) =>
    rateLimitUsageResponseSchemaV60.parse({
      totalTokens: 0,
      remainingTokens: 0,
      providerRateLimits,
    });

  it("registers host.getRateLimitUsage starting at 6.1 and parses request and snapshot response", () => {
    const methodRegistry = hostRpcRegistry["host.getRateLimitUsage"];
    expect(Object.keys(methodRegistry).filter((k) => /^\d+$/.test(k))).toEqual([
      "6",
    ]);
    expect(Object.keys(methodRegistry[6].versions)).toEqual(["1"]);
    const contract = methodRegistry[6].versions[1].contract;
    expect(contract.schemaVersion).toEqual({
      major: 6,
      minor: 1,
    });
    expect(
      contract.requestSchema.parse({
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        providerId: "antigravity",
        profileId: null,
        force: false,
      }),
    ).toEqual({
      accountContext: DEFAULT_ACCOUNT_CONTEXT,
      providerId: "antigravity",
      profileId: null,
      force: false,
    });
    expect(contract.responseSchema.parse(usage(antigravityAvailable))).toEqual({
      totalTokens: 0,
      remainingTokens: 0,
      providerRateLimits: antigravityAvailable,
    });
  });

  it("accepts not_signed_in on the live union and rejects it on frozen refresh/profile lines", () => {
    expect(providerRateLimitsSchema.parse(notSignedIn)).toEqual(notSignedIn);
    expect(providerRateLimitsSchemaV151.safeParse(notSignedIn).success).toBe(
      false,
    );
    expect(
      agentGetProviderProfileRateLimitsResponseSchemaV7.safeParse({
        rateLimits: notSignedIn,
        usageUpdatedAt: null,
      }).success,
    ).toBe(false);
    expect(
      providersRefreshProfileStatusResponseSchemaV30.safeParse({
        providerRateLimits: notSignedIn,
      }).success,
    ).toBe(false);
  });

  it("parses a kimi-available snapshot on the live 6.1 response, with every window or with null ones", () => {
    expect(usage(kimiAvailable).providerRateLimits).toEqual(kimiAvailable);
    const partial = {
      ...kimiAvailable,
      fiveHour: null,
      weekly: WINDOW_WEEKLY,
      monthly: null,
    };
    expect(usage(partial).providerRateLimits).toEqual(partial);
    const empty = {
      ...kimiAvailable,
      fiveHour: null,
      weekly: null,
      monthly: null,
    };
    expect(usage(empty).providerRateLimits).toEqual(empty);
  });

  it("upgrades a v3.0 refresh response and a v7.0 profile rate-limits response as the identity", () => {
    const refresh = providersRefreshProfileStatusResponseSchemaV30.parse({
      providerRateLimits: codexUnavailable,
    });
    expect(
      providersRefreshProfileStatusUpgradeV30ToV40.upgradeResponse(refresh),
    ).toEqual(refresh);

    const profile = agentGetProviderProfileRateLimitsResponseSchemaV7.parse({
      rateLimits: codexUnavailable,
      usageUpdatedAt: null,
    });
    expect(
      agentGetProviderProfileRateLimitsUpgradeV70ToV80.upgradeResponse(profile),
    ).toEqual(profile);
  });

  describe("providers.refreshProfileStatus 4.0 -> N", () => {
    const refreshRegistry = hostRpcRegistry["providers.refreshProfileStatus"];

    it.each([3, 2, 1] as const)(
      "degrades a kimi-available snapshot to the unsupported_provider row through the registry 4 -> %i",
      (toMajor) => {
        expect(
          downgradeResponseAcrossMajors(
            refreshRegistry,
            4,
            toMajor,
            providersRefreshProfileStatusResponseSchema.parse({
              providerRateLimits: kimiAvailable,
            }),
          ),
        ).toEqual({
          ok: true,
          value: { providerRateLimits: kimiUnsupported },
        });
      },
    );

    it.each([3, 2, 1] as const)(
      "maps not_signed_in to rate_limits_not_available through the registry 4 -> %i",
      (toMajor) => {
        expect(
          downgradeResponseAcrossMajors(
            refreshRegistry,
            4,
            toMajor,
            providersRefreshProfileStatusResponseSchema.parse({
              providerRateLimits: notSignedIn,
            }),
          ),
        ).toEqual({ ok: true, value: { providerRateLimits: notAvailable } });
      },
    );

    // The degrade is Kimi-only: an arm the 1.0 line cannot represent still
    // fails closed.
    it("still refuses an antigravity-available snapshot through the registry 4 -> 1", () => {
      expect(
        downgradeResponseAcrossMajors(
          refreshRegistry,
          4,
          1,
          providersRefreshProfileStatusResponseSchema.parse({
            providerRateLimits: antigravityAvailable,
          }),
        ),
      ).toEqual({
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message:
            "Refreshing this provider's profile status requires a newer Traycer client.",
        },
      });
    });

    it.each([3, 2, 1] as const)(
      "passes a codex unavailable snapshot through the registry 4 -> %i",
      (toMajor) => {
        const response = providersRefreshProfileStatusResponseSchema.parse({
          providerRateLimits: codexUnavailable,
        });
        expect(
          downgradeResponseAcrossMajors(refreshRegistry, 4, toMajor, response),
        ).toEqual({ ok: true, value: response });
      },
    );
  });

  describe("agent.getProviderProfileRateLimits 8.0 -> N", () => {
    const profileRegistry =
      hostRpcRegistry["agent.getProviderProfileRateLimits"];

    it.each([7, 6, 5, 4, 3, 2, 1] as const)(
      "degrades a kimi-available snapshot to the unsupported_provider row through the registry 8 -> %i",
      (toMajor) => {
        expect(
          downgradeResponseAcrossMajors(
            profileRegistry,
            8,
            toMajor,
            agentGetProviderProfileRateLimitsResponseSchemaV8.parse({
              rateLimits: kimiAvailable,
              usageUpdatedAt: 1_735_689_600_000,
            }),
          ),
        ).toEqual({
          ok: true,
          value: {
            rateLimits: kimiUnsupported,
            usageUpdatedAt: 1_735_689_600_000,
          },
        });
      },
    );

    it.each([7, 6, 5, 4, 3, 2, 1] as const)(
      "maps not_signed_in to rate_limits_not_available through the registry 8 -> %i",
      (toMajor) => {
        expect(
          downgradeResponseAcrossMajors(
            profileRegistry,
            8,
            toMajor,
            agentGetProviderProfileRateLimitsResponseSchemaV8.parse({
              rateLimits: notSignedIn,
              usageUpdatedAt: 1_735_689_600_000,
            }),
          ),
        ).toEqual({
          ok: true,
          value: {
            rateLimits: notAvailable,
            usageUpdatedAt: 1_735_689_600_000,
          },
        });
      },
    );

    it("still refuses an antigravity-available snapshot through the registry 8 -> 1", () => {
      expect(
        downgradeResponseAcrossMajors(
          profileRegistry,
          8,
          1,
          agentGetProviderProfileRateLimitsResponseSchemaV8.parse({
            rateLimits: antigravityAvailable,
            usageUpdatedAt: null,
          }),
        ),
      ).toEqual({ ok: false, error: DOWNGRADE_UNSUPPORTED_ERROR });
    });

    it.each([7, 6, 5, 4, 3, 2, 1] as const)(
      "passes a codex unavailable snapshot through the registry 8 -> %i",
      (toMajor) => {
        const response =
          agentGetProviderProfileRateLimitsResponseSchemaV8.parse({
            rateLimits: codexUnavailable,
            usageUpdatedAt: null,
          });
        expect(
          downgradeResponseAcrossMajors(profileRegistry, 8, toMajor, response),
        ).toEqual({ ok: true, value: response });
      },
    );
  });
  describe("the unavailable arm's chatCredential", () => {
    const withCredential = {
      provider: "claude-code" as const,
      available: false as const,
      reason: "rate_limits_not_available" as const,
      chatCredential: { kind: "api-key" as const, source: "ANTHROPIC_API_KEY" },
    };
    const bare = {
      provider: "claude-code" as const,
      available: false as const,
      reason: "rate_limits_not_available" as const,
    };

    it("is kept on the live 6.1 / 4.0 / 8.0 responses", () => {
      expect(usage(withCredential).providerRateLimits).toEqual(withCredential);
      expect(
        providersRefreshProfileStatusResponseSchema.parse({
          providerRateLimits: withCredential,
        }).providerRateLimits,
      ).toEqual(withCredential);
      expect(
        agentGetProviderProfileRateLimitsResponseSchemaV8.parse({
          rateLimits: withCredential,
          usageUpdatedAt: null,
        }).rateLimits,
      ).toEqual(withCredential);
    });

    it("rejects an unknown kind and an empty source on the live union", () => {
      expect(
        providerRateLimitsSchema.safeParse({
          ...withCredential,
          chatCredential: { kind: "password", source: "x" },
        }).success,
      ).toBe(false);
      expect(
        providerRateLimitsSchema.safeParse({
          ...withCredential,
          chatCredential: { kind: "token", source: "" },
        }).success,
      ).toBe(false);
    });

    it("degradeProviderRateLimitsToV151 drops it and leaves the rest of the row alone", () => {
      expect(degradeProviderRateLimitsToV151(withCredential)).toEqual(bare);
      expect(degradeProviderRateLimitsToV151(bare)).toEqual(bare);
    });

    it.each([3, 2, 1] as const)(
      "providers.refreshProfileStatus 4 -> %i never carries it",
      (toMajor) => {
        expect(
          downgradeResponseAcrossMajors(
            hostRpcRegistry["providers.refreshProfileStatus"],
            4,
            toMajor,
            providersRefreshProfileStatusResponseSchema.parse({
              providerRateLimits: withCredential,
            }),
          ),
        ).toEqual({ ok: true, value: { providerRateLimits: bare } });
      },
    );

    it.each([7, 6, 5, 4, 3, 2, 1] as const)(
      "agent.getProviderProfileRateLimits 8 -> %i never carries it",
      (toMajor) => {
        expect(
          downgradeResponseAcrossMajors(
            hostRpcRegistry["agent.getProviderProfileRateLimits"],
            8,
            toMajor,
            agentGetProviderProfileRateLimitsResponseSchemaV8.parse({
              rateLimits: withCredential,
              usageUpdatedAt: 1_735_689_600_000,
            }),
          ),
        ).toEqual({
          ok: true,
          value: { rateLimits: bare, usageUpdatedAt: 1_735_689_600_000 },
        });
      },
    );
  });
});
