import type { MonthlyTotals } from "@traycer/protocol/environment/environment-operations";
export const UNIT = 1000000n;
function credits(amount: string): string {
  const n = BigInt(amount);
  const fraction = (n % UNIT).toString().padStart(6, "0").replace(/0+$/u, "");
  return String(n / UNIT) + (fraction ? "." + fraction : "");
}
export function used(totals: MonthlyTotals): string {
  const limit = totals.limit === null ? "" : " of " + credits(totals.limit);
  return credits(totals.total) + limit + " credits used";
}
export function formatSpend(
  totals: MonthlyTotals,
  context: "spend" | "refusal",
) {
  const month = new Date(totals.monthUtc + "-01T00:00:00Z").toLocaleDateString(
    "en-US",
    { month: "long", year: "numeric", timeZone: "UTC" },
  );
  const left =
    totals.limit === null ? null : BigInt(totals.limit) - BigInt(totals.total);
  const remaining = left === null ? null : String(left > 0n ? left : 0n);
  const overshoot = String(left !== null && left < 0n ? -left : 0n);
  const suffix =
    remaining === null
      ? ""
      : overshoot !== "0"
        ? " · " + credits(overshoot) + " over"
        : " · " + credits(remaining) + " left";
  const creditsLine = used(totals) + suffix;
  const policy =
    context === "spend"
      ? ` · ${totals.limit === null ? "no limit · " : ""}revision ${totals.spendPolicyRevision}`
      : "";
  return {
    remaining,
    overshoot,
    creditsLine,
    human: [
      totals.countedFromUtc
        ? "Spend since " +
          new Date(totals.countedFromUtc + "T00:00:00Z").toLocaleDateString(
            "en-GB",
            { day: "numeric", month: "long", timeZone: "UTC" },
          ) +
          " (UTC)"
        : month + " UTC",
      creditsLine + policy,
      "Sandboxes " +
        credits(totals.sandboxes) +
        " · Models " +
        credits(totals.models) +
        " · Storage " +
        credits(totals.storage),
    ].join("\n"),
  };
}
