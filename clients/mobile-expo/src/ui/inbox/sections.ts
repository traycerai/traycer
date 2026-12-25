import type { HostNotificationSeverity } from "@traycer/protocol/host/notifications/contracts";
import {
  ALL_NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from "@/lib/notifications/notification-category";
import { ALL_NOTIFICATION_SEVERITIES } from "@/lib/notifications/notification-severity";
import {
  createTemporalGroupClassifier,
  type NotificationTemporalGroup,
} from "@/lib/notifications/notification-temporal-group";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import type { SkillNotice } from "./skills/derive";

export type Notice = MergedNotificationRow | SkillNotice;

export interface NoticeFilters {
  readonly unreadOnly: boolean;
  readonly severities: ReadonlySet<HostNotificationSeverity>;
  readonly categories: ReadonlySet<NotificationCategory>;
}

export interface NoticeSection {
  readonly key: "attention" | NotificationTemporalGroup;
  readonly title: string;
  readonly data: readonly Notice[];
}

const titles = {
  attention: "Needs attention",
  today: "Today",
  yesterday: "Yesterday",
  earlier: "Earlier",
};

export function isFiltered(filters: NoticeFilters): boolean {
  return (
    filters.unreadOnly ||
    filters.severities.size < ALL_NOTIFICATION_SEVERITIES.size ||
    filters.categories.size < ALL_NOTIFICATION_CATEGORIES.size
  );
}

export function isSkillNotice(notice: Notice): notice is SkillNotice {
  return "environmentId" in notice;
}

/** Skill news among the recent rows, where its time puts it. */
export function withSkillNews(
  recent: readonly MergedNotificationRow[],
  news: readonly SkillNotice[],
): readonly Notice[] {
  return news.length === 0
    ? recent
    : [...recent, ...news].sort((a, b) => b.createdAt - a.createdAt);
}

/** What waits on the person first, then the rest by day, each newest first. */
export function noticeSections(
  attention: readonly MergedNotificationRow[],
  recent: readonly Notice[],
  filters: NoticeFilters,
  now: number,
): readonly NoticeSection[] {
  const shown = (row: Notice) =>
    filters.severities.has(row.severity) &&
    filters.categories.has(row.category) &&
    (!filters.unreadOnly || row.readAt === null);
  const day = createTemporalGroupClassifier(now);
  const days: Record<NotificationTemporalGroup, Notice[]> = {
    today: [],
    yesterday: [],
    earlier: [],
  };
  for (const row of recent) if (shown(row)) days[day(row.createdAt)].push(row);
  return [
    { key: "attention" as const, data: attention.filter(shown) },
    { key: "today" as const, data: days.today },
    { key: "yesterday" as const, data: days.yesterday },
    { key: "earlier" as const, data: days.earlier },
  ]
    .filter((section) => section.data.length > 0)
    .map((section) => ({ ...section, title: titles[section.key] }));
}
