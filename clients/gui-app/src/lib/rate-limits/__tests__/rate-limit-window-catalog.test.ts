import { describe, expect, it } from "vitest";
import type {
  ProviderRateLimits,
  ProviderRateLimitWindow,
} from "@traycer/protocol/host";
import {
  providerRateLimitsSchema,
  providerRateLimitWindows,
} from "@traycer/protocol/host/rate-limit";
import { isProviderUsageAllowed } from "@/lib/rate-limit-providers";
import type { ProviderRateLimitSnapshot } from "@/lib/rate-limits/rate-limit-envelope";
import {
  fixedProviderWindowKeys,
  formatCompactWindowDuration,
  isWindowedRateLimitProvider,
  providerWindowEntries,
} from "@/lib/rate-limits/rate-limit-window-catalog";

function isGuiSnapshot(
  value: ProviderRateLimits,
): value is ProviderRateLimitSnapshot {
  return !value.available || isProviderUsageAllowed(value.provider);
}

/**
 * Every fixture below is parsed through the wire schema before it is used, so a
 * shape that has drifted from the protocol fails here rather than certifying a
 * catalog arm against a payload no host would ever send. An available reading
 * for a provider the GUI does not display is not a snapshot the catalog accepts.
 */
function wire(rateLimits: ProviderRateLimits): ProviderRateLimitSnapshot {
  const parsed = providerRateLimitsSchema.parse(rateLimits);
  if (!isGuiSnapshot(parsed)) {
    throw new Error(
      `usage fixture for ${parsed.provider} is not a GUI snapshot`,
    );
  }
  return parsed;
}

function windowOf(
  usedPercent: number,
  resetsAt: number | null,
  durationMinutes: number | null,
): {
  usedPercent: number;
  resetsAt: number | null;
  durationMinutes: number | null;
} {
  return { usedPercent, resetsAt, durationMinutes };
}

/** A model-scoped Claude window; `usedPercent` doubles as its identity here. */
function modelWindow(
  displayName: string,
  usedPercent: number,
): {
  displayName: string;
  usedPercent: number;
  resetsAt: number | null;
  durationMinutes: number | null;
} {
  return { displayName, usedPercent, resetsAt: null, durationMinutes: null };
}

const CLAUDE_CODE: ProviderRateLimitSnapshot = wire({
  provider: "claude-code",
  available: true,
  subscriptionType: "max",
  fiveHour: windowOf(33, 1_800_000, 300),
  sevenDay: windowOf(34, 1_900_000, 10_080),
  sevenDayOpus: windowOf(57, 1_900_000, 10_080),
  sevenDaySonnet: windowOf(12, 1_900_000, 10_080),
  modelScoped: [
    {
      displayName: "Fable",
      usedPercent: 57,
      resetsAt: 1_900_000,
      durationMinutes: null,
    },
    {
      displayName: "Opus 5",
      usedPercent: 4,
      resetsAt: null,
      durationMinutes: null,
    },
  ],
  extraUsage: null,
});

const CODEX: ProviderRateLimitSnapshot = wire({
  provider: "codex",
  available: true,
  planType: "pro",
  limitId: "default",
  limitName: null,
  primary: windowOf(67, 1_800_000, 300),
  secondary: windowOf(21, 2_000_000, 10_080),
  extraWindows: [
    {
      limitId: "gpt-5-codex",
      limitName: "GPT-5 Codex",
      primary: windowOf(9, 1_800_000, 300),
      secondary: windowOf(3, 2_000_000, 10_080),
    },
  ],
  credits: null,
  individualLimit: null,
  resetCredits: null,
  rateLimitReachedType: null,
});

const OPENCODE: ProviderRateLimitSnapshot = wire({
  provider: "opencode",
  available: true,
  credentialGeneration: "gen-1",
  fiveHour: { ...windowOf(10, 1_800_000, 300), status: "ok" },
  weekly: { ...windowOf(20, 2_000_000, 10_080), status: "ok" },
  monthly: { ...windowOf(30, 2_500_000, 43_200), status: "ok" },
});

const KIMI: ProviderRateLimitSnapshot = wire({
  provider: "kimi",
  available: true,
  fiveHour: windowOf(10, 1_800_000, 300),
  weekly: windowOf(20, 2_000_000, 10_080),
  monthly: windowOf(30, 2_500_000, 43_200),
});

