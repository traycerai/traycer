import type { HistoryItem } from "@/components/home/data/home-page.data";

/**
 * What the button that folds the pinned tasks says. It names no number while
 * the list may hold more of them: until a task that is not pinned has loaded.
 */
export function historyPinnedFoldLabel(fold: {
  readonly unfolded: boolean;
  readonly items: ReadonlyArray<HistoryItem>;
  readonly hasNextPage: boolean;
}): string {
  if (fold.unfolded) return "Show fewer";
  const pinned = fold.items.filter((item) => item.isPinned).length;
  return fold.hasNextPage && pinned === fold.items.length
    ? "Show all"
    : `Show all ${String(pinned)}`;
}
