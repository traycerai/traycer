import type { ProviderRateLimits as ProviderRateLimitSnapshot } from "@traycer/protocol/host";
import { describe, expect, it } from "vitest";
import { NO_EPISODE } from "@/lib/rate-limits/rate-limit-envelope";
import type { RateLimitChatCredential } from "@traycer/protocol/host";
import { envelopeFromRateLimits } from "@/lib/rate-limits/__tests__/rate-limit-envelope-fixtures";
import {
  chatCredentialNoticeText,
  formatChatCredentialNotice,
  formatUnavailableReason,
  resolvePopoverProviderRateLimitState,
  resolveProviderPlanLabel,
  resolveProviderRateLimitViewState,
} from "@/lib/provider-rate-limit-content";

const READY: ProviderRateLimitSnapshot = {
  provider: "kilocode",
  available: true,
  creditBalance: 10,
  passState: null,
};

const ANOTHER_READY: ProviderRateLimitSnapshot = {
  provider: "kilocode",
  available: true,
  creditBalance: 25,
  passState: null,
};

const UNAVAILABLE: ProviderRateLimitSnapshot = {
  provider: "codex",
  available: false,
  reason: "cli_not_found",
};

/** A fresh, cold-start envelope wrapping a single response - no previous fetch. */
function envelopeOf(data: ProviderRateLimitSnapshot) {
  return envelopeFromRateLimits(data, 1_000);
}

describe("formatUnavailableReason", () => {
  it("maps the Droid org-plan gate to plain language", () => {
    expect(formatUnavailableReason("insufficient_permissions")).toBe(
      "this account doesn't have permission to view usage",
    );
  });

  it("maps the CLI-missing reason", () => {
    expect(formatUnavailableReason("cli_not_found")).toBe(
      "the CLI isn't installed",
    );
  });

  it("maps the transient usage-fetch-failed reason to retry-oriented copy, distinct from the account-capability wording", () => {
    expect(formatUnavailableReason("usage_fetch_failed")).toBe(
      "failed to fetch usage",
    );
    expect(formatUnavailableReason("usage_fetch_failed")).not.toBe(
      formatUnavailableReason("rate_limits_not_available"),
    );
  });
});

describe("resolveProviderRateLimitViewState", () => {
  it("is loading while the first fetch is in flight with no data", () => {
    const state = resolveProviderRateLimitViewState({
      isPending: true,
      isFetching: true,
      isError: false,
      envelope: undefined,
    });
    expect(state).toEqual({ kind: "loading" });
  });

  it("is empty on a cold cache with no envelope yet (disabled queue-owned observer)", () => {
    const state = resolveProviderRateLimitViewState({
      isPending: true,
      isFetching: false,
      isError: false,
      envelope: null,
    });
    expect(state).toEqual({ kind: "empty" });
  });

  it("retains cached data when a later refresh attempt throws, marked degraded with no specific reason", () => {
    const state = resolveProviderRateLimitViewState({
      isPending: false,
      isFetching: false,
      isError: true,
      envelope: envelopeOf(READY),
    });
    expect(state).toEqual({
      kind: "data",
      data: READY,
      degraded: true,
      degradedReason: null,
      lastGoodAt: 1000,
    });
  });

  it("is error when a refresh throws before any successful reading", () => {
    const state = resolveProviderRateLimitViewState({
      isPending: false,
      isFetching: false,
      isError: true,
      envelope: undefined,
    });
    expect(state).toEqual({ kind: "error" });
  });

  it("is data for a fresh available snapshot", () => {
    const state = resolveProviderRateLimitViewState({
      isPending: false,
      isFetching: false,
      isError: false,
      envelope: envelopeOf(READY),
    });
    expect(state).toEqual({
      kind: "data",
      data: READY,
      degraded: false,
      degradedReason: null,
      lastGoodAt: 1000,
    });
  });

  it("is data for an authoritative unavailable reason (replaces, not retained), with no stale treatment or timestamp", () => {
    const state = resolveProviderRateLimitViewState({
      isPending: false,
      isFetching: false,
      isError: false,
      envelope: envelopeOf(UNAVAILABLE),
    });
    expect(state).toEqual({
      kind: "data",
      data: UNAVAILABLE,
      degraded: false,
      degradedReason: null,
      lastGoodAt: null,
    });
  });

  it.each(["usage_fetch_failed", "timeout", "connection_failed"] as const)(
    "retains the last good reading through a transient failure (%s), marked degraded with the original lastGoodAt",
    (reason) => {
      const state = resolveProviderRateLimitViewState({
        isPending: false,
        isFetching: false,
        isError: false,
        envelope: {
          latest: { provider: "codex", available: false, reason },
          lastGood: ANOTHER_READY,
          lastGoodAt: 1_000,
          lastFailureAt: 2_000,
          credentialGeneration: null,
          episode: NO_EPISODE,
        },
      });
      expect(state).toEqual({
        kind: "data",
        data: ANOTHER_READY,
        degraded: true,
        degradedReason: reason,
        lastGoodAt: 1000,
      });
    },
  );

  it("shows the transient reason itself when there's no lastGood yet (cold-after-reload), with no stale treatment", () => {
    const transient: ProviderRateLimitSnapshot = {
      provider: "codex",
      available: false,
      reason: "usage_fetch_failed",
    };
    const state = resolveProviderRateLimitViewState({
      isPending: false,
      isFetching: false,
      isError: false,
      envelope: {
        latest: transient,
        lastGood: null,
        lastGoodAt: null,
        lastFailureAt: 1_000,
        credentialGeneration: null,
        episode: NO_EPISODE,
      },
    });
    expect(state).toEqual({
      kind: "data",
      data: transient,
      degraded: false,
      degradedReason: null,
      lastGoodAt: null,
    });
  });

  // The Settings half of the still-running suppression. Suppressing `isError`
  // alone left this resolver falling through to `empty`, so the usage card
  // rendered BLANK for the whole collection window and then popped to data -
  // the silent half of the transition the suppression exists to remove.
  it("is loading, not empty, while a suppressed read is being collected", () => {
    const state = resolveProviderRateLimitViewState({
      isPending: false,
      isFetching: true,
      isError: false,
      envelope: undefined,
    });
    expect(state.kind).toBe("loading");
  });

  it("is still empty when nothing is in flight and nothing failed", () => {
    const state = resolveProviderRateLimitViewState({
      isPending: false,
      isFetching: false,
      isError: false,
      envelope: undefined,
    });
    expect(state.kind).toBe("empty");
  });
});

