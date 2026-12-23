import {
  SORT_DIRECTION,
  SORT_FIELD_LABELS,
  type SortMode,
} from "@/lib/epic-sort";
import {
  CHAT_ARCHIVE_VISIBILITY,
  CHAT_OWNERSHIP,
  isSortModeActive,
  type ChatArchiveVisibility,
  type ChatOwnershipFilter,
} from "@/stores/epics/left-panel-store";

/** The facets an Agents view menu can offer. */
export type ChatViewDetail = "ordering" | "show" | "ownership";

export const CHAT_DETAIL_LABELS: Readonly<Record<ChatViewDetail, string>> = {
  ordering: "Ordering",
  show: "Show",
  ownership: "Ownership",
};

export const CHAT_OWNERSHIP_OPTIONS: ReadonlyArray<{
  readonly value: ChatOwnershipFilter;
  readonly label: string;
}> = [
  { value: CHAT_OWNERSHIP.All, label: "All" },
  { value: CHAT_OWNERSHIP.Mine, label: "Mine" },
  { value: CHAT_OWNERSHIP.Others, label: "Others" },
];

export const CHAT_ARCHIVE_VISIBILITY_OPTIONS: ReadonlyArray<{
  readonly value: ChatArchiveVisibility;
  readonly label: string;
}> = [
  {
    value: CHAT_ARCHIVE_VISIBILITY.Unarchived,
    label: "Unarchived only",
  },
  { value: CHAT_ARCHIVE_VISIBILITY.Archived, label: "Archived only" },
  { value: CHAT_ARCHIVE_VISIBILITY.All, label: "All workers" },
];

export function archiveVisibilityLabel(
  visibility: ChatArchiveVisibility,
): string {
  return (
    CHAT_ARCHIVE_VISIBILITY_OPTIONS.find(
      (option) => option.value === visibility,
    )?.label ?? "Unarchived only"
  );
}

/** One-line "how is this list ordered" summary: field plus a direction arrow. */
export function sortSummary(sort: SortMode): string {
  return `${SORT_FIELD_LABELS[sort.field]} ${
    sort.direction === SORT_DIRECTION.Asc ? "↑" : "↓"
  }`;
}

/** Announces the field and direction when the artifact sort changes. */
export function artifactViewTriggerLabel(
  sort: SortMode,
  count: number,
  fixedOrder: boolean,
): string {
  if (count > 0)
    return `Filter artifacts, ${count} ${count === 1 ? "filter" : "filters"} active`;
  if (fixedOrder || !isSortModeActive(sort)) return "Filter artifacts";
  const direction =
    sort.direction === SORT_DIRECTION.Asc ? "ascending" : "descending";
  return `Filter artifacts, ordered by ${SORT_FIELD_LABELS[sort.field]} ${direction}`;
}
