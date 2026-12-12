import { useMemo } from "react";
import { useSampledNow } from "@/lib/relative-time";
import {
  attentionFeedItems,
  recentFeedItems,
  type NotificationFeedItem,
} from "@/lib/notifications/notification-feed-window-model";
import { useMergedNotificationRows } from "@/stores/notifications/merged-notifications";

export function useAttentionFeedItems(
  ids: readonly string[],
): readonly NotificationFeedItem[] {
  return useMemo(() => attentionFeedItems(ids), [ids]);
}

export function useRecentFeedItems(
  ids: readonly string[],
  relocatedIds: ReadonlySet<string>,
): readonly NotificationFeedItem[] {
  const rows = useMergedNotificationRows();
  const now = useSampledNow();
  return useMemo(() => {
    const createdAtByFeedId = new Map<string, number>();
    for (const row of rows) createdAtByFeedId.set(row.feedId, row.createdAt);
    return recentFeedItems(ids, createdAtByFeedId, now, relocatedIds);
  }, [ids, now, relocatedIds, rows]);
}
