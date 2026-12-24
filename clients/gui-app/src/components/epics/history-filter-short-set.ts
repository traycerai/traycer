import type { HistoryFilterOption } from "@/components/epics/history-filter-sections";

/** What a section lists before anything is on: a removed computer is not in it. */
export function historyFilterShortSet(
  options: ReadonlyArray<HistoryFilterOption>,
  limit: number,
): ReadonlySet<string> {
  return new Set(
    options
      .filter(({ host }) => host === null || !host.removed)
      .slice(0, limit)
      .map(({ value }) => value),
  );
}
