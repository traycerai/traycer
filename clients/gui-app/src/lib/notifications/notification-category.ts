import type { HostNotificationKind } from "@traycer/protocol/host/notifications/contracts";
import {
  HOST_NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_BY_HOST_KIND,
  type HostNotificationCategory,
} from "@traycer/protocol/host/notifications/notification-category";
import type { MergedNotificationSource } from "@/stores/notifications/merged-notifications";

export type NotificationCategory = HostNotificationCategory | "system";

export const ALL_NOTIFICATION_CATEGORIES: ReadonlySet<NotificationCategory> =
  new Set([...HOST_NOTIFICATION_CATEGORIES, "system"]);

const CATEGORY_BY_SOURCE: Readonly<
  Record<MergedNotificationSource, NotificationCategory>
> = {
  host: "task",
  cloud: "task",
  "app-local": "system",
};

// A `Record` gives every category exactly one label, and TypeScript rejects
// the object if a category is ever added without one - unlike a hand-listed
// options array, which would silently omit it instead of failing to compile.
export const NOTIFICATION_CATEGORY_LABELS: Readonly<
  Record<NotificationCategory, string>
> = {
  task: "Task activity",
  collaboration: "Collaboration",
  system: "System issues",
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

/**
 * The category of a host or cloud row: its kind, where that kind names its own
 * category, and otherwise its source.
 */
export function categoryForHostNotification(
  source: "host" | "cloud",
  kind: HostNotificationKind,
): NotificationCategory {
  return (
    NOTIFICATION_CATEGORY_BY_HOST_KIND[kind] ??
    categoryForNotificationSource(source)
  );
}
