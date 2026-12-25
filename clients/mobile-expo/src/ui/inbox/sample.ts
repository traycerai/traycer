import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import type { ComputerClient } from "../../client";
import type {
  NotificationFeed,
  NotificationFeedState,
} from "../../live/directory/notifications";

const MINUTE = 60_000;

function sampleRow(
  id: string,
  title: string,
  body: string,
  minutesAgo: number,
  rest: Pick<
    MergedNotificationRow,
    "severity" | "hostKind" | "payload" | "readAt"
  >,
): MergedNotificationRow {
  return {
    feedId: `host:${id}`,
    source: "host",
    sourceId: id,
    createdAt: Date.now() - minutesAgo * MINUTE,
    title,
    body,
    appLocalKind: null,
    outcome: null,
    resolvedAt: null,
    sourceRef: null,
    originHostId: null,
    category: "task",
    ...rest,
  };
}

function sampleState(): NotificationFeedState {
  const attention = [
    sampleRow(
      "question",
      "Improve search on mobile",
      "Search design • Question waiting",
      4,
      {
        severity: "needs_action",
        hostKind: "interview.requested",
        payload: {
          kind: "interview",
          epicId: "search",
          chatId: "search",
          interviewBlockId: undefined,
        },
        readAt: null,
      },
    ),
  ];
  const recent = [
    sampleRow(
      "done",
      "Test the checkout flow",
      "Checkout review • The checkout review is ready to read.",
      7,
      {
        severity: "done",
        hostKind: "agent.stopped",
        payload: { kind: "chat", epicId: "check", chatId: "check" },
        readAt: null,
      },
    ),
    sampleRow(
      "notes",
      "Draft release notes",
      "Release writer • The first draft is done.",
      26 * 60,
      {
        severity: "done",
        hostKind: "agent.stopped",
        payload: { kind: "chat", epicId: "notes", chatId: "notes" },
        readAt: Date.now(),
      },
    ),
  ];
  return {
    attention,
    recent,
    unreadCount: 2,
    attentionCount: 1,
    partial: false,
    hasOlder: false,
    hasOlderUnread: false,
    hasMoreAttention: false,
    status: "live",
  };
}

const feeds = new WeakMap<ComputerClient, NotificationFeed>();

/** The sample workspace's notices. They live as long as its connection. */
export function sampleFeed(computer: ComputerClient): NotificationFeed {
  const held = feeds.get(computer);
  if (held) return held;
  let state = sampleState();
  const listeners = new Set<() => void>();
  const set = (
    change: (row: MergedNotificationRow) => MergedNotificationRow | null,
  ) => {
    const rows = [...state.attention, ...state.recent].flatMap(
      (row) => change(row) ?? [],
    );
    const waiting = (row: MergedNotificationRow) =>
      row.readAt === null && row.severity === "needs_action";
    state = {
      ...state,
      attention: rows.filter(waiting),
      recent: rows
        .filter((row) => !waiting(row))
        .sort((a, b) => b.createdAt - a.createdAt),
      unreadCount: rows.filter((row) => row.readAt === null).length,
      attentionCount: rows.filter(waiting).length,
    };
    for (const listener of listeners) listener();
    return Promise.resolve();
  };
  const read = (row: MergedNotificationRow) =>
    row.readAt === null ? { ...row, readAt: Date.now() } : row;
  const feed: NotificationFeed = {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    loadOlder: () => Promise.resolve(),
    loadOlderUnread: () => Promise.resolve(),
    loadMoreAttention: () => Promise.resolve(),
    refresh: () => Promise.resolve(),
    markRead: (target) =>
      set((row) => (row.feedId === target.feedId ? read(row) : row)),
    markAllRead: () => set(read),
    clear: (target) =>
      set((row) => (row.feedId === target.feedId ? null : row)),
    clearAll: () => set(() => null),
  };
  feeds.set(computer, feed);
  return feed;
}
