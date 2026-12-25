import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import type { SandboxSummary, UsageSummary } from "./usage";

const series = [
  { harnessId: "claude", model: "claude-opus-5-6", scale: 4 },
  { harnessId: "codex", model: "gpt-5.5-codex", scale: 2 },
] as const;

/** Made-up figures for the sample workspace. */
export function sampleSummary(windowDays: number): UsageSummary {
  const now = Date.now();
  const days = lastNCalendarDays(windowDays, "UTC", now);
  const buckets = days.flatMap((day, index) =>
    index % 7 > 4
      ? []
      : series.map(({ harnessId, model, scale }) => {
          const weight = scale * (1 + ((index * 5) % 4));
          return {
            day,
            harnessId,
            model,
            factCount: weight,
            tokens: {
              uncachedInputTokens: weight * 900,
              cacheReadInputTokens: weight * 14_000,
              cacheCreationTokens: weight * 700,
              outputTokens: weight * 1_100,
            },
            knownCostUsd: weight * 0.11,
            knownCacheSavingsUsd: weight * 0.06,
            knownReasoningTokens: weight * 300,
            costProvenance: "modelPriced" as const,
          };
        }),
  );
  const sum = (pick: (bucket: (typeof buckets)[number]) => number) =>
    buckets.reduce((total, bucket) => total + pick(bucket), 0);
  const factCount = sum((bucket) => bucket.factCount);
  const tokens = {
    uncachedInputTokens: sum((row) => row.tokens.uncachedInputTokens),
    cacheReadInputTokens: sum((row) => row.tokens.cacheReadInputTokens),
    cacheCreationTokens: sum((row) => row.tokens.cacheCreationTokens),
    outputTokens: sum((row) => row.tokens.outputTokens),
  };
  const tokenCount = Object.values(tokens).reduce((a, b) => a + b, 0);
  const costUsd = sum((bucket) => bucket.knownCostUsd);
  const none = { costUsd: 0, factCount: 0, tokenCount: 0 };
  return {
    servedBy: "cloud",
    coverage: {
      pricedFactCount: factCount,
      unpricedFactCount: 0,
      pricedTokenCount: tokenCount,
      unpricedTokenCount: 0,
    },
    summary: {
      window: {
        timezone: "UTC",
        windowDays,
        startAtInclusive: now - windowDays * 86_400_000,
        endAtExclusive: now + 1,
      },
      epicId: null,
      chatId: null,
      totals: {
        factCount,
        tokens,
        knownCostUsd: costUsd,
        knownCacheSavingsUsd: sum((bucket) => bucket.knownCacheSavingsUsd),
        knownReasoningTokens: sum((bucket) => bucket.knownReasoningTokens),
        costProvenance: "modelPriced",
        provenanceSplit: {
          unpriced: none,
          modelPriced: { costUsd, factCount, tokenCount },
          providerReported: none,
        },
      },
      buckets,
      chatBuckets: [],
      hostBuckets: [],
      distinctEpicCount: 6,
      distinctChatCount: 14,
      outcomeBreakdown: {
        completed: factCount,
        stopped: 0,
        interrupted: 0,
        abnormal_exit: 0,
      },
      usageCompletenessBreakdown: {
        measured: factCount,
        partial: 0,
        absent: 0,
      },
      turnRows: null,
      turnRowsTruncated: false,
    },
  };
}

export function sampleSandboxes(): SandboxSummary {
  const now = Date.now();
  return {
    window: { fromAtMs: now - 86_400_000, toAtMs: now },
    coverage: "complete",
    totals: { settledAmountMc: 0, sandboxCount: 0 },
    nextCursor: null,
    sortedBy: null,
    sandboxes: [],
  };
}
