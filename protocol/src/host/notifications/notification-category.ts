import type { HostNotificationKind } from "@traycer/protocol/host/notifications/host-notifications";

/** The categories a host or cloud notification can have. */
export const HOST_NOTIFICATION_CATEGORIES = ["task", "collaboration"] as const;

export type HostNotificationCategory =
  (typeof HOST_NOTIFICATION_CATEGORIES)[number];

/**
 * The kinds that name their own category; every other host or cloud
 * notification is `task`. Membership changes share `collaboration` with task
 * sharing.
 */
export const NOTIFICATION_CATEGORY_BY_HOST_KIND: Readonly<
  Partial<Record<HostNotificationKind, HostNotificationCategory>>
> = {
  "team.role.changed": "collaboration",
  "access.readonly.retired": "collaboration",
  "collab.invited": "collaboration",
  "collab.role.changed": "collaboration",
  "collab.revoked": "collaboration",
  "collab.thread.created": "collaboration",
  "collab.comment.added": "collaboration",
  "collab.thread.resolved": "collaboration",
  "collab.thread.deleted": "collaboration",
  "a2a.review.pending": "collaboration",
  "task.move.requested": "collaboration",
  "task.move.ended": "collaboration",
  "setup.proposal.sent": "collaboration",
  "connector.approved": "collaboration",
  "connector.request.ended": "collaboration",
  "team.computer.claimed": "collaboration",
  "environment.join.requested": "collaboration",
  "environment.join.answered": "collaboration",
};
