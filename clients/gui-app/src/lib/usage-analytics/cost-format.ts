import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";

export type UsageSummaryTotals = UsageSummaryResponse["summary"]["totals"];
export type UsageCostCoverage = UsageSummaryResponse["coverage"];
export type UsageServedBy = UsageSummaryResponse["servedBy"];

/**
 * Shared footnote for priced headlines, before any coverage suffix.
 */
const FOOTNOTE_BASE = "* if billed at full API rate";

const USD_FORMAT = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

/**
 * Keep positive amounts under half a cent distinct from a measured zero
 * so billable usage never appears free.
 */
export function formatUsd(amountUsd: number): string {
  if (amountUsd > 0 && amountUsd < 0.005) return "<$0.01";
  return USD_FORMAT.format(amountUsd);
}

export interface UsageCostHeadline {
  /** The dollar figure with its trailing asterisk, or a no-usage sentence when there is nothing to price. */
  readonly amount: string;
  /**
   * `null` only when there is no usage at all (no asterisk to explain).
   * Append the count of omitted turns only when some lack prices.
   */
  readonly footnote: string | null;
}

/**
 * The headline + footnote pairing: a bare, unqualified dollar
 * figure never appears - every priced total carries its asterisk, and the
 * footnote is the ONLY place coverage gaps get standing pixels, via the one
 * allowed suffix. See {@link usageCostTooltip} for pricing details.
 */
export function describeCostHeadline(
  totals: UsageSummaryTotals,
  coverage: UsageCostCoverage,
): UsageCostHeadline {
  if (totals.factCount === 0) {
    return { amount: "No usage in this window", footnote: null };
  }
  const amount = `${formatUsd(totals.knownCostUsd)}*`;
  const uncounted = uncountedTurnsNote(coverage);
  return {
    amount,
    footnote:
      uncounted === null ? FOOTNOTE_BASE : `${FOOTNOTE_BASE} · ${uncounted}`,
  };
}

/**
 * The one sentence for turns a figure leaves out: `usage` where a turn
 * reported nothing, `cost` where it has tokens and no cost.
 */
export function leftOutTurnsNote(
  count: number,
  cause: "usage" | "cost",
): string {
  const turns = count === 1 ? "turn" : "turns";
  const why = cause === "usage" ? "no usage reported" : "no recorded cost";
  return `Leaves out ${count.toLocaleString("en-US")} ${turns} with ${why}.`;
}

/**
 * Turns no price was found for, short enough for a footnote; `null` when
 * every turn is in the figure. {@link usageCostTooltip} says it whole.
 */
export function uncountedTurnsNote(coverage: UsageCostCoverage): string | null {
  const { unpricedFactCount } = coverage;
  if (unpricedFactCount === 0) return null;
  const turnWord = unpricedFactCount === 1 ? "turn" : "turns";
  return `${unpricedFactCount} ${turnWord} not counted`;
}

/**
 * Explain the estimate, separate subscription billing, exact and estimated
 * amounts, and omitted turns. Avoid “provenance”, “modeled” and “unpriced”.
 * Call only for a nonempty window (`totals.factCount > 0`).
 */
export function usageCostTooltip(
  totals: UsageSummaryTotals,
  coverage: UsageCostCoverage,
): string {
  const { providerReported, modelPriced } = totals.provenanceSplit;
  const sentences = [
    "This is an estimate based on public list prices — your subscription plan bills separately.",
    `${formatUsd(providerReported.costUsd)} is from exact pricing, ${formatUsd(modelPriced.costUsd)} is estimated from public rates.`,
  ];
  if (coverage.unpricedFactCount > 0) {
    sentences.push(leftOutTurnsNote(coverage.unpricedFactCount, "cost"));
  }
  return sentences.join(" ");
}

/**
 * Identify narrower scopes so a single machine’s usage cannot be mistaken
 * for a cross-device total.
 *
 * Two independent narrowings, and the copy names whichever applies:
 *
 * - `servedBy: "local"` - a bounded local-plane query over facts captured on
 *   THIS machine. Not a choice the reader made, and not one they can undo
 *   here, so it leads with what the number is rather than with a host name.
 * - `hostScopeName` - the reader picked one host out of the account on the
 *   cloud plane. `null` = no host filter (the "All hosts" default), which is
 *   the one case that needs no note at all. The picked name is the filter
 *   control's value, so this note states the narrowing without repeating it.
 */
export function servedByScopeNote(
  servedBy: UsageServedBy,
  hostScopeName: string | null,
): string | null {
  if (servedBy === "local") {
    return "This computer's usage only — not synced across your other devices.";
  }
  if (hostScopeName === null) return null;
  return "Selected host only — your other hosts aren't included.";
}
