import { useLayoutEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTabSurfaceActivity } from "@/components/layout/tab-surface-activity-hooks";
import { refreshFilterCountsBehind } from "@/lib/cloud-epic-tasks-query/cache";
import { showFilterCounts } from "@/lib/cloud-epic-tasks-query/filter-counts";

/**
 * For a task list with a filter menu: while it is on screen, reads bring the
 * filter counts with the rows. It opens on the counts at hand, and those that
 * fell behind meanwhile are read again.
 */
export function useFilterCountsOnScreen(list: {
  readonly hostId: string | null;
  readonly userId: string | null;
}): void {
  const { hostId, userId } = list;
  const { visible } = useTabSurfaceActivity();
  const queryClient = useQueryClient();
  // Before the list's own read on mount, which has to ask for them already.
  useLayoutEffect(() => (visible ? showFilterCounts() : undefined), [visible]);
  useLayoutEffect(() => {
    if (!visible || hostId === null || userId === null) return;
    refreshFilterCountsBehind(queryClient, { hostId, userId });
  }, [hostId, queryClient, userId, visible]);
}
