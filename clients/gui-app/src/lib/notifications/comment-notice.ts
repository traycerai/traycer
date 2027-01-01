import type {
  HostNotificationCollabCommentAddedPayload,
  HostNotificationCollabThreadCreatedPayload,
  HostNotificationCollabThreadDeletedPayload,
  HostNotificationCollabThreadResolvedPayload,
  HostNotificationKnownPayload,
} from "@traycer/protocol/host/notifications/contracts";

/** What a comment notification is about: who did what, on which artifact. */
export type CommentNotice =
  | HostNotificationCollabThreadCreatedPayload
  | HostNotificationCollabCommentAddedPayload
  | HostNotificationCollabThreadResolvedPayload
  | HostNotificationCollabThreadDeletedPayload;

export function commentNoticeOf(
  known: HostNotificationKnownPayload | null,
): CommentNotice | null {
  switch (known?.kind) {
    case "collab_thread_created":
    case "collab_comment_added":
    case "collab_thread_resolved":
    case "collab_thread_deleted":
      return known;
    default:
      return null;
  }
}

/**
 * The sentence below the artifact's title, in the app only. System
 * notifications and pushes can show on a locked screen and have no title, so
 * they keep the longer text of `formatNotification`.
 */
export function commentNoticeText(notice: CommentNotice): string {
  const { actorName } = notice;
  switch (notice.kind) {
    case "collab_thread_created":
      return `${actorName} mentioned you in a comment`;
    case "collab_comment_added":
      return `${actorName} replied to a comment`;
    case "collab_thread_resolved":
      return `${actorName} resolved a comment`;
    case "collab_thread_deleted":
      return `${actorName} deleted a comment thread`;
  }
}