/**
 * A grok snapshot varying only the two fields its period label is built from,
 * so a label test states the payload it is about and nothing else.
 */
function grokWire(overrides: {
  readonly periodType: string | null;
  readonly period: ProviderRateLimitWindow | null;
}): ProviderRateLimitSnapshot {
  return wire({
    provider: "grok",
    available: true,
    subscriptionTier: "premium",
    periodType: overrides.periodType,
    periodStart: 1_000_000,
    periodEnd: 2_000_000,
    period: overrides.period,
    monthlyLimit: null,
    onDemandCap: null,
    onDemandUsed: null,
    prepaidBalance: null,
  });
}

const GROK: ProviderRateLimitSnapshot = grokWire({
  periodType: "USAGE_PERIOD_TYPE_MONTHLY",
  period: windowOf(44, 2_000_000, null),
});

const CURSOR: ProviderRateLimitSnapshot = wire({
  provider: "cursor",
  available: true,
  cycleStart: 1_000_000,
  cycleEnd: 2_000_000,
  cursorModels: windowOf(38, 2_000_000, null),
  otherModels: windowOf(4, 2_000_000, null),
  includedLimitUsd: 20,
  usedUsd: 7.6,
  remainingUsd: 12.4,
  bonusUsedUsd: null,
  onDemandLimitType: null,
  onDemandLimitUsd: null,
  onDemandUsedUsd: null,
  onDemandRemainingUsd: null,
  displayMessage: null,
});

const OPENROUTER: ProviderRateLimitSnapshot = wire({
  provider: "openrouter",
  available: true,
  limit: null,
  limitRemaining: null,
  dailySpend: 1,
  weeklySpend: 2,
  monthlySpend: 3,
  totalCredits: 10,
  totalUsage: 4,
  balance: 6,
});

const KILOCODE: ProviderRateLimitSnapshot = wire({
  provider: "kilocode",
  available: true,
  creditBalance: 12.5,
  passState: "active",
});

const HUGGINGFACE: ProviderRateLimitSnapshot = wire({
  provider: "huggingface",
  available: true,
  includedUsd: 2,
  usedUsd: 0.5,
  remainingIncludedUsd: 1.5,
  limitUsd: null,
  remainingLimitUsd: null,
  numRequests: 40,
  periodStart: null,
  periodEnd: null,
});

const UNAVAILABLE: ProviderRateLimitSnapshot = wire({
  provider: "claude-code",
  available: false,
  reason: "usage_fetch_failed",
});

describe("fixedProviderWindowKeys", () => {
  // The keys a preference can be written against with no reading in hand have
  // to be the keys a reading is later filed under, in the same order - a
  // migration that wrote one spelling and a catalog that reads another would
  // silently match nothing.
  it.each([
    [
      "claude-code",
      CLAUDE_CODE,
      ["claude-code:model:Fable", "claude-code:model:Opus 5"],
    ],
    [
      "codex",
      CODEX,
      ["codex:extra:gpt-5-codex:primary", "codex:extra:gpt-5-codex:secondary"],
    ],
    ["opencode", OPENCODE, []],
    ["grok", GROK, []],
    ["cursor", CURSOR, []],
    ["kimi", KIMI, []],
  ] as const)(
    "names exactly the fixed windows a full %s snapshot files, in its order",
    (providerId, rateLimits, discovered) => {
      const fixed = fixedProviderWindowKeys(providerId);
      const filed = providerWindowEntries(rateLimits).map(
        (entry) => entry.windowKey,
      );
      expect(filed.filter((windowKey) => fixed.includes(windowKey))).toEqual(
        fixed,
      );
      // Everything a full snapshot files beyond them is a discovered window,
      // never a fixed one this list forgot.
      expect(filed.filter((windowKey) => !fixed.includes(windowKey))).toEqual(
        discovered,
      );
    },
  );

  it.each(["openrouter", "kilocode", "huggingface"] as const)(
    "has none for the credit provider %s",
    (providerId) => {
      expect(fixedProviderWindowKeys(providerId)).toEqual([]);
    },
  );

  it("names all three of kimi's windows before any reading, in the order a reading files them", () => {
    expect(fixedProviderWindowKeys("kimi")).toEqual([
      "kimi:fiveHour",
      "kimi:weekly",
      "kimi:monthly",
    ]);
  });
});

