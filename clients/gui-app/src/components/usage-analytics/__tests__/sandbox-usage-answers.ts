import type {
  HostSandboxUsageSummaryRequest,
  HostSandboxUsageSummaryResponse,
} from "@traycer/protocol/host/usage-analytics/schemas";

/** What every read that is not a task's page carries around its rows. */
export const UNPAGED_SANDBOX_ANSWER: Pick<
  HostSandboxUsageSummaryResponse,
  "window" | "totals" | "nextCursor" | "sortedBy"
> = {
  window: { fromAtMs: 0, toAtMs: 1 },
  totals: null,
  nextCursor: null,
  sortedBy: null,
};

/**
 * A task read answered as the server answers it, from every row it holds. A
 * page lists the charged ones, largest first then by id, with totals over all
 * of them; one sandbox is answered by its id, charged or not.
 */
export function taskSandboxUsageAnswer(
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
      totals: { settledAmountMc: null, sandboxCount: null },
      sandboxes: [],
    };
  const charged = report.sandboxes
    .filter((row) => row.settledAmountMc !== 0)
    .sort(
      (a, b) =>
        (b.settledAmountMc ?? 0) - (a.settledAmountMc ?? 0) ||
        a.sandboxId.localeCompare(b.sandboxId),
    );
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
    },
    nextCursor:
      start + rows.length < charged.length
        ? (rows.at(-1)?.sandboxId ?? null)
        : null,
    sandboxes: rows,
  };
}
