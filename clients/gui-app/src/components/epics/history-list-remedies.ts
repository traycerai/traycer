import { createContext } from "react";
import {
  CLEARED_HISTORY_FILTERS,
  clearableHistoryFilterCount,
  historyQueryPatch,
  type HistorySearchPatch,
  type HistorySearchState,
} from "@/lib/history-search";

/** Why the list is empty under the current search, and what brings tasks back. */
export interface HistoryNoMatches {
  readonly title: string;
  readonly action: string;
  readonly patch: HistorySearchPatch;
}

export interface HistoryListRemedies {
  /** null when nothing narrows the list: the account has no tasks. */
  readonly noMatches: HistoryNoMatches | null;
  readonly onApply: (patch: HistorySearchPatch) => void;
  /** null when reading the list again could not bring the tasks back. */
  readonly onRetry: (() => void) | null;
  /** Whether the list is being read again now. */
  readonly isRetrying: boolean;
}

/**
 * What History's own page puts beside an empty or partial list. The picker
 * provides none, and shows the plain lines.
 */
export const HistoryListRemediesContext =
  createContext<HistoryListRemedies | null>(null);

export function historyNoMatches(
  search: HistorySearchState,
): HistoryNoMatches | null {
  const searching = search.query.trim().length > 0;
  if (clearableHistoryFilterCount(search) > 0) {
    return {
      title: searching
        ? "No tasks match this search with these filters"
        : "No tasks match these filters",
      action: "Clear filters",
      patch: CLEARED_HISTORY_FILTERS,
    };
  }
  if (searching) {
    return {
      title: "No tasks match this search",
      action: "Clear search",
      patch: historyQueryPatch(search, ""),
    };
  }
  const kinds = search.taskKinds ?? [];
  if (kinds.length === 0) return null;
  return {
    title: kinds.includes("task") ? "No tasks yet" : "No factories yet",
    action: "Show all",
    patch: { taskKinds: [] },
  };
}
