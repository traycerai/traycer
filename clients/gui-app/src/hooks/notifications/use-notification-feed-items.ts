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
import { useMergedNotificationRows } from "@/stores/notifications/merged-notifications";

export function useAttentionFeedItems(
  ids: readonly string[],
  others: readonly TimedFeedRow[],
): readonly NotificationFeedItem[] {
  const rows = useMergedNotificationRows();
  return useMemo(() => {
    const placeByFeedId = new Map<string, AttentionPlace>();
    for (const row of rows) {
      const lifecycle = classifyNotificationLifecycle(row);
      placeByFeedId.set(row.feedId, {
        createdAt: row.createdAt,
        blocking:
          lifecycle.section === "attention" && lifecycle.tier === "blocking",
      });
    }
    return attentionFeedItems(ids, others, placeByFeedId);
  }, [ids, others, rows]);
}

export function useRecentFeedItems(
  ids: readonly string[],
  others: readonly TimedFeedRow[],
  relocatedIds: ReadonlySet<string>,
): readonly NotificationFeedItem[] {
  const rows = useMergedNotificationRows();
  const now = useSampledNow();
  return useMemo(() => {
    const createdAtByFeedId = new Map<string, number>();
    for (const row of rows) createdAtByFeedId.set(row.feedId, row.createdAt);
    return recentFeedItems({
      ids,
      others,
      createdAtByFeedId,
      now,
      relocatedIds,
    });
  }, [ids, now, others, relocatedIds, rows]);
}
