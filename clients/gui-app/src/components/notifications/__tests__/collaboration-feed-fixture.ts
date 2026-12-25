import type {
  HostNotificationsCloudFeedRowV112,
  HostNotificationsCloudFeedRowV115,
} from "@traycer/protocol/host/notifications/contracts";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useAuthStore } from "@/stores/auth/auth-store";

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
}): HostNotificationsCloudFeedRowV112 {
  return {
    entryId: id,
    originHostId: "00000000-0000-0000-0000-000000000000",
    coalesceKey: `collab:comment:commentAdded:${threadId}`,
    presentation: { epicTitle: "Roadmap", chatTitle: null },
    entry: {
      id: `collab:comment:commentAdded:${threadId}`,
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
    },
  };
}

export function publishCloudRows(
  rows: readonly HostNotificationsCloudFeedRowV115[],
): void {
  useCloudNotificationsStore.setState({
    accountId: useAuthStore.getState().contextMetadata?.userId ?? null,
  });
  const unread = rows.filter((row) => row.entry.readAt === null);
  const attention = unread.filter(
    (row) =>
      row.entry.severity === "needs_action" || row.entry.severity === "failure",
  );
  useCloudNotificationsStore.getState().applySnapshot({
    rows,
    summary: {
      totalCount: rows.length,
      unreadCount: unread.length,
      attentionCount: attention.length,
    },
    version: 1,
  });
}
