import type { HistorySortOption } from "@/components/home/data/home-page.data";

export interface HistorySortAvailability {
  /** False on a host that cannot order by creation date. */
  readonly createdSortAvailable: boolean;
  /** False where Relevance is offered only while there is search text. */
  readonly relevanceAvailable: boolean;
}

export const HISTORY_SORT_LABELS: Readonly<Record<HistorySortOption, string>> =
  {
    recent: "Most recent",
    "last-viewed": "Last viewed",
    relevance: "Relevance",
    "created-desc": "Newest created",
    oldest: "Oldest",
    "title-asc": "Title A → Z",
    "title-desc": "Title Z → A",
  };

// `oldest` is no longer offered. A saved `oldest` still applies and keeps its
// name on the control until another sort is picked.
const OFFERED_SORTS: ReadonlyArray<HistorySortOption> = [
  "recent",
  "last-viewed",
  "relevance",
  "created-desc",
  "title-asc",
  "title-desc",
];

/** The sorts to offer now, in menu order. */
export function historySortChoices(
  available: HistorySortAvailability,
): ReadonlyArray<HistorySortOption> {
  return OFFERED_SORTS.filter(
    (sort) =>
      (available.createdSortAvailable || sort !== "created-desc") &&
      (available.relevanceAvailable || sort !== "relevance"),
  );
}