describe("isWindowedRateLimitProvider", () => {
  it("is true for kimi", () => {
    expect(isWindowedRateLimitProvider("kimi")).toBe(true);
  });

  it("is true for every provider whose fixture reports windowed entries", () => {
    for (const providerId of [
      "claude-code",
      "codex",
      "opencode",
      "grok",
      "cursor",
      "kimi",
    ] as const) {
      expect(isWindowedRateLimitProvider(providerId)).toBe(true);
    }
  });

  it("is false for the credit providers", () => {
    for (const providerId of [
      "openrouter",
      "kilocode",
      "huggingface",
    ] as const) {
      expect(isWindowedRateLimitProvider(providerId)).toBe(false);
    }
  });
});

describe("formatCompactWindowDuration", () => {
  it.each([
    [300, "5h"],
    [360, "6h"],
    [1_440, "1d"],
    [4_320, "3d"],
    [10_080, "wk"],
    [43_200, "mo"],
    [90, "90m"],
  ])("renders %i minutes as %s", (minutes, expected) => {
    expect(formatCompactWindowDuration(minutes)).toBe(expected);
  });

  // A calendar month is 28-31 days depending on which one it is, so a month
  // recognised only at exactly 30 days renames itself every January.
  it.each([
    [40_320, "mo"],
    [41_760, "mo"],
    [44_640, "mo"],
  ])("renders a %i-minute calendar month as %s", (minutes, expected) => {
    expect(formatCompactWindowDuration(minutes)).toBe(expected);
  });

  // Either side of that range is a day count again, not a month.
  it.each([
    [38_880, "27d"],
    [46_080, "32d"],
  ])(
    "renders %i minutes as %s, outside the month range",
    (minutes, expected) => {
      expect(formatCompactWindowDuration(minutes)).toBe(expected);
    },
  );

  it.each([[null], [0], [-5]])(
    "falls back to a generic label for %s minutes",
    (minutes) => {
      expect(formatCompactWindowDuration(minutes)).toBe("usage");
    },
  );
});

