import type {
  HostSandboxUsageSummaryRequest,
  HostSandboxUsageSummaryResponse,
} from "@traycer/protocol/host/usage-analytics/schemas";

/**
 * A task's or an account's read answered as the server answers it, from every
 * row it holds. A page lists the charged ones, largest first then by id, with
 * totals over all of them; one sandbox is answered by its id, charged or not.
 */
export function sandboxUsageAnswer(
  request: Pick<HostSandboxUsageSummaryRequest, "page" | "sandboxId">,
  report: Pick<
    HostSandboxUsageSummaryResponse,
    "window" | "coverage" | "sandboxes"
  >,
): HostSandboxUsageSummaryResponse {
  const { page, sandboxId } = request;
  if (page === null)
    return {
      ...report,
      totals: null,
      nextCursor: null,
      sortedBy: null,
      sandboxes: report.sandboxes.filter((row) => row.sandboxId === sandboxId),
    };
  if (report.coverage === "unavailable")
    return {
      ...report,
      nextCursor: null,
      sortedBy: "charge",
      totals: { settledAmountMc: null, sandboxCount: null, days: [] },
      sandboxes: [],
    };
  const charged = report.sandboxes
    .filter((row) => row.settledAmountMc !== 0)
    .sort(
      (a, b) =>
        (b.settledAmountMc ?? 0) - (a.settledAmountMc ?? 0) ||
        a.sandboxId.localeCompare(b.sandboxId),
    );
  const dailyTotals = new Map<string, number>();
  for (const row of charged) {
    for (const day of row.days) {
      dailyTotals.set(
        day.date,
        (dailyTotals.get(day.date) ?? 0) + day.settledAmountMc,
      );
    }
  }
  const start =
    page.cursor === null
      ? 0
      : charged.findIndex((row) => row.sandboxId === page.cursor) + 1;
  const rows = charged.slice(start, start + page.limit);
  return {
    ...report,
    sortedBy: "charge",
    totals: {
      settledAmountMc: charged.reduce(
        (sum, row) => sum + (row.settledAmountMc ?? 0),
        0,
      ),
      sandboxCount: charged.length,
      days: Array.from(dailyTotals, ([date, settledAmountMc]) => ({
        date,
        settledAmountMc,
      })).sort((a, b) => a.date.localeCompare(b.date)),
    },
    nextCursor:
      start + rows.length < charged.length
        ? (rows.at(-1)?.sandboxId ?? null)
        : null,
    sandboxes: rows,
  };
}
