import type { HostNotificationKind } from "@traycer/protocol/host/notifications/contracts";
import type { MergedNotificationSource } from "@/stores/notifications/merged-notifications";

export type NotificationCategory = "task" | "collaboration" | "system";

export const ALL_NOTIFICATION_CATEGORIES: ReadonlySet<NotificationCategory> =
  new Set(["task", "collaboration", "system"]);

const CATEGORY_BY_SOURCE: Readonly<
  Record<MergedNotificationSource, NotificationCategory>
> = {
  host: "task",
  cloud: "task",
  "app-local": "system",
};

/** Maps the internal source seam to the product vocabulary at the
 * projection boundary - callers outside the store never branch on `source`
 * directly. A host or cloud row reaches this through
 * {@link categoryForHostNotification}, which reads its kind first. */
export function categoryForNotificationSource(
  source: MergedNotificationSource,
): NotificationCategory {
  return CATEGORY_BY_SOURCE[source];
}

/** Membership changes share the Collaboration filter with task sharing. */
const CATEGORY_BY_HOST_KIND: Readonly<
  Partial<Record<HostNotificationKind, NotificationCategory>>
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
};

/**
 * The category of a host or cloud row: its kind, where that kind names its own
 * category, and otherwise its source.
 */
export function categoryForHostNotification(
  source: "host" | "cloud",
  kind: HostNotificationKind,
): NotificationCategory {
  return CATEGORY_BY_HOST_KIND[kind] ?? categoryForNotificationSource(source);
}
