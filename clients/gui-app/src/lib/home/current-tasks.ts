import type { HistoryItem } from "@/components/home/data/home-page.data";

export interface CurrentTaskGroups {
  readonly inProgress: HistoryItem[];
  readonly pinned: HistoryItem[];
  readonly open: HistoryItem[];
}

export function groupCurrentTasks(
  items: readonly HistoryItem[],
  workingEpicIds: ReadonlySet<string>,
  openEpicIds: readonly string[],
  pinnedItems: readonly HistoryItem[],
): CurrentTaskGroups {
  const inProgress = items
    .filter((item) => workingEpicIds.has(item.epicId))
    .sort(byRecentAtDescending);
  const claimed = new Set(inProgress.map((item) => item.id));
  const pinned = pinnedItems.filter((item) => !claimed.has(item.id));
  for (const item of pinned) claimed.add(item.id);
  const byEpicId = new Map(
    items
      .filter((item) => !claimed.has(item.id))
      .map((item) => [item.epicId, item] as const),
  );
  const open = openEpicIds.flatMap((epicId) => {
    const item = byEpicId.get(epicId);
    if (item === undefined) return [];
    byEpicId.delete(epicId);
    return [item];
  });
  return { inProgress, pinned, open };
}

/** The groups without the tasks another list on screen already shows. */
export function withoutListedTasks(
  groups: CurrentTaskGroups,
  listedEpicIds: ReadonlySet<string>,
): CurrentTaskGroups {
  const unlisted = (item: HistoryItem): boolean =>
    !listedEpicIds.has(item.epicId);
  return {
    inProgress: groups.inProgress.filter(unlisted),
    pinned: groups.pinned.filter(unlisted),
    open: groups.open.filter(unlisted),
  };
}

function byRecentAtDescending(left: HistoryItem, right: HistoryItem): number {
  return (
    (right.recentAtMs ?? right.updatedAtMs) -
    (left.recentAtMs ?? left.updatedAtMs)
  );
}