describe("providerWindowEntries", () => {
  it("keys and labels every Claude Code window, model windows last", () => {
    expect(
      providerWindowEntries(CLAUDE_CODE).map((entry) => [
        entry.windowKey,
        entry.label,
        entry.kind,
      ]),
    ).toEqual([
      ["claude-code:fiveHour", "5h", "session"],
      ["claude-code:sevenDay", "wk", "weekly"],
      ["claude-code:sevenDayOpus", "Opus wk", "weekly"],
      ["claude-code:sevenDaySonnet", "Sonnet wk", "weekly"],
      ["claude-code:model:Fable", "Fable", "model"],
      ["claude-code:model:Opus 5", "Opus 5", "model"],
    ]);
  });

  // The display name is the only identity a model-scoped window carries, so
  // the toggle key has to be derivable from it and nothing else.
  it("round-trips a model display name through its window key", () => {
    const entries = providerWindowEntries(CLAUDE_CODE);
    const modelEntries = entries.filter((entry) => entry.kind === "model");

    expect(modelEntries.map((entry) => entry.windowKey)).toEqual([
      "claude-code:model:Fable",
      "claude-code:model:Opus 5",
    ]);
    for (const entry of modelEntries) {
      expect(entry.windowKey).toBe(`claude-code:model:${entry.label}`);
    }
  });

  // `displayName` is the only identity the wire carries, so two windows can
  // arrive under one name. Neither entry may take the other's key.
  it("gives colliding model names distinct keys and leaves both labels alone", () => {
    const entries = providerWindowEntries(
      wire({
        provider: "claude-code",
        available: true,
        subscriptionType: null,
        fiveHour: null,
        sevenDay: null,
        sevenDayOpus: null,
        sevenDaySonnet: null,
        modelScoped: [
          {
            displayName: "Fable",
            usedPercent: 10,
            resetsAt: null,
            durationMinutes: null,
          },
          {
            displayName: "Fable",
            usedPercent: 90,
            resetsAt: null,
            durationMinutes: null,
          },
          {
            displayName: "Fable",
            usedPercent: 5,
            resetsAt: null,
            durationMinutes: null,
          },
          {
            displayName: "Opus 5",
            usedPercent: 1,
            resetsAt: null,
            durationMinutes: null,
          },
        ],
        extraUsage: null,
      }),
    );

    expect(
      entries.map((entry) => [
        entry.windowKey,
        entry.label,
        entry.window.usedPercent,
      ]),
    ).toEqual([
      ["claude-code:model:Fable", "Fable", 10],
      ["claude-code:model:Fable#2", "Fable", 90],
      ["claude-code:model:Fable#3", "Fable", 5],
      ["claude-code:model:Opus 5", "Opus 5", 1],
    ]);
  });

  // A generated suffix must never land on a name the provider already reports
  // literally, so every raw key is reserved before any suffix is handed out.
  it("skips a generated suffix a raw model name already occupies", () => {
    const entries = providerWindowEntries(
      wire({
        provider: "claude-code",
        available: true,
        subscriptionType: null,
        fiveHour: null,
        sevenDay: null,
        sevenDayOpus: null,
        sevenDaySonnet: null,
        modelScoped: [
          modelWindow("Fable", 10),
          modelWindow("Fable#2", 20),
          modelWindow("Fable", 30),
          modelWindow("Fable", 40),
        ],
        extraUsage: null,
      }),
    );

    expect(
      entries.map((item) => [item.windowKey, item.window.usedPercent]),
    ).toEqual([
      ["claude-code:model:Fable", 10],
      ["claude-code:model:Fable#2", 20],
      ["claude-code:model:Fable#3", 30],
      ["claude-code:model:Fable#4", 40],
    ]);
  });

  // Nothing on the wire forbids two `extraWindows` entries sharing a limit id,
  // and the allocator covers a provider's whole list, not just model windows.
  it("gives duplicate Codex limit ids distinct keys", () => {
    const entries = providerWindowEntries(
      wire({
        provider: "codex",
        available: true,
        planType: null,
        limitId: null,
        limitName: null,
        primary: null,
        secondary: null,
        extraWindows: [
          {
            limitId: "shared",
            limitName: "First",
            primary: windowOf(1, 1_800_000, 300),
            secondary: windowOf(2, 2_000_000, 10_080),
          },
          {
            limitId: "shared",
            limitName: "Second",
            primary: windowOf(3, 1_800_000, 300),
            secondary: windowOf(4, 2_000_000, 10_080),
          },
        ],
        credits: null,
        individualLimit: null,
        resetCredits: null,
        rateLimitReachedType: null,
      }),
    );

    expect(
      entries.map((item) => [
        item.windowKey,
        item.label,
        item.window.usedPercent,
      ]),
    ).toEqual([
      ["codex:extra:shared:primary", "First 5h", 1],
      ["codex:extra:shared:secondary", "First wk", 2],
      ["codex:extra:shared:primary#2", "Second 5h", 3],
      ["codex:extra:shared:secondary#2", "Second wk", 4],
    ]);
  });

  it("keeps keys unique when raw suffixes and repeats are mixed", () => {
    const entries = providerWindowEntries(
      wire({
        provider: "claude-code",
        available: true,
        subscriptionType: null,
        fiveHour: windowOf(5, 1_800_000, 300),
        sevenDay: null,
        sevenDayOpus: null,
        sevenDaySonnet: null,
        modelScoped: [
          modelWindow("Fable", 10),
          modelWindow("Fable", 20),
          modelWindow("Fable#2", 30),
          modelWindow("Opus 5", 40),
          modelWindow("Fable", 50),
          modelWindow("Opus 5", 60),
        ],
        extraUsage: null,
      }),
    );

    const keys = entries.map((item) => item.windowKey);
    expect(keys).toEqual([
      "claude-code:fiveHour",
      "claude-code:model:Fable",
      "claude-code:model:Fable#3",
      "claude-code:model:Fable#2",
      "claude-code:model:Opus 5",
      "claude-code:model:Fable#4",
      "claude-code:model:Opus 5#2",
    ]);
    expect(new Set(keys).size).toBe(keys.length);
    // Labels stay the provider's own; only the key disambiguates.
    expect(entries.map((item) => item.label)).toEqual([
      "5h",
      "Fable",
      "Fable",
      "Fable#2",
      "Opus 5",
      "Fable",
      "Opus 5",
    ]);
  });

  it("omits a Claude Code window the payload did not carry", () => {
    const entries = providerWindowEntries(
      wire({
        provider: "claude-code",
        available: true,
        subscriptionType: null,
        fiveHour: windowOf(33, 1_800_000, 300),
        sevenDay: null,
        sevenDayOpus: null,
        sevenDaySonnet: null,
        modelScoped: [],
        extraUsage: null,
      }),
    );

    expect(entries.map((entry) => entry.windowKey)).toEqual([
      "claude-code:fiveHour",
    ]);
  });

  it("labels Codex windows from the durations the payload reports", () => {
    expect(
      providerWindowEntries(CODEX).map((entry) => [
        entry.windowKey,
        entry.label,
        entry.kind,
      ]),
    ).toEqual([
      ["codex:primary", "5h", "session"],
      ["codex:secondary", "wk", "weekly"],
      ["codex:extra:gpt-5-codex:primary", "GPT-5 Codex 5h", "session"],
      ["codex:extra:gpt-5-codex:secondary", "GPT-5 Codex wk", "weekly"],
    ]);
  });

  it("labels an unnamed Codex extra limit by its duration alone", () => {
    const entries = providerWindowEntries(
      wire({
        provider: "codex",
        available: true,
        planType: null,
        limitId: null,
        limitName: null,
        primary: null,
        secondary: null,
        extraWindows: [
          {
            limitId: "unnamed",
            limitName: null,
            primary: windowOf(1, 1_800_000, 360),
            secondary: null,
          },
        ],
        credits: null,
        individualLimit: null,
        resetCredits: null,
        rateLimitReachedType: null,
      }),
    );

    expect(entries.map((entry) => [entry.windowKey, entry.label])).toEqual([
      ["codex:extra:unnamed:primary", "6h"],
    ]);
  });

  it("names the three OpenCode windows statically", () => {
    expect(
      providerWindowEntries(OPENCODE).map((entry) => [
        entry.windowKey,
        entry.label,
        entry.kind,
      ]),
    ).toEqual([
      ["opencode:fiveHour", "5h", "session"],
      ["opencode:weekly", "wk", "weekly"],
      ["opencode:monthly", "mo", "monthly"],
    ]);
  });

  it("names the three Kimi windows statically, as plain durations", () => {
    expect(
      providerWindowEntries(KIMI).map((entry) => [
        entry.windowKey,
        entry.label,
        entry.kind,
        entry.labelIsDuration,
      ]),
    ).toEqual([
      ["kimi:fiveHour", "5h", "session", true],
      ["kimi:weekly", "wk", "weekly", true],
      ["kimi:monthly", "mo", "monthly", true],
    ]);
  });

  it("omits a Kimi window the backend left out", () => {
    const entries = providerWindowEntries(
      wire({
        provider: "kimi",
        available: true,
        fiveHour: windowOf(10, 1_800_000, 300),
        weekly: null,
        monthly: windowOf(30, 2_500_000, 43_200),
      }),
    );
    expect(entries.map((entry) => entry.windowKey)).toEqual([
      "kimi:fiveHour",
      "kimi:monthly",
    ]);
  });

  // The GROK fixture states no duration, so these three walk down
  // `grokPeriodLabel`'s order: duration, then the known-values table, then the
  // neutral word. What none of them may produce is the wire token itself -
  // printed raw it reached the strip and the Settings chip verbatim, as
  // `100% USAGE_PERIOD_TYPE_WEEKLY`.
  it("names grok's billing period from its duration, ahead of the type it reports", () => {
    const entries = providerWindowEntries(
      grokWire({
        // A weekly duration under a MONTHLY token: typed data wins, and the
        // label is the one every other provider's weekly window already gets.
        periodType: "USAGE_PERIOD_TYPE_MONTHLY",
        period: windowOf(44, 2_000_000, 10_080),
      }),
    );

    expect(
      entries.map((entry) => [entry.windowKey, entry.label, entry.kind]),
    ).toEqual([["grok:period", "wk", "period"]]);
  });

  // The duration answers only when it NAMES a cadence. A real monthly period
  // is 28-31 days, so trusting any duration would print `31d` in January and
  // `28d` in February for a cadence that never changed - and would leave the
  // table's MONTHLY row dead in the common case.
  it.each([
    [44_640, "mo"],
    [43_200, "mo"],
    [40_320, "mo"],
  ])(
    "names a %i-minute grok period a month, not a day count",
    (minutes, expected) => {
      expect(
        providerWindowEntries(
          grokWire({
            periodType: "USAGE_PERIOD_TYPE_MONTHLY",
            period: windowOf(44, 2_000_000, minutes),
          }),
        ).map((entry) => entry.label),
      ).toEqual([expected]);
    },
  );

  it("prefers the reported period type over a duration that names no cadence", () => {
    // 14 days is not a cadence anything calls by name, so `WEEKLY` - which xAI
    // did state - describes the window better than `14d` does.
    expect(
      providerWindowEntries(
        grokWire({
          periodType: "USAGE_PERIOD_TYPE_WEEKLY",
          period: windowOf(44, 2_000_000, 20_160),
        }),
      ).map((entry) => entry.label),
    ).toEqual(["wk"]);
  });

  it("counts an unnamed duration's days when no period type explains it", () => {
    expect(
      providerWindowEntries(
        grokWire({ periodType: null, period: windowOf(44, 2_000_000, 20_160) }),
      ).map((entry) => entry.label),
    ).toEqual(["14d"]);
  });

  it("labels grok's billing period from the known period types when no duration is stated", () => {
    expect(
      providerWindowEntries(GROK).map((entry) => [
        entry.windowKey,
        entry.label,
        entry.kind,
      ]),
    ).toEqual([["grok:period", "mo", "period"]]);

    // The STRIP's words, not the provider page's: these sit in a chip row
    // beside `[5h] [wk]`, where "Monthly" would be the prose the compact
    // formatter's own contract rules out.
    expect(
      providerWindowEntries(
        grokWire({
          periodType: "USAGE_PERIOD_TYPE_WEEKLY",
          period: windowOf(44, 2_000_000, null),
        }),
      ).map((entry) => entry.label),
    ).toEqual(["wk"]);
  });

  it("gives an unrecognised period type the neutral word rather than parsing it", () => {
    // `periodType` is `z.string().nullable()` on the wire, so a value nobody
    // has seen is a routine state and not a broken payload. Substring-parsing
    // this one would print "Fortnightly" from a token that means nothing here.
    const entries = providerWindowEntries(
      grokWire({
        periodType: "USAGE_PERIOD_TYPE_FORTNIGHTLY",
        period: windowOf(44, 2_000_000, null),
      }),
    );

    expect(entries.map((entry) => entry.label)).toEqual(["period"]);
    expect(entries.map((entry) => entry.labelIsDuration)).toEqual([false]);
  });

  it("falls back to a generic period label when grok names no period type", () => {
    const entries = providerWindowEntries(
      grokWire({ periodType: null, period: windowOf(44, 2_000_000, null) }),
    );

    expect(entries.map((entry) => entry.label)).toEqual(["period"]);
  });

  it("has no grok entry when the period went unmeasured", () => {
    expect(
      providerWindowEntries(
        grokWire({ periodType: "USAGE_PERIOD_TYPE_MONTHLY", period: null }),
      ),
    ).toEqual([]);
  });

  it("names Cursor's two spending buckets", () => {
    expect(
      providerWindowEntries(CURSOR).map((entry) => [
        entry.windowKey,
        entry.label,
        entry.kind,
      ]),
    ).toEqual([
      ["cursor:cursorModels", "Cursor models", "bucket"],
      ["cursor:otherModels", "Other models", "bucket"],
    ]);
  });

  // Credit providers report money, never a percentage of a rolling window -
  // the same reason the protocol's own window accessor returns nothing.
  it.each([
    ["openrouter", OPENROUTER],
    ["kilocode", KILOCODE],
    ["huggingface", HUGGINGFACE],
  ])("has no entries for the credit provider %s", (_label, rateLimits) => {
    expect(providerWindowEntries(rateLimits)).toEqual([]);
  });

  it("has no entries for a snapshot that failed to read", () => {
    expect(providerWindowEntries(UNAVAILABLE)).toEqual([]);
  });

  // The catalog adds identity and copy on top of the protocol's window list;
  // it must never add or drop a window relative to it.
  it.each([
    ["claude-code", CLAUDE_CODE],
    ["codex", CODEX],
    ["opencode", OPENCODE],
    ["grok", GROK],
    ["cursor", CURSOR],
    ["kimi", KIMI],
    ["openrouter", OPENROUTER],
    ["kilocode", KILOCODE],
    ["huggingface", HUGGINGFACE],
    ["unavailable", UNAVAILABLE],
  ])(
    "carries exactly the windows the protocol reports for %s",
    (_label, rateLimits) => {
      expect(
        providerWindowEntries(rateLimits).map((entry) => entry.window),
      ).toEqual(providerRateLimitWindows(rateLimits));
    },
  );

  it("emits a unique key per window", () => {
    for (const rateLimits of [
      CLAUDE_CODE,
      CODEX,
      OPENCODE,
      GROK,
      CURSOR,
      KIMI,
    ]) {
      const keys = providerWindowEntries(rateLimits).map(
        (entry) => entry.windowKey,
      );
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  // `labelIsDuration` exists for one reason: a live countdown may only REPLACE
  // a label that says nothing but the window's length. Every window whose name
  // also carries identity - a model, a qualified weekly, a Cursor bucket, a
  // named Codex limit, a Grok billing period - must keep that name beside the
  // countdown instead, because several of them are guaranteed to share one
  // reset instant with a sibling.
  describe("labelIsDuration", () => {
    it("is true for Claude Code's plain-duration windows, false for the qualified weeklies and every model window", () => {
      const byKey = new Map(
        providerWindowEntries(CLAUDE_CODE).map((entry) => [
          entry.windowKey,
          entry.labelIsDuration,
        ]),
      );
      expect(byKey.get("claude-code:fiveHour")).toBe(true);
      expect(byKey.get("claude-code:sevenDay")).toBe(true);
      expect(byKey.get("claude-code:sevenDayOpus")).toBe(false);
      expect(byKey.get("claude-code:sevenDaySonnet")).toBe(false);
      expect(byKey.get("claude-code:model:Fable")).toBe(false);
      expect(byKey.get("claude-code:model:Opus 5")).toBe(false);
    });

    it("is true for Codex's base windows, false for a named extra, true for an extra whose limit went unnamed", () => {
      const byKey = new Map(
        providerWindowEntries(CODEX).map((entry) => [
          entry.windowKey,
          entry.labelIsDuration,
        ]),
      );
      expect(byKey.get("codex:primary")).toBe(true);
      expect(byKey.get("codex:secondary")).toBe(true);
      expect(byKey.get("codex:extra:gpt-5-codex:primary")).toBe(false);
      expect(byKey.get("codex:extra:gpt-5-codex:secondary")).toBe(false);

      const unnamedExtra = providerWindowEntries(
        wire({
          provider: "codex",
          available: true,
          planType: null,
          limitId: null,
          limitName: null,
          primary: null,
          secondary: null,
          extraWindows: [
            {
              limitId: "unnamed",
              limitName: null,
              primary: windowOf(1, 1_800_000, 360),
              secondary: null,
            },
          ],
          credits: null,
          individualLimit: null,
          resetCredits: null,
          rateLimitReachedType: null,
        }),
      );
      expect(unnamedExtra).toEqual([
        expect.objectContaining({
          windowKey: "codex:extra:unnamed:primary",
          labelIsDuration: true,
        }),
      ]);
    });

    it("is true for every OpenCode window", () => {
      const entries = providerWindowEntries(OPENCODE);
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.every((entry) => entry.labelIsDuration)).toBe(true);
    });

    it("is false for grok's billing period - there is no generic short form for a duration the payload never states", () => {
      const entries = providerWindowEntries(GROK);
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.every((entry) => !entry.labelIsDuration)).toBe(true);
    });

    it("is false for both of Cursor's spending buckets - the wire requires them to share one reset instant", () => {
      const entries = providerWindowEntries(CURSOR);
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.every((entry) => !entry.labelIsDuration)).toBe(true);
    });
  });
});
