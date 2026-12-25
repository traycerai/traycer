import { EVERY_SEVERITY_COUNTED } from "@/lib/notifications/notification-count-gate";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  selectCloudLaneServing,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import { usePushCountedSeveritiesStore } from "@/stores/notifications/counted-notification-severities-store";
import {
  getNotificationHostPlane,
  type NotificationContribution,
} from "@/stores/notifications/host-copy-delta";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import {
  sameOrderedItems,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import type { ComputerClient } from "../../client";
import { remember } from "../remember";
import {
  canClear,
  clear,
  clearAll,
  hasNextPage,
  loadPage,
  markAllRead,
  markRead,
} from "./notifications/actions";
import { watchLooking } from "./notifications/looking";
import { deliverOwedReads } from "./notifications/owed";
import {
  cloudCounts,
  heldHostCounts,
  hostCounts,
  sectionsOf,
  type Sections,
} from "./notifications/rows";
import {
  noticeSession,
  runNoticeSession,
  type NoticeSession,
} from "./notifications/session";
import { createPlane, type Readable } from "./plane";
import { homeOf } from "./rpc";

export { lookAt, type Look } from "./notifications/presence";
export { canClear };

export interface NotificationFeedState extends Sections {
  readonly unreadCount: number;
  /** What the bell shows: only the kinds this phone's alerts are on for. */
  readonly attentionCount: number;
  /** The counts are only the rows held, not everything the feed has. */
  readonly partial: boolean;
  readonly hasOlder: boolean;
  /** Whether `loadOlderUnread` may bring more. True until it has been tried. */
  readonly hasOlderUnread: boolean;
  readonly hasMoreAttention: boolean;
  /** `degraded`: the rows shown are the last ones this phone received. */
  readonly status: "connecting" | "live" | "degraded" | "failed";
}

export interface NotificationFeed extends Readable<NotificationFeedState> {
  loadOlder(): Promise<void>;
  /** As `loadOlder`, skipping what is read. For a list of unread rows only. */
  loadOlderUnread(): Promise<void>;
  loadMoreAttention(): Promise<void>;
  markRead(row: MergedNotificationRow): Promise<void>;
  markAllRead(): Promise<void>;
  /** Does nothing for a row `canClear` refuses. */
  clear(row: MergedNotificationRow): Promise<void>;
  clearAll(): Promise<void>;
  /** Asks for the feed again now instead of waiting for the next try. */
  refresh(): Promise<void>;
}

const EMPTY: NotificationFeedState = {
  attention: [],
  recent: [],
  unreadCount: 0,
  attentionCount: 0,
  partial: true,
  hasOlder: false,
  hasOlderUnread: false,
  hasMoreAttention: false,
  status: "connecting",
};

function statusOf(
  session: NoticeSession,
  hasRows: boolean,
): NotificationFeedState["status"] {
  const host = useHostNotificationsStore.getState();
  const cloud = useCloudNotificationsStore.getState();
  const hostLive = host.connectionStatus === "open" && host.summary !== null;
  if (hostLive && (session.mode === "local" || selectCloudLaneServing(cloud)))
    return "live";
  const heard = hasRows || host.summary !== null || cloud.summary !== null;
  if (heard) return "degraded";
  return host.refusedFeedClientId === session.remote.streamClient.instanceId
    ? "failed"
    : "connecting";
}

function countsOf(session: NoticeSession): {
  readonly unread: number;
  readonly attention: number;
  readonly partial: boolean;
} {
  const host = useHostNotificationsStore.getState();
  const cloud = useCloudNotificationsStore.getState();
  const push = usePushCountedSeveritiesStore.getState();
  const bell =
    push.userId === session.remote.userId && push.delivers !== null
      ? push.delivers
      : EVERY_SEVERITY_COUNTED;
  const count = (counted: typeof bell): NotificationContribution => {
    const own = hostCounts(host.byId, host.summary, counted);
    return session.mode === "cloud"
      ? cloudCounts(getNotificationHostPlane(), cloud, own, counted)
      : (own ?? heldHostCounts(host.byId, counted));
  };
  return {
    unread: count(EVERY_SEVERITY_COUNTED).unread,
    attention: count(bell).attention,
    partial:
      host.summary === null ||
      (session.mode === "cloud" && cloud.summary === null),
  };
}

function createFeed(computer: ComputerClient): NotificationFeed {
  const sections = remember(sectionsOf);

  function read(last: NotificationFeedState): NotificationFeedState {
    const session = noticeSession.get();
    if (session === null) return last;
    const host = useHostNotificationsStore.getState();
    const appLocal = useAppLocalNotificationsStore.getState();
    const rows = sections(
      session.remote.hostId,
      host.byId,
      appLocal,
      session.mode === "cloud" ? getNotificationHostPlane() : null,
    );
    const counts = countsOf(session);
    const next: NotificationFeedState = {
      attention: sameOrderedItems(rows.attention, last.attention)
        ? last.attention
        : rows.attention,
      recent: sameOrderedItems(rows.recent, last.recent)
        ? last.recent
        : rows.recent,
      unreadCount: counts.unread,
      attentionCount: counts.attention,
      partial: counts.partial,
      hasOlder: hasNextPage("recent") && !session.settling,
      hasOlderUnread: hasNextPage("unreadRecent") && !session.settling,
      hasMoreAttention: hasNextPage("attention") && !session.settling,
      status: statusOf(session, rows.attention.length + rows.recent.length > 0),
    };
    return sameState(last, next) ? last : next;
  }

  const plane = createPlane<NotificationFeedState>(EMPTY, () => {
    let asked = false;
    let stopped = false;
    // One change to the feed writes several stores.
    const update = (): void => {
      if (asked) return;
      asked = true;
      queueMicrotask(() => {
        asked = false;
        if (!stopped) plane.set(read(plane.get()));
      });
    };
    const stops = [
      noticeSession.subscribe(update),
      useHostNotificationsStore.subscribe(update),
      useCloudNotificationsStore.subscribe(update),
      useAppLocalNotificationsStore.subscribe(update),
      usePushCountedSeveritiesStore.subscribe(update),
      runNoticeSession(computer),
      watchLooking(),
      deliverOwedReads(),
    ];
    update();
    return () => {
      stopped = true;
      for (const stop of stops) stop();
    };
  });

  function during(
    work: (session: NoticeSession) => Promise<void>,
  ): Promise<void> {
    const session = noticeSession.get();
    return session === null
      ? Promise.reject(new Error("Reconnect to this computer."))
      : work(session);
  }

  return {
    get: plane.get,
    subscribe: plane.subscribe,
    loadOlder: () => during((session) => loadPage(session, "recent")),
    loadOlderUnread: () =>
      during((session) => loadPage(session, "unreadRecent")),
    loadMoreAttention: () =>
      during((session) => loadPage(session, "attention")),
    markRead: (row) => during((session) => markRead(session, row)),
    markAllRead: () => during(markAllRead),
    clear: (row) => during((session) => clear(session, row)),
    clearAll: () => during(clearAll),
    refresh: () =>
      during(({ remote }) => {
        remote.connection.retry();
        return Promise.resolve();
      }),
  };
}

function sameState(
  left: NotificationFeedState,
  right: NotificationFeedState,
): boolean {
  return (
    left.attention === right.attention &&
    left.recent === right.recent &&
    left.unreadCount === right.unreadCount &&
    left.attentionCount === right.attentionCount &&
    left.partial === right.partial &&
    left.hasOlder === right.hasOlder &&
    left.hasOlderUnread === right.hasOlderUnread &&
    left.hasMoreAttention === right.hasMoreAttention &&
    left.status === right.status
  );
}

const feeds = new WeakMap<ComputerClient, NotificationFeed>();

/**
 * The account's notifications, read once for the app. The streams run while
 * anything is subscribed, and the rows stay until the sign-in ends.
 */
export function notificationFeed(computer: ComputerClient): NotificationFeed {
  const home = homeOf(computer);
  const held = feeds.get(home);
  if (held !== undefined) return held;
  const feed = createFeed(home);
  feeds.set(home, feed);
  return feed;
}
