import { useMemo } from "react";
import { useSampledNow } from "@/lib/relative-time";
import {
  attentionFeedItems,
  recentFeedItems,
  type AttentionPlace,
  type NotificationFeedItem,
  type TimedFeedRow,
} from "@/lib/notifications/notification-feed-window-model";
import { classifyNotificationLifecycle } from "@/lib/notifications/notification-lifecycle";
import { startOfLocalDay } from "@/lib/notifications/notification-temporal-group";
import { useMergedNotificationRows } from "@/stores/notifications/merged-notifications";

const NO_FEED_ITEMS: readonly NotificationFeedItem[] = [];

export function useAttentionFeedItems(
  ids: readonly string[],
  others: readonly TimedFeedRow[],
): readonly NotificationFeedItem[] {
  const rows = useMergedNotificationRows();
  return useMemo(() => {
    if (ids.length === 0 && others.length === 0) return NO_FEED_ITEMS;
    const placeByFeedId = new Map<string, AttentionPlace>();
    if (ids.length > 0) {
      const targetIds = new Set(ids);
      for (const row of rows) {
        if (!targetIds.has(row.feedId)) continue;
        const lifecycle = classifyNotificationLifecycle(row);
        placeByFeedId.set(row.feedId, {
          createdAt: row.createdAt,
          blocking:
            lifecycle.section === "attention" && lifecycle.tier === "blocking",
        });
      }
    }
    return attentionFeedItems(ids, others, placeByFeedId);
  }, [ids, others, rows]);
}

export function useRecentFeedItems(
  ids: readonly string[],
  others: readonly TimedFeedRow[],
  relocatedIds: ReadonlySet<string>,
  suppressSoleEarlier: boolean,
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
      suppressSoleEarlier,
    });
  }, [ids, others, relocatedIds, rows, todayStart, suppressSoleEarlier]);
}
