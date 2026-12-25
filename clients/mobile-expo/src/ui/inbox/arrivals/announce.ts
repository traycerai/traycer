import type { NotificationDeliveryReceipts } from "@traycer-clients/shared/notifications/feed-delivery";
import type {
  HostNotificationCloudEntryV214,
  HostNotificationsEntityRef,
} from "@traycer/protocol/host/notifications/contracts";
import { isLiveAnnouncedNotification } from "@/lib/notifications/dropped-notification-kinds";
import { knownFeedPayload } from "@/lib/notifications/feed-payload";
import {
  acceptedNotificationEntity,
  notificationEntityFromHostEntry,
  notificationEntityMatchesPresence,
} from "@/lib/notifications/notification-entity";
import type { NotificationChimeEventType } from "@/lib/notifications/notification-chime";
import {
  rowFromCloudFeedRow,
  rowFromHostEntry,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import type { FocusedHostNotificationPresence } from "../../../live/directory/notifications/presence";
import type { NoticeArrivals } from "../../../live/directory/notifications/session";

interface Arrival {
  readonly originHostId: string;
  /** Shared by the copies of one notice that each feed carries. */
  readonly coalesceKey: string;
  readonly cloudEntryId: string | null;
  readonly entry: HostNotificationCloudEntryV214;
  readonly entity: HostNotificationsEntityRef | null;
  readonly row: () => MergedNotificationRow;
}

function arrivalsIn(arrivals: NoticeArrivals): readonly Arrival[] {
  if (arrivals.lane === "cloud")
    return arrivals.rows.map((row) => ({
      originHostId: row.originHostId,
      coalesceKey: row.coalesceKey,
      cloudEntryId: row.entryId,
      entry: row.entry,
      entity: acceptedNotificationEntity(row.entry),
      row: () => rowFromCloudFeedRow(row),
    }));
  const { hostId } = arrivals;
  return arrivals.entries.map((entry) => ({
    originHostId: hostId,
    coalesceKey: entry.id,
    cloudEntryId: null,
    entry,
    entity: notificationEntityFromHostEntry(entry),
    row: () => ({ ...rowFromHostEntry(entry), originHostId: hostId }),
  }));
}

/** The question or approval an entry asks, which its copies share. */
function requestIdOf(entry: HostNotificationCloudEntryV214): string | null {
  if (entry.kind !== "request.opened") return null;
  if (entry.sourceRef) return entry.sourceRef;
  const payload = knownFeedPayload(entry);
  return (payload?.kind === "agent_request" && payload.requestId) || null;
}

/** One occurrence, whichever feed brought it. A burst of replies is one. */
function occurrenceKey(
  { originHostId, coalesceKey, entry }: Arrival,
  userId: string,
): string {
  const payload =
    entry.kind === "agent.stopped" && entry.outcome !== "errored"
      ? knownFeedPayload(entry)
      : null;
  const burstAt =
    payload?.kind === "chat" ? payload.personReply?.burstAt : undefined;
  return JSON.stringify([
    userId,
    originHostId,
    coalesceKey,
    burstAt ?? entry.updatedAt,
    entry.kind === "request.opened" ? requestIdOf(entry) : entry.sourceRef,
  ]);
}

function isInView(
  { originHostId, entity }: Arrival,
  looking: FocusedHostNotificationPresence | null,
): boolean {
  return (
    looking !== null &&
    entity !== null &&
    (looking.originHostId === null || looking.originHostId === originHostId) &&
    notificationEntityMatchesPresence(entity, looking.entity)
  );
}

export interface Attention {
  readonly userId: string;
  /** False while the app is away, when the phone announces them itself. */
  readonly present: boolean;
  readonly looking: FocusedHostNotificationPresence | null;
  readonly interrupts: (kind: NotificationChimeEventType) => boolean;
}

/**
 * The arrivals to show the person now. One that is held back for good is
 * recorded too, so turning its kind on later does not replay it.
 */
export function announced(
  arrivals: NoticeArrivals,
  receipts: NotificationDeliveryReceipts,
  { userId, present, looking, interrupts }: Attention,
): readonly MergedNotificationRow[] {
  return arrivalsIn(arrivals).flatMap((arrival) => {
    const { entry } = arrival;
    const requestId = requestIdOf(entry);
    const answered = JSON.stringify(["answered", userId, requestId]);
    if (entry.kind === "request.opened" && entry.resolvedAt !== null) {
      if (requestId !== null) receipts.record(answered);
      return [];
    }
    if (
      !isLiveAnnouncedNotification(entry, arrival.cloudEntryId) ||
      entry.readAt !== null ||
      (requestId !== null && receipts.has(answered))
    )
      return [];
    const key = occurrenceKey(arrival, userId);
    if (receipts.has(key) || isInView(arrival, looking)) return [];
    receipts.record(key);
    return present && interrupts(entry.severity) ? [arrival.row()] : [];
  });
}