describe("resolvePopoverProviderRateLimitState", () => {
  it("is a cold load while the first fetch is in flight with no data", () => {
    const state = resolvePopoverProviderRateLimitState({
      isPending: true,
      isFetching: true,
      isError: false,
      envelope: undefined,
    });
    expect(state.kind).toBe("cold");
  });

  it("is cold while a disabled queue-owned observer is pending without fetching", () => {
    const state = resolvePopoverProviderRateLimitState({
      isPending: true,
      isFetching: false,
      isError: false,
      envelope: null,
    });
    expect(state.kind).toBe("cold");
  });

  it("is an error when the first fetch failed with no data", () => {
    const state = resolvePopoverProviderRateLimitState({
      isPending: false,
      isFetching: false,
      isError: true,
      envelope: undefined,
    });
    expect(state.kind).toBe("error");
  });

  // The COLD half of the still-running suppression. With no envelope there is
  // nothing to fall back on, so inferring the failure from "idle with no data"
  // reported one even though the caller had already suppressed it - and then
  // went quietly green when the delayed collection landed. That is the exact
  // visible-failure-then-silent-success transition the suppression removes.
  it("stays cold when an idle no-data read had its failure suppressed", () => {
    const state = resolvePopoverProviderRateLimitState({
      isPending: false,
      isFetching: false,
      isError: false,
      envelope: undefined,
    });
    expect(state.kind).toBe("cold");
  });

  it("surfaces the provider's own authoritative unavailable reason, not retained", () => {
    const state = resolvePopoverProviderRateLimitState({
      isPending: false,
      isFetching: false,
      isError: false,
      envelope: envelopeOf(UNAVAILABLE),
    });
    expect(state).toEqual({
      kind: "unavailable",
      provider: "codex",
      reason: "cli_not_found",
      chatCredential: null,
    });
  });

  it("is ready and not degraded for a fresh available snapshot", () => {
    const state = resolvePopoverProviderRateLimitState({
      isPending: false,
      isFetching: false,
      isError: false,
      envelope: envelopeOf(READY),
    });
    expect(state).toEqual({
      kind: "ready",
      data: READY,
      degraded: false,
      degradedReason: null,
    });
  });

  it("is ready but degraded (generic reason) when the query's own last fetch attempt threw over last-known-good data", () => {
    const state = resolvePopoverProviderRateLimitState({
      isPending: false,
      isFetching: false,
      isError: true,
      envelope: envelopeOf(READY),
    });
    expect(state).toEqual({
      kind: "ready",
      data: READY,
      degraded: true,
      degradedReason: null,
    });
  });

  it.each(["usage_fetch_failed", "timeout", "connection_failed"] as const)(
    "is ready but degraded with the specific transient reason (%s) when the envelope retains a lastGood",
    (reason) => {
      const state = resolvePopoverProviderRateLimitState({
        isPending: false,
        isFetching: false,
        isError: false,
        envelope: {
          latest: { provider: "codex", available: false, reason },
          lastGood: ANOTHER_READY,
          lastGoodAt: 1_000,
          lastFailureAt: 2_000,
          credentialGeneration: null,
          episode: NO_EPISODE,
        },
      });
      expect(state).toEqual({
        kind: "ready",
        data: ANOTHER_READY,
        degraded: true,
        degradedReason: reason,
      });
    },
  );

  it("is unavailable (not ready-degraded) for a transient reason with no lastGood yet - nothing to dim", () => {
    const state = resolvePopoverProviderRateLimitState({
      isPending: false,
      isFetching: false,
      isError: false,
      envelope: {
        latest: { provider: "codex", available: false, reason: "timeout" },
        lastGood: null,
        lastGoodAt: null,
        lastFailureAt: 1_000,
        credentialGeneration: null,
        episode: NO_EPISODE,
      },
    });
    expect(state).toEqual({
      kind: "unavailable",
      provider: "codex",
      reason: "timeout",
      chatCredential: null,
    });
  });

  it("carries the chat credential the host named on an unavailable reading", () => {
    const state = resolvePopoverProviderRateLimitState({
      isPending: false,
      isFetching: false,
      isError: false,
      envelope: envelopeOf({
        provider: "claude-code",
        available: false,
        reason: "rate_limits_not_available",
        chatCredential: { kind: "api-key", source: "ANTHROPIC_API_KEY" },
      }),
    });
    expect(state).toEqual({
      kind: "unavailable",
      provider: "claude-code",
      reason: "rate_limits_not_available",
      chatCredential: { kind: "api-key", source: "ANTHROPIC_API_KEY" },
    });
  });
});

