import {
  formatHostNotificationPresentation,
  NOTIFICATION_CATEGORY_BY_HOST_KIND,
  type HostNotificationCategory,
  type HostNotificationsCloudFeedRowV113,
  type HostNotificationSeverity,
} from "@traycer/protocol/host/notifications/contracts";

/** Which notifications `traycer notifications follow` prints; `null` is every one. */
export interface NotificationFilter {
  readonly kinds: ReadonlySet<HostNotificationSeverity> | null;
  readonly categories: ReadonlySet<HostNotificationCategory> | null;
  readonly unreadOnly: boolean;
  /** The Task whose notifications are left out: the watching shell's own. */
  readonly excludedTaskId: string | null;
}

const NAME_MAX = 40;
const BODY_MAX = 80;

/** One JSON line per row the filter keeps, oldest first; empty when it keeps none. */
export function notificationLines(
  rows: readonly HostNotificationsCloudFeedRowV113[],
  filter: NotificationFilter,
): string {
  return rows
    .filter((row) => keeps(filter, row))
    .sort((a, b) => a.entry.updatedAt - b.entry.updatedAt)
    .map((row) => `${JSON.stringify(lineOf(row))}\n`)
    .join("");
}

function keeps(
  filter: NotificationFilter,
  { entry }: HostNotificationsCloudFeedRowV113,
): boolean {
  return (
    (filter.kinds === null || filter.kinds.has(entry.severity)) &&
    (filter.categories === null ||
      filter.categories.has(categoryOf(entry.kind))) &&
    (!filter.unreadOnly || entry.readAt === null) &&
    (filter.excludedTaskId === null || entry.epicId !== filter.excludedTaskId)
  );
}

function categoryOf(
  kind: HostNotificationsCloudFeedRowV113["entry"]["kind"],
): HostNotificationCategory {
  return NOTIFICATION_CATEGORY_BY_HOST_KIND[kind] ?? "task";
}

function lineOf(row: HostNotificationsCloudFeedRowV113) {
  const { entry, presentation } = row;
  const text = formatHostNotificationPresentation(entry);
  return {
    kind: entry.severity,
    category: categoryOf(entry.kind),
    event: entry.kind,
    task: short(presentation.epicTitle, NAME_MAX),
    chat: short(presentation.chatTitle, NAME_MAX),
    title: short(text.title, NAME_MAX),
    body: short(text.body, BODY_MAX),
    taskId: entry.epicId,
    chatId: entry.chatId,
    hostId: row.originHostId,
    entryId: row.entryId,
    at: new Date(entry.updatedAt).toISOString(),
    unread: entry.readAt === null,
  };
}

/** `text` on one line, cut to `max` characters. */
function short(text: string | null, max: number): string | null {
  if (text === null) return null;
  const characters = [...text.replace(/\s+/gu, " ").trim()];
  return characters.length <= max
    ? characters.join("")
    : `${characters.slice(0, max - 1).join("")}…`;
}
