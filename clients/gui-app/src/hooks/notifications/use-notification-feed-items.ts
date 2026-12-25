import { useMemo } from "react";
import { useSampledNow } from "@/lib/relative-time";
import {
  attentionFeedItems,
  recentFeedItems,
  type NotificationFeedItem,
  type TimedFeedRow,
} from "@/lib/notifications/notification-feed-window-model";
import { startOfLocalDay } from "@/lib/notifications/notification-temporal-group";
import { useMergedNotificationRows } from "@/stores/notifications/merged-notifications";

const NO_FEED_ITEMS: readonly NotificationFeedItem[] = [];

export function useAttentionFeedItems(
  ids: readonly string[],
): readonly NotificationFeedItem[] {
  return useMemo(
    () => (ids.length === 0 ? NO_FEED_ITEMS : attentionFeedItems(ids)),
    [ids],
  );
}

export function useRecentFeedItems(
  ids: readonly string[],
  others: readonly TimedFeedRow[],
  relocatedIds: ReadonlySet<string>,
): readonly NotificationFeedItem[] {
  const rows = useMergedNotificationRows();
  const todayStart = startOfLocalDay(useSampledNow());
  return useMemo(() => {
    if (ids.length === 0 && others.length === 0) return NO_FEED_ITEMS;
    const createdAtByFeedId = new Map<string, number>();
    for (const row of rows) createdAtByFeedId.set(row.feedId, row.createdAt);
    return recentFeedItems({
      ids,
      others,
      createdAtByFeedId,
      now: todayStart,
      relocatedIds,
    });
  }, [ids, others, relocatedIds, rows, todayStart]);
}
