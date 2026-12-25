import {
  isBotNotification,
  isDroppedNotification,
} from "@/lib/notifications/dropped-notification-kinds";
import {
  EVERY_SEVERITY_COUNTED,
  type CountedNotificationSeverities,
} from "@/lib/notifications/notification-count-gate";
import {
  classifyNotificationLifecycle,
  compareAttentionTiers,
  compareFeedIdAscending,
  type NotificationAttentionTier,
} from "@/lib/notifications/notification-lifecycle";
import { NOTIFICATION_SEVERITIES } from "@/lib/notifications/notification-severity";
import type { AppLocalNotificationsState } from "@/stores/notifications/app-local-notifications-store";
import type { CloudNotificationsState } from "@/stores/notifications/cloud-notifications-store";
import {
  entriesContribution,
  hostRowsInMergedSet,
  mergedCopyDeltaContribution,
  type NotificationContribution,
  type NotificationHostPlane,
} from "@/stores/notifications/host-copy-delta";
import type { HostNotificationFeedEntry } from "@/stores/notifications/host-notifications-store";
import {
  rowFromAppLocalEntry,
  rowFromCloudFeedRow,
  rowFromHostEntry,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import {
  HOST_NOTIFICATIONS_HOME_ORDER,
  type HostNotificationsSummaryV110,
} from "@traycer/protocol/host/notifications/contracts";

type HostEntries = Readonly<Record<string, HostNotificationFeedEntry>>;

const NONE: NotificationContribution = { unread: 0, attention: 0 };

function recoveredByItself(entry: {
  readonly kind: string;
  readonly payload: unknown;
}): boolean {
  const { kind, payload } = entry;
  return (
    kind === "agent.stopped" &&
    typeof payload === "object" &&
    payload !== null &&
    "automaticRecovery" in payload &&
    payload.automaticRecovery === true
  );
}

function isShown(entry: HostNotificationFeedEntry): boolean {
  return !recoveredByItself(entry) && !isDroppedNotification(entry, null);
}

const hostRows = new WeakMap<
  HostNotificationFeedEntry,
  MergedNotificationRow
>();

/** Files a computer's own row under that computer. */
function hostRow(
  entry: HostNotificationFeedEntry,
  originHostId: string,
): MergedNotificationRow {
  const held = hostRows.get(entry);
  if (held?.originHostId === originHostId) return held;
  const row = { ...rowFromHostEntry(entry), originHostId };
  hostRows.set(entry, row);
  return row;
}

function homeOrder(row: MergedNotificationRow): number {
  return HOST_NOTIFICATIONS_HOME_ORDER.indexOf(
    row.source === "cloud" ? "cloud" : "local",
  );
}

function newestFirst(
  left: MergedNotificationRow,
  right: MergedNotificationRow,
): number {
  return (
    right.createdAt - left.createdAt ||
    homeOrder(left) - homeOrder(right) ||
    compareFeedIdAscending(left.feedId, right.feedId)
  );
}

export interface Sections {
  /** Unread rows that wait on the person, the most pressing first. */
  readonly attention: readonly MergedNotificationRow[];
  /** Everything else, newest first. */
  readonly recent: readonly MergedNotificationRow[];
}

/** Every row the feed shows. `plane` is null while the feed is one computer's. */
export function sectionsOf(
  hostId: string,
  hostById: HostEntries,
  appLocal: Pick<AppLocalNotificationsState, "byId" | "orderedIds">,
  plane: NotificationHostPlane | null,
): Sections {
  const rows = appLocal.orderedIds.map((id) =>
    rowFromAppLocalEntry(appLocal.byId[id]),
  );
  if (plane === null || hostRowsInMergedSet(plane.reading))
    for (const entry of Object.values(hostById))
      if (isShown(entry)) rows.push(hostRow(entry, hostId));
  for (const row of Object.values(plane?.copyRows ?? {}))
    if (row !== undefined && !recoveredByItself(row.entry))
      rows.push(rowFromCloudFeedRow(row));

  const attention: {
    readonly row: MergedNotificationRow;
    readonly tier: NotificationAttentionTier;
  }[] = [];
  const recent: MergedNotificationRow[] = [];
  for (const row of rows) {
    const place = classifyNotificationLifecycle(row);
    if (place.section === "attention")
      attention.push({ row, tier: place.tier });
    else recent.push(row);
  }
  attention.sort(
    (left, right) =>
      compareAttentionTiers(left.tier, right.tier) ||
      newestFirst(left.row, right.row),
  );
  return {
    attention: attention.map(({ row }) => row),
    recent: recent.sort(newestFirst),
  };
}

function isUncounted(entry: HostNotificationFeedEntry): boolean {
  return isDroppedNotification(entry, null) || isBotNotification(entry);
}

function isCounted(entry: HostNotificationFeedEntry): boolean {
  return isShown(entry) && !isBotNotification(entry);
}

/** The computer's exact counts, less the rows this app never shows. */
export function hostCounts(
  hostById: HostEntries,
  summary: HostNotificationsSummaryV110 | null,
  counted: CountedNotificationSeverities,
): NotificationContribution | null {
  if (summary === null) return null;
  const { bySeverity } = summary;
  const narrowed =
    bySeverity !== undefined &&
    NOTIFICATION_SEVERITIES.some((severity) => !counted[severity]);
  let unread = summary.unreadCount;
  let attention = summary.attentionCount;
  if (narrowed) {
    const kept = NOTIFICATION_SEVERITIES.filter((kind) => counted[kind]);
    unread = kept.reduce((sum, kind) => sum + bySeverity[kind].unread, 0);
    attention = kept.reduce((sum, kind) => sum + bySeverity[kind].attention, 0);
  }
  const hidden = entriesContribution(
    Object.values(hostById),
    isUncounted,
    narrowed ? counted : EVERY_SEVERITY_COUNTED,
  );
  return {
    unread: Math.max(0, unread - hidden.unread),
    attention: Math.max(0, attention - hidden.attention),
  };
}

/** What a disconnected computer's held rows still add up to. */
export function heldHostCounts(
  hostById: HostEntries,
  counted: CountedNotificationSeverities,
): NotificationContribution {
  return entriesContribution(Object.values(hostById), isCounted, counted);
}

/** The account's feed and this computer's local rows, counted once each. */
export function cloudCounts(
  plane: NotificationHostPlane,
  cloud: Pick<CloudNotificationsState, "rows" | "summary">,
  host: NotificationContribution | null,
  counted: CountedNotificationSeverities,
): NotificationContribution {
  const copy = mergedCopyDeltaContribution({
    copyRows: cloud.rows,
    copyBase:
      cloud.summary === null
        ? NONE
        : {
            unread: cloud.summary.unreadCount,
            attention: cloud.summary.attentionCount,
          },
    delta: plane.appliedJoin,
    deltaEntries: [],
    keep: (entry) => !isBotNotification(entry),
    counted,
  });
  const own = ownCounts(plane, host, counted);
  return {
    unread: copy.unread + own.unread,
    attention: copy.attention + own.attention,
  };
}

function ownCounts(
  plane: NotificationHostPlane,
  host: NotificationContribution | null,
  counted: CountedNotificationSeverities,
): NotificationContribution {
  if (plane.reading === "released" && host !== null) return host;
  return hostRowsInMergedSet(plane.reading)
    ? heldHostCounts(plane.hostById, counted)
    : NONE;
}
