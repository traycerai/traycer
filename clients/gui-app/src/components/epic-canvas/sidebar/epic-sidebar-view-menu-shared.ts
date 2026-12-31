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

/** The person's own order, where a list has one beside its sorts. */
export const CUSTOM_ORDERING_LABEL = "Custom";

/** One-line "how is this list ordered" summary: field plus a direction arrow. */
export function sortSummary(sort: SortMode): string {
  return `${SORT_FIELD_LABELS[sort.field]} ${
    sort.direction === SORT_DIRECTION.Asc ? "↑" : "↓"
  }`;
}

/**
 * Accessible name for the view-menu trigger. The count badge is `aria-hidden`
 * decoration, and the ordering and visibility have no badge at all, so
 * everything the view is currently doing has to be said here - otherwise a
 * screen reader hears "Filter agents" no matter how narrowed, reordered, or
 * reversed the list is.
 *
 * Each detail names its VALUE, never just that it changed: a direction the
 * label omits leaves ascending and descending indistinguishable, and a bare
 * "visibility changed" tells the user something is hidden without saying what,
 * which is the one thing they would act on. `sort` is `null` for a list in its
 * own order, or one whose order a search fixes. `visibilityLabel` is `null` for a
 * panel showing its default visibility, and for a surface with no visibility
 * control at all.
 */
export function viewTriggerLabel(args: {
  readonly base: string;
  readonly filterCount: number;
  readonly sort: SortMode | null;
  readonly visibilityLabel: string | null;
}): string {
  const details: string[] = [];
  if (args.filterCount > 0) {
    details.push(
      `${args.filterCount} ${args.filterCount === 1 ? "filter" : "filters"} active`,
    );
  }
  if (args.sort !== null) {
    const direction =
      args.sort.direction === SORT_DIRECTION.Asc ? "ascending" : "descending";
    details.push(
      `ordered by ${SORT_FIELD_LABELS[args.sort.field]} ${direction}`,
    );
  }
  if (args.visibilityLabel !== null) {
    details.push(`showing ${args.visibilityLabel.toLowerCase()}`);
  }
  return details.length === 0
    ? args.base
    : `${args.base}, ${details.join(", ")}`;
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
