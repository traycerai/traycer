import { useMemo } from "react";
import { useEpicTreeIndex, type EpicTreeRecord } from "@/lib/epic-selectors";
import {
  makeNodeComparator,
  sortNodeIds,
  type SortMode,
} from "@/lib/epic-sort";

/**
 * Resolve timestamps through the tree index. Flat slices can arrive out of
 * order, so apply the shared comparator even in the default mode.
 */
export function useOrderedSwitcherRecords(
  records: ReadonlyArray<EpicTreeRecord>,
  sort: SortMode,
): ReadonlyArray<EpicTreeRecord> {
  const nodeById = useEpicTreeIndex().nodeById;
  return useMemo(() => {
    if (records.length < 2) return records;
    const orderedIds = sortNodeIds(
      records.map((record) => record.id),
      nodeById,
      makeNodeComparator(sort),
    );
    const recordById = new Map(records.map((record) => [record.id, record]));
    return orderedIds.flatMap((id) => {
      const record = recordById.get(id);
      return record === undefined ? [] : [record];
    });
  }, [records, nodeById, sort]);
}