describe("formatChatCredentialNotice", () => {
  const BILLED = ", not your Claude plan, so there are no plan limits to show.";
  it.each<[string, RateLimitChatCredential, ReadonlyArray<[string, boolean]>]>([
    [
      "an API key variable",
      { kind: "api-key", source: "ANTHROPIC_API_KEY" },
      [
        ["Agents here are billed to ", false],
        ["ANTHROPIC_API_KEY", true],
        [BILLED, false],
      ],
    ],
    [
      "an apiKeyHelper",
      { kind: "api-key", source: "apiKeyHelper" },
      [
        ["Agents here are billed to the key from your ", false],
        ["apiKeyHelper", true],
        [BILLED, false],
      ],
    ],
    [
      "the Console managed key",
      { kind: "api-key", source: "/login managed key" },
      [
        [
          "Agents here are billed to your Anthropic Console key" + BILLED,
          false,
        ],
      ],
    ],
    [
      "another api-key source",
      { kind: "api-key", source: "user" },
      [
        ["Agents here are billed to ", false],
        ["user", true],
        [BILLED, false],
      ],
    ],
    [
      "a token",
      { kind: "token", source: "CLAUDE_CODE_OAUTH_TOKEN" },
      [
        ["Agents here sign in with ", false],
        ["CLAUDE_CODE_OAUTH_TOKEN", true],
        [" instead of your Claude login.", false],
      ],
    ],
    [
      "Bedrock",
      { kind: "cloud-provider", source: "bedrock" },
      [
        [
          "Agents here run on Amazon Bedrock, so there are no plan limits to show.",
          false,
        ],
      ],
    ],
    [
      "Vertex",
      { kind: "cloud-provider", source: "vertex" },
      [
        [
          "Agents here run on Google Vertex AI, so there are no plan limits to show.",
          false,
        ],
      ],
    ],
    [
      "Foundry",
      { kind: "cloud-provider", source: "foundry" },
      [
        [
          "Agents here run on Microsoft Foundry, so there are no plan limits to show.",
          false,
        ],
      ],
    ],
    [
      "an unknown cloud provider, verbatim",
      { kind: "cloud-provider", source: "gateway" },
      [
        [
          "Agents here run on gateway, so there are no plan limits to show.",
          false,
        ],
      ],
    ],
    [
      "a cloud provider named like an inherited member, verbatim",
      { kind: "cloud-provider", source: "constructor" },
      [
        [
          "Agents here run on constructor, so there are no plan limits to show.",
          false,
        ],
      ],
    ],
  ])("words %s", (_name, credential, parts) => {
    expect(
      formatChatCredentialNotice("claude-code", credential).map((part) => [
        part.text,
        part.code,
      ]),
    ).toEqual(parts);
    expect(chatCredentialNoticeText("claude-code", credential)).toBe(
      parts.map(([text]) => text).join(""),
    );
  });

  it("names the Antigravity plan for an Antigravity account", () => {
    expect(
      formatChatCredentialNotice("antigravity", {
        kind: "api-key",
        source: "GEMINI_API_KEY",
      }).map((part) => [part.text, part.code]),
    ).toEqual([
      ["Agents here are billed to ", false],
      ["GEMINI_API_KEY", true],
      [
        ", not your Antigravity plan, so there are no plan limits to show.",
        false,
      ],
    ]);
  });
});

