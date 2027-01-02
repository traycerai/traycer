import type {
  HostNotificationsCloudFeedRowV112,
  HostNotificationsCloudFeedRowV118,
} from "@traycer/protocol/host/notifications/contracts";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useAuthStore } from "@/stores/auth/auth-store";

interface CommentEntryInput {
  readonly id: string;
  readonly updatedAt: number;
  readonly epicId: string;
  readonly artifactId: string;
  readonly threadId: string;
}

/** A reply to a comment on a ticket. */
export function commentEntry(
  input: CommentEntryInput,
): HostNotificationsCloudFeedRowV112 {
  return commentEntryOn("ticket", input);
}

/** `artifactType` is a string so that it can name a kind this app has not. */
export function commentEntryOn(
  artifactType: string,
  { id, updatedAt, epicId, artifactId, threadId }: CommentEntryInput,
): HostNotificationsCloudFeedRowV112 {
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
        artifactType,
        actorName: "Alice",
      },
    },
  };
}

type ThreadChange = "created" | "resolved" | "deleted";

/** Alice opening a thread, resolving it or deleting it. */
export function threadChangeEntryOn(
  change: ThreadChange,
  artifactType: string,
  input: CommentEntryInput,
): HostNotificationsCloudFeedRowV112 {
  const reply = commentEntryOn(artifactType, input);
  return { ...reply, entry: threadChange(change, artifactType, input) };
}

function threadChange(
  change: ThreadChange,
  artifactType: string,
  { updatedAt, epicId, artifactId, threadId }: CommentEntryInput,
): HostNotificationsCloudFeedRowV112["entry"] {
  const entry = {
    id: `collab:comment:commentAdded:${threadId}`,
    updatedAt,
    epicId,
    readAt: null,
    chatId: null,
    sourceRef: null,
  };
  const payload = {
    epicId,
    artifactId,
    threadId,
    artifactType,
    actorName: "Alice",
  };
  switch (change) {
    case "created":
      return {
        ...entry,
        kind: "collab.thread.created",
        severity: "info",
        outcome: "completed",
        payload: { ...payload, kind: "collab_thread_created" },
      };
    case "resolved":
      return {
        ...entry,
        kind: "collab.thread.resolved",
        severity: "info",
        outcome: "completed",
        payload: { ...payload, kind: "collab_thread_resolved" },
      };
    case "deleted":
      return {
        ...entry,
        kind: "collab.thread.deleted",
        severity: "info",
        outcome: "completed",
        payload: { ...payload, kind: "collab_thread_deleted" },
      };
  }
}

/** A comment row as the server sends it, naming neither a task nor a chat. */
export function withoutTitles(
  row: HostNotificationsCloudFeedRowV112,
): HostNotificationsCloudFeedRowV112 {
  return { ...row, presentation: { epicTitle: null, chatTitle: null } };
}

export function publishCloudRows(
  rows: readonly HostNotificationsCloudFeedRowV118[],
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
