export const notificationsMutationKeys = {
  watch: (hostId: string, epicId: string, chatId: string | null) =>
    ["notifications.watch", hostId, epicId, chatId] as const,
  markRead: () => ["notifications.markRead"] as const,
  resolve: () => ["notifications.resolve"] as const,
  resolveAll: () => ["notifications.resolveAll"] as const,
  markEntityRead: () => ["notifications.markEntityRead"] as const,
  markAllRead: () => ["notifications.markAllRead"] as const,
  clearAll: () => ["notifications.clearAll"] as const,
  cloudMarkRead: () => ["notifications.cloudFeed.markRead"] as const,
  cloudMarkAllRead: () => ["notifications.cloudFeed.markAllRead"] as const,
  cloudClear: () => ["notifications.cloudFeed.clear"] as const,
  cloudClearAll: () => ["notifications.cloudFeed.clearAll"] as const,
  /** A whole gesture over the rows a filter shows, from press to last row. */
  markShownRead: () => ["notifications.markShownRead"] as const,
  clearShown: () => ["notifications.clearShown"] as const,
  loadMore: () => ["notifications.loadMore"] as const,
  loadMoreAttention: () => ["notifications.loadMoreAttention"] as const,
  loadMoreUnreadRecent: () => ["notifications.loadMoreUnreadRecent"] as const,
};