describe("resolveProviderPlanLabel", () => {
  it("title-cases Codex's planType", () => {
    expect(
      resolveProviderPlanLabel({
        provider: "codex",
        available: true,
        planType: "pro_5x",
        limitId: null,
        limitName: null,
        primary: null,
        secondary: null,
        extraWindows: [],
        credits: null,
        individualLimit: null,
        resetCredits: null,
        rateLimitReachedType: null,
      }),
    ).toBe("Pro 5x");
  });

  it("title-cases Claude Code's subscriptionType", () => {
    expect(
      resolveProviderPlanLabel({
        provider: "claude-code",
        available: true,
        subscriptionType: "max",
        fiveHour: null,
        sevenDay: null,
        sevenDayOpus: null,
        sevenDaySonnet: null,
        modelScoped: [],
        extraUsage: null,
      }),
    ).toBe("Max");
  });

  it("is null when a provider didn't report a plan/tier", () => {
    expect(
      resolveProviderPlanLabel({
        provider: "codex",
        available: true,
        planType: null,
        limitId: null,
        limitName: null,
        primary: null,
        secondary: null,
        extraWindows: [],
        credits: null,
        individualLimit: null,
        resetCredits: null,
        rateLimitReachedType: null,
      }),
    ).toBeNull();
  });

  it("is always null for providers with no plan/tier concept (OpenRouter, Kilo Code)", () => {
    expect(
      resolveProviderPlanLabel({
        provider: "openrouter",
        available: true,
        limit: null,
        limitRemaining: null,
        dailySpend: null,
        weeklySpend: null,
        monthlySpend: null,
        totalCredits: null,
        totalUsage: null,
        balance: null,
      }),
    ).toBeNull();
    expect(
      resolveProviderPlanLabel({
        provider: "kilocode",
        available: true,
        creditBalance: null,
        passState: null,
      }),
    ).toBeNull();
  });

  it("returns Grok's subscriptionTier verbatim (not title-cased)", () => {
    // "SuperGrok" is a branded display token - titleCaseFromToken would lower
    // the intra-word capital to "Supergrok".
    expect(
      resolveProviderPlanLabel({
        provider: "grok",
        available: true,
        subscriptionTier: "SuperGrok",
        periodType: null,
        periodStart: null,
        periodEnd: null,
        period: null,
        monthlyLimit: null,
        onDemandCap: null,
        onDemandUsed: null,
        prepaidBalance: null,
      }),
    ).toBe("SuperGrok");
  });

  it("returns Go for an available OpenCode snapshot", () => {
    expect(
      resolveProviderPlanLabel({
        provider: "opencode",
        available: true,
        credentialGeneration: "gen-1",
        fiveHour: {
          status: "ok",
          usedPercent: 10,
          resetsAt: 1,
          durationMinutes: 300,
        },
        weekly: {
          status: "ok",
          usedPercent: 20,
          resetsAt: 1,
          durationMinutes: 10_080,
        },
        monthly: {
          status: "ok",
          usedPercent: 30,
          resetsAt: 1,
          durationMinutes: null,
        },
      }),
    ).toBe("Go");
  });

  it("is null when Grok did not report a subscriptionTier", () => {
    expect(
      resolveProviderPlanLabel({
        provider: "grok",
        available: true,
        subscriptionTier: null,
        periodType: null,
        periodStart: null,
        periodEnd: null,
        period: null,
        monthlyLimit: null,
        onDemandCap: null,
        onDemandUsed: null,
        prepaidBalance: null,
      }),
    ).toBeNull();
  });
});
