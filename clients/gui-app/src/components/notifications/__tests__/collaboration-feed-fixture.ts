import {
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
} from "@/stores/notifications/host-notifications-store";

export function commentEntry({
  id,
  updatedAt,
  epicId,
  artifactId,
  threadId,
}: {
  readonly id: string;
  readonly updatedAt: number;
  readonly epicId: string;
  readonly artifactId: string;
  readonly threadId: string;
}): HostNotificationFeedEntry {
  return {
    id,
    updatedAt,
    epicId,
    readAt: null,
    chatId: null,
    sourceRef: null,
    kind: "collab.comment.added",
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "collab_comment_added",
      epicId,
      artifactId,
      threadId,
      artifactType: "ticket",
      actorName: "Alice",
    },
  };
}

export function addFeedEntries(
  entries: readonly HostNotificationFeedEntry[],
): void {
  const store = useHostNotificationsStore.getState();
  const rows = [...Object.values(store.byId), ...entries];
  const unread = rows.filter((row) => row.readAt === null);
  const attention = unread.filter(
    (row) => row.severity === "needs_action" || row.severity === "failure",
  );
  store.applySnapshot({
    attention: { entries: attention, nextCursor: null },
    recent: { entries: rows, nextCursor: null },
    summary: { unreadCount: unread.length, attentionCount: attention.length },
  });
}
