import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type {
  HostNotificationEntry,
  HostNotificationsCloudFeedRow,
  HostNotificationsCloudFeedRowV112,
  HostNotificationsSummaryV110,
} from "@traycer/protocol/host/notifications/contracts";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createHostReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  ALL_NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from "@/lib/notifications/notification-category";
import {
  __resetAppLocalNotificationsStoreForTests,
  useAppLocalNotificationsStore,
  type AppLocalNotificationEntry,
} from "@/stores/notifications/app-local-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  openHostNotificationsStream,
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
  type HostNotificationsCloudLane,
} from "@/stores/notifications/host-notifications-store";
import {
  cloudNotificationFeedId,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import {
  appLocalFeedId,
  hostFeedId,
  otherOriginFeedId,
  notificationBellAccessibleLabel,
  useAttentionNotificationIds,
  useMergedNotificationRows,
  useMergedNotificationRow,
  useMergedNotificationUnreadCount,
  useNotificationBellState,
  useBlockingAttentionCount,
  useNotificationCenterHostState,
  useRecentNotificationIds,
  type NotificationBellState,
} from "@/stores/notifications/merged-notifications";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { DEFAULT_NOTIFICATION_NOTIFY } from "@/lib/notifications/notification-notify";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { collabInviteRow } from "./collab-invite-row-fixture";

const reconnectEngine = createHostReconnectEngine();

function useFeedIds(): readonly string[] {
  return useMergedNotificationRows().map((row) => row.feedId);
}

class NegotiatedCopyDeltaClient extends FakeStreamClient {
  override getMethodSchemaVersion(): { readonly major: 1; readonly minor: 9 } {
    return { major: 1, minor: 9 };
  }
}

const notificationFeedModeRef = vi.hoisted(() => ({
  value: "local",
}));

vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => {
  // Spread the real module: production reads the PARTITIONED_* floor constants
  // from here, and a factory that returns only the two hooks makes every one of
  // them a missing export - which surfaces as a failed RPC, not as a mock error.
  const actual =
    await importActual<
      typeof import("@/lib/notifications/notification-feed-mode")
    >();
  return {
    ...actual,
    useNotificationFeedMode: () => notificationFeedModeRef.value,
    useNotificationFeedModeSettling: () => false,
  };
});

const activeHostIdRef = vi.hoisted(() => ({
  value: null as string | null,
}));

const directoryRef = vi.hoisted(() => ({
  value: null as {
    findById: (hostId: string) => typeof mockLocalHostEntry | null;
  } | null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => activeHostIdRef.value,
}));

// The notification centre reads its host from `useNotificationResolveHost` (the local
// host that owns the streams), not from the app-wide active host. Projected
// from this suite's existing host ref so the scenario it was already
// describing is unchanged.
vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () => activeHostIdRef.value,
  useNotificationResolveHost: () => ({
    hostId: activeHostIdRef.value,
    client: null,
  }),
}));

vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-directory-entry")
    >();
  return {
    ...actual,
    useHostDirectoryEntry: (hostId: string) => {
      if (hostId.length === 0 || directoryRef.value === null) return null;
      return directoryRef.value.findById(hostId);
    },
  };
});

function hostPrompt(
  id: string,
  updatedAt: number,
  resolvedAt: number | null,
): HostNotificationEntry {
  return {
    id,
    updatedAt,
    readAt: null,
    kind: "approval.requested",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt,
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "approval",
      epicId: "epic-1",
      chatId: "chat-1",
      chatTitle: "Deploy checkout fix",
      taskTitle: "Checkout notifications",
      approvalId: id,
    },
  };
}

function hostInterview(
  id: string,
  updatedAt: number,
  resolvedAt: number | null,
  readAt: number | null,
): HostNotificationEntry {
  return {
    id,
    updatedAt,
    readAt,
    kind: "interview.requested",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt,
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "interview",
      epicId: "epic-1",
      chatId: "chat-1",
      chatTitle: "Deploy checkout fix",
      taskTitle: "Checkout notifications",
      interviewBlockId: "block-1",
    },
  };
}

function hostFailure(
  id: string,
  updatedAt: number,
  readAt: number | null,
): HostNotificationEntry {
  return {
    id,
    updatedAt,
    readAt,
    kind: "agent.stopped",
    sourceRef: id,
    severity: "failure",
    outcome: "errored",
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      agentName: "Deploy checkout fix",
      taskTitle: "Checkout notifications",
      outcome: "errored",
      code: "RATE_LIMIT",
    },
  };
}

function hostDone(
  id: string,
  updatedAt: number,
  readAt: number | null,
): HostNotificationEntry {
  return {
    id,
    updatedAt,
    readAt,
    kind: "agent.stopped",
    sourceRef: id,
    severity: "done",
    outcome: "completed",
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      agentName: "Deploy checkout fix",
      taskTitle: "Checkout notifications",
      outcome: "completed",
    },
  };
}

function cloudDone(
  entryId: string,
  createdAt: number,
  readAt: number | null,
): HostNotificationsCloudFeedRow {
  return {
    entryId,
    originHostId: "host-cloud",
    coalesceKey: "agent.stopped:chat-cloud",
    entry: {
      id: entryId,
      updatedAt: createdAt,
      readAt,
      kind: "agent.stopped",
      sourceRef: entryId,
      severity: "done",
      outcome: "completed",
      epicId: "epic-cloud",
      chatId: "chat-cloud",
      payload: {
        kind: "chat",
        epicId: "epic-cloud",
        chatId: "chat-cloud",
        outcome: "completed",
      },
    },
    presentation: { epicTitle: "Cloud epic", chatTitle: "Cloud chat" },
  };
}

function cloudFailure(
  entryId: string,
  createdAt: number,
  readAt: number | null,
): HostNotificationsCloudFeedRow {
  return {
    entryId,
    originHostId: "host-cloud",
    coalesceKey: "agent.stopped:chat-cloud",
    entry: {
      id: entryId,
      updatedAt: createdAt,
      readAt,
      kind: "agent.stopped",
      sourceRef: entryId,
      severity: "failure",
      outcome: "errored",
      epicId: "epic-cloud",
      chatId: "chat-cloud",
      payload: {
        kind: "chat",
        epicId: "epic-cloud",
        chatId: "chat-cloud",
        outcome: "errored",
      },
    },
    presentation: { epicTitle: "Cloud epic", chatTitle: "Cloud chat" },
  };
}

function appLocalEntry(
  id: string,
  updatedAt: number,
  readAt: number | null,
): AppLocalNotificationEntry {
  return {
    id,
    updatedAt,
    readAt,
    kind: "stream.transport.error",
    sourceRef: id,
    payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
    message: `Message ${id}`,
    detail: null,
    displayedUpdatedAt: null,
  };
}

/** An informational collaboration row: news about a task the person has. */
function applyHostSnapshot(
  entries: ReadonlyArray<HostNotificationEntry | HostNotificationFeedEntry>,
  summary: HostNotificationsSummaryV110,
): void {
  useHostNotificationsStore.getState().applySnapshot({
    attention: {
      entries: entries.filter(
        (item) =>
          item.readAt === null &&
          (item.severity === "needs_action" || item.severity === "failure"),
      ),
      nextCursor: null,
    },
    recent: { entries, nextCursor: null },
    summary,
  });
}

function v110Summary(
  bySeverity: NonNullable<HostNotificationsSummaryV110["bySeverity"]>,
): HostNotificationsSummaryV110 {
  return {
    unreadCount:
      bySeverity.info.unread +
      bySeverity.needs_action.unread +
      bySeverity.failure.unread +
      bySeverity.done.unread,
    attentionCount:
      bySeverity.info.attention +
      bySeverity.needs_action.attention +
      bySeverity.failure.attention +
      bySeverity.done.attention,
    bySeverity,
  };
}

function seedAppLocal(entries: ReadonlyArray<AppLocalNotificationEntry>): void {
  const store = useAppLocalNotificationsStore.getState();
  store.activateIdentity("user-test");
  for (const entry of entries) {
    store.upsert(entry);
  }
}

function seedCloudRows(
  rows: ReadonlyArray<HostNotificationsCloudFeedRowV112>,
): void {
  useCloudNotificationsStore.getState().applySnapshot({
    rows,
    summary: {
      totalCount: rows.length,
      unreadCount: rows.filter((row) => row.entry.readAt === null).length,
      attentionCount: rows.filter(
        (row) =>
          row.entry.readAt === null && row.entry.severity === "needs_action",
      ).length,
    },
    version: 1,
  });
}

function collabThreadRow(input: {
  readonly entryId: string;
  readonly updatedAt: number;
  readonly readAt: number | null;
}): HostNotificationsCloudFeedRowV112 {
  return {
    entryId: input.entryId,
    originHostId: "00000000-0000-0000-0000-000000000000",
    coalesceKey: `collab:comment:threadCreated:${input.entryId}`,
    entry: {
      id: input.entryId,
      updatedAt: input.updatedAt,
      readAt: input.readAt,
      kind: "collab.thread.created",
      sourceRef: null,
      severity: "info",
      outcome: "completed",
      epicId: "epic-1",
      chatId: null,
      payload: {
        kind: "collab_thread_created",
        epicId: "epic-1",
        artifactType: "spec",
        artifactId: "artifact-1",
        threadId: input.entryId,
        actorName: "Alice",
      },
    },
    presentation: { epicTitle: "Roadmap", chatTitle: null },
  };
}

function resetPopoverFilters(): void {
  useNotificationsPopoverStore.setState({
    open: false,
    unreadOnly: false,
    categories: ALL_NOTIFICATION_CATEGORIES,
  });
}

function partitionIds(
  attention: ReadonlyArray<string>,
  recent: ReadonlyArray<string>,
): {
  readonly attentionSet: Set<string>;
  readonly recentSet: Set<string>;
} {
  return {
    attentionSet: new Set(attention),
    recentSet: new Set(recent),
  };
}

describe("merged notification projection (Attention / Recent)", () => {
  beforeEach(() => {
    __resetHostNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    notificationFeedModeRef.value = "local";
    resetPopoverFilters();
    activeHostIdRef.value = mockLocalHostEntry.hostId;
    directoryRef.value = {
      findById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    };
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  // Equal timestamps must tie-break feedId ASC (matches SQLite id ASC); pre-fix DESC would reverse these.
  it("breaks timestamp ties by plane and then ascending feedId", () => {
    applyHostSnapshot(
      [hostDone("zebra", 100, null), hostDone("alpha", 100, null)],
      { unreadCount: 2, attentionCount: 0 },
    );
    seedAppLocal([appLocalEntry("mid", 100, null)]);
    notificationFeedModeRef.value = "cloud";
    seedCloudRows([
      collabThreadRow({ entryId: "beta", updatedAt: 100, readAt: null }),
    ]);

    const { result: all } = renderHook(() => useFeedIds());
    expect(all.current).toEqual([
      appLocalFeedId("mid"),
      hostFeedId("alpha"),
      hostFeedId("zebra"),
      cloudNotificationFeedId("beta"),
    ]);
  });

  it("stamps local interactive rows with their connected host origin", () => {
    applyHostSnapshot([hostPrompt("prompt-origin", 100, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });

    const { result } = renderHook(() =>
      useMergedNotificationRow(hostFeedId("prompt-origin")),
    );

    expect(result.current?.originHostId).toBe(mockLocalHostEntry.hostId);
  });

  it("places each row in exactly one of Attention or Recent", () => {
    applyHostSnapshot(
      [
        hostPrompt("prompt", 100, null),
        hostFailure("failure", 90, null),
        hostDone("done", 80, null),
      ],
      { unreadCount: 3, attentionCount: 2 },
    );
    seedAppLocal([appLocalEntry("app-fail", 70, null)]);
    notificationFeedModeRef.value = "cloud";
    seedCloudRows([
      collabThreadRow({ entryId: "global-1", updatedAt: 60, readAt: null }),
    ]);

    const { result: attention } = renderHook(() =>
      useAttentionNotificationIds(),
    );
    const { result: recent } = renderHook(() => useRecentNotificationIds());
    const { result: all } = renderHook(() => useFeedIds());

    const expected = [
      hostFeedId("prompt"),
      hostFeedId("failure"),
      hostFeedId("done"),
      appLocalFeedId("app-fail"),
      cloudNotificationFeedId("global-1"),
    ];
    expect(new Set(all.current)).toEqual(new Set(expected));

    const { attentionSet, recentSet } = partitionIds(
      attention.current,
      recent.current,
    );
    for (const id of expected) {
      const inAttention = attentionSet.has(id);
      const inRecent = recentSet.has(id);
      expect(inAttention || inRecent).toBe(true);
      expect(inAttention && inRecent).toBe(false);
    }

    expect(attention.current).toEqual([
      hostFeedId("prompt"),
      hostFeedId("failure"),
      appLocalFeedId("app-fail"),
    ]);
    expect(recent.current).toEqual([
      hostFeedId("done"),
      cloudNotificationFeedId("global-1"),
    ]);
  });

  it("keeps informational collaboration rows in Recent only", () => {
    notificationFeedModeRef.value = "cloud";
    seedCloudRows([
      collabThreadRow({ entryId: "g-unread", updatedAt: 50, readAt: null }),
      collabThreadRow({ entryId: "g-read", updatedAt: 40, readAt: 10 }),
    ]);

    const { result: attention } = renderHook(() =>
      useAttentionNotificationIds(),
    );
    const { result: recent } = renderHook(() => useRecentNotificationIds());

    expect(attention.current).toEqual([]);
    expect(recent.current).toEqual([
      cloudNotificationFeedId("g-unread"),
      cloudNotificationFeedId("g-read"),
    ]);
  });

  it("places an unread task invitation in Attention and moves it to Recent once read", () => {
    notificationFeedModeRef.value = "cloud";
    seedCloudRows([
      collabInviteRow({
        entryId: "invite-unread",
        epicId: "epic-1",
        readAt: null,
      }),
      collabInviteRow({ entryId: "invite-read", epicId: "epic-1", readAt: 10 }),
    ]);

    const { result: attention } = renderHook(() =>
      useAttentionNotificationIds(),
    );
    const { result: recent } = renderHook(() => useRecentNotificationIds());

    expect(attention.current).toEqual([
      cloudNotificationFeedId("invite-unread"),
    ]);
    expect(recent.current).toEqual([cloudNotificationFeedId("invite-read")]);
  });

  it("keeps an unread task invitation out of the blocking count: no agent is waiting", () => {
    applyHostSnapshot([hostPrompt("prompt", 100, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });
    notificationFeedModeRef.value = "cloud";
    seedCloudRows([
      collabInviteRow({ entryId: "invite", epicId: "epic-1", readAt: null }),
    ]);

    const { result } = renderHook(() => ({
      attention: useAttentionNotificationIds(),
      blocking: useBlockingAttentionCount(),
    }));

    expect(result.current.attention).toEqual([
      hostFeedId("prompt"),
      cloudNotificationFeedId("invite"),
    ]);
    expect(result.current.blocking).toBe(1);
  });

  it("keeps resolved prompts in Attention until their notification is read", () => {
    applyHostSnapshot([hostInterview("interview", 100, null, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });

    const { result: attention } = renderHook(() =>
      useAttentionNotificationIds(),
    );
    const { result: recent } = renderHook(() => useRecentNotificationIds());
    const { result: row } = renderHook(() =>
      useMergedNotificationRow(hostFeedId("interview")),
    );

    expect(attention.current).toEqual([hostFeedId("interview")]);
    expect(recent.current).toEqual([]);
    expect(row.current?.createdAt).toBe(100);
    expect(row.current?.resolvedAt).toBeNull();

    act(() => {
      applyHostSnapshot([hostInterview("interview", 100, 500, null)], {
        unreadCount: 1,
        attentionCount: 1,
      });
    });

    expect(attention.current).toEqual([hostFeedId("interview")]);
    expect(recent.current).toEqual([]);
    expect(row.current?.createdAt).toBe(100);
    expect(row.current?.resolvedAt).toBe(500);

    act(() => {
      applyHostSnapshot([hostInterview("interview", 100, 500, 600)], {
        unreadCount: 0,
        attentionCount: 0,
      });
    });

    expect(attention.current).toEqual([]);
    expect(recent.current).toEqual([hostFeedId("interview")]);
  });

  it("moves unread failures to Recent when readAt is set (original timestamps preserved)", () => {
    applyHostSnapshot([hostFailure("fail", 42, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });
    seedAppLocal([appLocalEntry("app-fail", 33, null)]);

    const { result: attention } = renderHook(() =>
      useAttentionNotificationIds(),
    );
    const { result: recent } = renderHook(() => useRecentNotificationIds());
    const { result: hostRow } = renderHook(() =>
      useMergedNotificationRow(hostFeedId("fail")),
    );
    const { result: appRow } = renderHook(() =>
      useMergedNotificationRow(appLocalFeedId("app-fail")),
    );

    expect(attention.current).toEqual([
      hostFeedId("fail"),
      appLocalFeedId("app-fail"),
    ]);
    expect(recent.current).toEqual([]);
    expect(hostRow.current?.createdAt).toBe(42);
    expect(appRow.current?.createdAt).toBe(33);

    act(() => {
      applyHostSnapshot([hostFailure("fail", 42, 999)], {
        unreadCount: 0,
        attentionCount: 0,
      });
      useAppLocalNotificationsStore.getState().markAsRead("app-fail", 888);
    });

    expect(attention.current).toEqual([]);
    expect(recent.current).toEqual([
      hostFeedId("fail"),
      appLocalFeedId("app-fail"),
    ]);
    expect(hostRow.current?.createdAt).toBe(42);
    expect(hostRow.current?.readAt).toBe(999);
    expect(appRow.current?.createdAt).toBe(33);
    expect(appRow.current?.readAt).toBe(888);
  });

  it("orders Attention blocking-first regardless of relative timestamps", () => {
    applyHostSnapshot(
      [
        hostFailure("newer-failure", 1_000, null),
        hostPrompt("older-prompt", 10, null),
        hostFailure("mid-failure", 500, null),
        hostInterview("mid-prompt", 200, null, null),
      ],
      { unreadCount: 4, attentionCount: 4 },
    );
    seedAppLocal([appLocalEntry("app-fail", 2_000, null)]);

    const { result } = renderHook(() => useAttentionNotificationIds());

    expect(result.current).toEqual([
      hostFeedId("mid-prompt"),
      hostFeedId("older-prompt"),
      appLocalFeedId("app-fail"),
      hostFeedId("newer-failure"),
      hostFeedId("mid-failure"),
    ]);
  });
});

describe("local-mode unread count", () => {
  beforeEach(() => {
    __resetHostNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    notificationFeedModeRef.value = "local";
    activeHostIdRef.value = mockLocalHostEntry.hostId;
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps counting the host rows it lists after a disconnect nulls the host summary", () => {
    applyHostSnapshot(
      [hostPrompt("prompt", 200, null), hostDone("done", 100, null)],
      { unreadCount: 2, attentionCount: 1 },
    );
    seedAppLocal([appLocalEntry("app-fail", 10, null)]);

    const { result } = renderHook(() => ({
      ids: useFeedIds(),
      unreadCount: useMergedNotificationUnreadCount(),
    }));
    expect(result.current.unreadCount).toBe(2);

    act(() => {
      useHostNotificationsStore.getState().setConnectionStatus("connecting");
    });

    expect(result.current.ids).toEqual([
      hostFeedId("prompt"),
      hostFeedId("done"),
      appLocalFeedId("app-fail"),
    ]);
    expect(result.current.unreadCount).toBe(2);
  });
});

describe("cloud feed projection authority", () => {
  beforeEach(() => {
    __resetHostNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    useSettingsStore.setState({
      notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
    });
    notificationFeedModeRef.value = "cloud";
    activeHostIdRef.value = mockLocalHostEntry.hostId;
    directoryRef.value = {
      findById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    };
  });

  afterEach(() => {
    cleanup();
    notificationFeedModeRef.value = "local";
    useCloudNotificationsStore.getState().reset();
  });

  function fromServingHost(
    row: HostNotificationsCloudFeedRow,
  ): HostNotificationsCloudFeedRow {
    return { ...row, originHostId: mockLocalHostEntry.hostId };
  }

  function cloudPrompt(
    entryId: string,
    createdAt: number,
  ): HostNotificationsCloudFeedRow {
    const done = cloudDone(entryId, createdAt, null);
    return {
      ...done,
      coalesceKey: `approval.requested:${entryId}`,
      entry: {
        ...done.entry,
        kind: "approval.requested",
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
      },
    };
  }

  function deliverCloud(
    rows: ReadonlyArray<HostNotificationsCloudFeedRowV112>,
    summary: { unreadCount: number; attentionCount: number },
  ): void {
    useCloudNotificationsStore.getState().applySnapshot({
      rows,
      summary: { totalCount: rows.length, ...summary },
      version: 7,
    });
  }

  function cloudLaneReconnects(): void {
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
  }

  /** What the feed stream reports to a host on `feed.subscribe@1.9`. */
  function reportCopyVersion(copyVersion: number): void {
    useHostNotificationsStore.setState({ copyReport: copyVersion });
  }

  function deliverCopyDelta(
    rows: ReadonlyArray<HostNotificationEntry>,
    copyVersion: number,
  ): void {
    useHostNotificationsStore.getState().applyCopyDelta({
      rows: [...rows],
      patches: [],
      hiddenIds: [],
      copyVersion,
    });
  }

  function renderCenter() {
    return renderHook(() => ({
      ids: useFeedIds(),
      attention: useAttentionNotificationIds(),
      unreadCount: useMergedNotificationUnreadCount(),
      bell: useNotificationBellState(),
      hostState: useNotificationCenterHostState(),
    }));
  }

  it("keeps a carried invitation, mention and reply once across local clear and reconnect", () => {
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, info: true },
    });
    resetPopoverFilters();
    const invite = collabInviteRow({
      entryId: "carried",
      epicId: "epic-1",
      readAt: null,
    });
    const mention = collabThreadRow({
      entryId: "mention",
      updatedAt: 30,
      readAt: null,
    });
    const reply: HostNotificationsCloudFeedRowV112 = {
      ...mention,
      entryId: "reply",
      coalesceKey: "collab:comment:commentAdded:mention",
      entry: {
        readAt: null,
        sourceRef: null,
        severity: "info",
        outcome: "completed",
        epicId: "epic-1",
        chatId: null,
        id: "reply",
        updatedAt: 40,
        kind: "collab.comment.added",
        payload: {
          kind: "collab_comment_added",
          epicId: "epic-1",
          actorName: "Bob",
          artifactType: "spec",
          artifactId: "artifact-1",
          threadId: "mention",
        },
      },
    };
    const cloud = useCloudNotificationsStore.getState();
    const local = hostDone("local", 10, null);
    applyHostSnapshot([local], { unreadCount: 1, attentionCount: 0 });
    cloud.applySnapshot({
      rows: [invite],
      version: 1,
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
    });
    const { result } = renderHook(() => ({
      rows: useMergedNotificationRows(),
      count: useMergedNotificationUnreadCount(),
      bell: useNotificationBellState(),
    }));
    expect(result.current.count).toBe(2);
    act(() => {
      cloud.applySnapshot({
        rows: [reply, mention, invite],
        version: 2,
        summary: { totalCount: 3, unreadCount: 3, attentionCount: 1 },
      });
    });
    expect(result.current.count).toBe(4);
    expect(result.current.bell).toEqual({ kind: "attention", count: 1 });
    act(() => cloud.markReadLocally("carried", 50));
    expect(result.current.count).toBe(3);
    expect(result.current.bell).toEqual({ kind: "quietDot" });
    act(() => {
      const host = useHostNotificationsStore.getState();
      host.clearAllLocally(60, host.snapshotEpoch);
      applyHostSnapshot([], { unreadCount: 0, attentionCount: 0 });
      cloudLaneReconnects();
    });
    expect(result.current.count).toBe(2);
    const read = collabInviteRow({
      entryId: "carried",
      epicId: "epic-1",
      readAt: 50,
    });
    act(() => {
      cloud.applySnapshot({
        rows: [reply, mention, read],
        version: 3,
        summary: { totalCount: 3, unreadCount: 2, attentionCount: 0 },
      });
    });
    expect(result.current.rows.map((row) => [row.feedId, row.title])).toEqual([
      [cloudNotificationFeedId("reply"), "Roadmap"],
      [cloudNotificationFeedId("mention"), "Roadmap"],
      [cloudNotificationFeedId("carried"), "Roadmap"],
    ]);
    expect(result.current.count).toBe(2);
    expect(result.current.bell).toEqual({ kind: "quietDot" });
  });

  it("counts invitations on two tasks until read and keeps the read rows in Recent", () => {
    resetPopoverFilters();
    const store = useCloudNotificationsStore.getState();
    const carried = { entryId: "carried", epicId: "epic-1" };
    const live = { entryId: "live", epicId: "epic-2" };
    store.applySnapshot({
      rows: [
        collabInviteRow({ ...carried, readAt: null }),
        collabInviteRow({ ...live, readAt: null }),
      ],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
      version: 1,
    });
    const { result } = renderHook(() => ({
      bell: useNotificationBellState(),
      unread: useMergedNotificationUnreadCount(),
      attention: useAttentionNotificationIds(),
      recent: useRecentNotificationIds(),
    }));
    expect(result.current.bell).toEqual({ kind: "attention", count: 2 });
    expect(result.current.unread).toBe(2);
    act(() => {
      useSettingsStore.setState({
        notificationNotify: {
          ...DEFAULT_NOTIFICATION_NOTIFY,
          needs_action: false,
        },
      });
    });
    expect(result.current.bell).toEqual({ kind: "clear" });
    expect(result.current.unread).toBe(2);

    act(() => {
      useSettingsStore.setState({
        notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
      });
      store.markReadLocally(carried.entryId, 30);
    });
    expect(result.current).toEqual({
      bell: { kind: "attention", count: 1 },
      unread: 1,
      attention: [cloudNotificationFeedId(live.entryId)],
      recent: [cloudNotificationFeedId(carried.entryId)],
    });
    act(() => store.markAllReadLocally(40));
    expect(result.current.unread).toBe(0);
    expect(result.current.bell).toEqual({ kind: "clear" });
    const read = result.current;
    expect(new Set(read.recent)).toEqual(
      new Set([
        cloudNotificationFeedId(carried.entryId),
        cloudNotificationFeedId(live.entryId),
      ]),
    );
    act(() => {
      store.applySnapshot({
        rows: [
          collabInviteRow({ ...carried, readAt: 30 }),
          collabInviteRow({ ...live, readAt: 40 }),
        ],
        summary: { totalCount: 2, unreadCount: 0, attentionCount: 0 },
        version: 2,
      });
    });
    expect(result.current).toEqual(read);
  });

  it("lists an older host's rows as released beside the cloud, app-local and collaboration rows, newest first", () => {
    deliverCloud(
      [
        fromServingHost(cloudDone("entry-cloud", 95, null)),
        collabThreadRow({
          entryId: "collab-thread",
          updatedAt: 80,
          readAt: null,
        }),
      ],
      {
        unreadCount: 2,
        attentionCount: 0,
      },
    );
    // No copy version reported: the host serves its projection as released.
    applyHostSnapshot(
      [hostDone("local-host", 100, null), hostDone("older-host", 50, null)],
      { unreadCount: 2, attentionCount: 0 },
    );
    seedAppLocal([appLocalEntry("local-app", 90, null)]);

    const { result } = renderCenter();

    expect(result.current.ids).toEqual([
      hostFeedId("local-host"),
      cloudNotificationFeedId("entry-cloud"),
      appLocalFeedId("local-app"),
      cloudNotificationFeedId("collab-thread"),
      hostFeedId("older-host"),
    ]);
    // The cloud row, both host rows and the comment; the app-local row is
    // listed but not counted.
    expect(result.current.unreadCount).toBe(4);
    expect(result.current.bell).toEqual({ kind: "quietDot" });
    expect(result.current.hostState.isPartial).toBe(false);
  });

  it("keeps the cloud count through a brief reconnect while the host's opening snapshot holds a row the cloud let go of", () => {
    deliverCloud([cloudDone("entry-cloud", 1_000, 1_001)], {
      unreadCount: 0,
      attentionCount: 0,
    });
    cloudLaneReconnects();
    // The stream opens on the complete projection; the copy's version is
    // reported, and the delta for it is not here yet.
    applyHostSnapshot([hostPrompt("stale-prompt", 100, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });
    reportCopyVersion(7);

    const { result } = renderCenter();

    expect(result.current.ids).toEqual([
      cloudNotificationFeedId("entry-cloud"),
    ]);
    expect(result.current.attention).toEqual([]);
    expect(result.current.unreadCount).toBe(0);
    expect(result.current.bell).toEqual({ kind: "clear" });

    // The delta for the copy: the cloud let the prompt go, so it is not sent.
    act(() => {
      deliverCopyDelta([], 7);
    });

    expect(result.current.ids).toEqual([
      cloudNotificationFeedId("entry-cloud"),
    ]);
    expect(result.current.unreadCount).toBe(0);
    expect(result.current.bell).toEqual({ kind: "clear" });
  });

  it("drops a superseded delta's hides once a newer copy holds the row it added", () => {
    deliverCloud([], { unreadCount: 0, attentionCount: 0 });
    cloudLaneReconnects();
    // At version 7 the host adds approval H, and hides H's cloud entry id in
    // case the copy already holds it.
    reportCopyVersion(7);
    useHostNotificationsStore.getState().applyCopyDelta({
      rows: [hostPrompt("approval-local", 100, null)],
      patches: [],
      hiddenIds: ["approval-cloud"],
      copyVersion: 7,
    });

    const { result } = renderHook(() => ({
      attention: useAttentionNotificationIds(),
      unreadCount: useMergedNotificationUnreadCount(),
      bell: useNotificationBellState(),
      cloudRow: useMergedNotificationRow(
        cloudNotificationFeedId("approval-cloud"),
      ),
    }));

    expect(result.current.attention).toEqual([hostFeedId("approval-local")]);
    expect(result.current.unreadCount).toBe(1);
    expect(result.current.bell).toEqual({ kind: "attention", count: 1 });

    // The cloud then delivers version 8 holding H; the host has not yet sent
    // a frame for it.
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [fromServingHost(cloudPrompt("approval-cloud", 100))],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 8,
      });
    });

    // H shows once, from the copy: the old frame's rows no longer count, and
    // its hide no longer strips the copy.
    expect(result.current.attention).toEqual([
      cloudNotificationFeedId("approval-cloud"),
    ]);
    expect(result.current.cloudRow).not.toBeNull();
    expect(result.current.unreadCount).toBe(1);
    expect(result.current.bell).toEqual({ kind: "attention", count: 1 });
  });

  it("resolves a notification host row only while the list shows it", () => {
    deliverCloud([], { unreadCount: 0, attentionCount: 0 });
    cloudLaneReconnects();
    applyHostSnapshot([hostPrompt("approval-local", 100, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });

    const { result, rerender } = renderHook(() => ({
      ids: useFeedIds(),
      row: useMergedNotificationRow(hostFeedId("approval-local")),
    }));

    // Released: nothing reported, so the snapshot's row is listed.
    expect(result.current.ids).toEqual([hostFeedId("approval-local")]);
    expect(result.current.row?.feedId).toBe(hostFeedId("approval-local"));

    // Version 7 reported, and its delta not here yet: awaiting.
    act(() => {
      reportCopyVersion(7);
    });
    expect(result.current.ids).toEqual([]);
    expect(result.current.row).toBeNull();

    act(() => {
      deliverCopyDelta([hostPrompt("approval-local", 100, null)], 7);
    });
    expect(result.current.ids).toEqual([hostFeedId("approval-local")]);
    expect(result.current.row?.feedId).toBe(hostFeedId("approval-local"));

    // The copy moves to version 8 before the host's next delta.
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [],
        summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
        version: 8,
      });
    });
    expect(result.current.ids).toEqual([]);
    expect(result.current.row).toBeNull();

    // Local mode lists the host's rows whatever was reported.
    notificationFeedModeRef.value = "local";
    rerender();
    expect(result.current.ids).toContain(hostFeedId("approval-local"));
    expect(result.current.row?.feedId).toBe(hostFeedId("approval-local"));
  });

  it("counts and lists a host prompt made after the cloud lane stopped from the delta for the copy, whatever any clock reads", () => {
    // The stale prompt is newer than the copy's row from another host, and
    // the new one older: no clock decides, the delta does.
    deliverCloud(
      [
        fromServingHost(cloudDone("entry-cloud", 1_000, 1_001)),
        cloudDone("other-host", 5_000, 5_001),
      ],
      { unreadCount: 0, attentionCount: 0 },
    );
    cloudLaneReconnects();
    applyHostSnapshot(
      [
        hostPrompt("new-prompt", 500, null),
        hostPrompt("stale-prompt", 6_000, null),
      ],
      { unreadCount: 2, attentionCount: 2 },
    );
    reportCopyVersion(7);
    deliverCopyDelta([hostPrompt("new-prompt", 500, null)], 7);

    const { result } = renderCenter();

    expect(result.current.attention).toEqual([hostFeedId("new-prompt")]);
    expect(result.current.ids).not.toContain(hostFeedId("stale-prompt"));
    expect(result.current.unreadCount).toBe(1);
    expect(result.current.bell).toEqual({ kind: "attention", count: 1 });
  });

  it("counts every host prompt as released from a host older than copy deltas", () => {
    // This client's lane is up; an older host's own lane is not, so it
    // serves its complete projection beside it: released behaviour, which
    // no clock can make exact.
    deliverCloud([fromServingHost(cloudDone("entry-cloud", 1_000, 1_001))], {
      unreadCount: 0,
      attentionCount: 0,
    });
    applyHostSnapshot(
      [
        hostPrompt("new-prompt", 2_000, null),
        hostPrompt("older-prompt", 500, null),
      ],
      { unreadCount: 2, attentionCount: 2 },
    );

    const { result } = renderCenter();

    expect(result.current.attention).toEqual([
      hostFeedId("new-prompt"),
      hostFeedId("older-prompt"),
    ]);
    expect(result.current.unreadCount).toBe(2);
    expect(result.current.bell).toEqual({ kind: "attention", count: 2 });
  });

  it("uses host B's copy delta to hide its copied approval from the bell and list", () => {
    const copiedApproval = {
      ...cloudPrompt("approval-b", 10),
      originHostId: "host-b",
    };
    deliverCloud([copiedApproval], { unreadCount: 1, attentionCount: 1 });
    cloudLaneReconnects();
    useHostNotificationsStore.getState().setOriginReport("host-b", 7);
    useHostNotificationsStore.getState().applyOriginCopyDelta("host-b", {
      rows: [],
      patches: [],
      hiddenIds: ["approval-b"],
      copyVersion: 7,
    });

    const { result } = renderCenter();

    expect(result.current.ids).not.toContain("cloud:approval-b");
    expect(result.current.unreadCount).toBe(0);
    expect(result.current.bell).toEqual({ kind: "clear" });
  });

  it("returns host B's copied row to the list and bell when its delta slice drops", () => {
    const copiedFailure = {
      ...cloudFailure("failure-copy", 20, null),
      originHostId: "host-b",
    };
    deliverCloud([copiedFailure], { unreadCount: 1, attentionCount: 1 });
    cloudLaneReconnects();
    useHostNotificationsStore.getState().setOriginReport("host-b", 7);
    useHostNotificationsStore.getState().applyOriginCopyDelta("host-b", {
      rows: [],
      patches: [],
      hiddenIds: ["failure-copy"],
      copyVersion: 7,
    });

    const { result } = renderCenter();
    expect(result.current.ids).not.toContain("cloud:failure-copy");
    expect(result.current.unreadCount).toBe(0);
    expect(result.current.bell).toEqual({ kind: "clear" });

    act(() => {
      useHostNotificationsStore.getState().dropOrigin("host-b");
    });

    expect(result.current.ids).toContain("cloud:failure-copy");
    expect(result.current.unreadCount).toBe(1);
    expect(result.current.bell).toEqual({ kind: "attention", count: 1 });
  });

  it("lists and counts a failure row from host B's accepted origin delta", () => {
    deliverCloud([], { unreadCount: 0, attentionCount: 0 });
    cloudLaneReconnects();
    useHostNotificationsStore.getState().setOriginReport("host-b", 7);
    useHostNotificationsStore.getState().applyOriginCopyDelta("host-b", {
      rows: [hostFailure("failure-b", 20, null)],
      patches: [],
      hiddenIds: [],
      copyVersion: 7,
    });

    const { result } = renderCenter();

    expect(result.current.ids).toContain(
      otherOriginFeedId("host-b", "failure-b"),
    );
    expect(result.current.unreadCount).toBe(1);
    expect(result.current.bell).toEqual({ kind: "attention", count: 1 });
  });

  it("keeps a switched-off Failure from host B listed and unread without lighting the bell", () => {
    deliverCloud([], { unreadCount: 0, attentionCount: 0 });
    cloudLaneReconnects();
    useHostNotificationsStore.getState().setOriginReport("host-b", 7);
    useHostNotificationsStore.getState().applyOriginCopyDelta("host-b", {
      rows: [hostFailure("failure-b-muted", 20, null)],
      patches: [],
      hiddenIds: [],
      copyVersion: 7,
    });
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, failure: false },
    });

    const { result } = renderCenter();

    expect(result.current.ids).toContain(
      otherOriginFeedId("host-b", "failure-b-muted"),
    );
    expect(result.current.unreadCount).toBe(1);
    expect(result.current.bell).toEqual({ kind: "clear" });

    act(() => {
      useSettingsStore.setState({
        notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
      });
    });
    expect(result.current.bell).toEqual({ kind: "attention", count: 1 });
  });

  it("subtracts only switched-off joined copy rows from the cloud summary", () => {
    const failure = cloudFailure("joined-failure", 30, null);
    const done = cloudDone("joined-done", 20, null);
    const patchedDone = cloudDone("joined-done-b", 10, null);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [failure, done, patchedDone],
      summary: { totalCount: 3, unreadCount: 3, attentionCount: 1 },
      version: 7,
    });
    cloudLaneReconnects();
    reportCopyVersion(7);
    act(() => {
      useHostNotificationsStore.getState().applyCopyDelta({
        rows: [],
        patches: [],
        hiddenIds: ["joined-done"],
        copyVersion: 7,
      });
      useHostNotificationsStore.getState().setOriginReport("host-b", 7);
      useHostNotificationsStore.getState().applyOriginCopyDelta("host-b", {
        rows: [],
        patches: [{ entryId: "joined-done-b", readAt: 40, resolvedAt: null }],
        hiddenIds: [],
        copyVersion: 7,
      });
    });
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, failure: false },
    });

    const { result } = renderCenter();
    const { result: patchedDoneRow } = renderHook(() =>
      useMergedNotificationRow(cloudNotificationFeedId("joined-done-b")),
    );

    expect(result.current.ids).toContain(
      cloudNotificationFeedId("joined-failure"),
    );
    expect(result.current.ids).not.toContain(
      cloudNotificationFeedId("joined-done"),
    );
    expect(result.current.ids).toContain(
      cloudNotificationFeedId("joined-done-b"),
    );
    expect(patchedDoneRow.current?.readAt).toBe(40);
    expect(result.current.bell).toEqual({ kind: "clear" });

    act(() => {
      useSettingsStore.setState({
        notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
      });
    });
    expect(result.current.bell).toEqual({ kind: "attention", count: 1 });
  });

  it("filters the notification host summary and host B delta once each", () => {
    deliverCloud([], { unreadCount: 0, attentionCount: 0 });
    cloudLaneReconnects();
    applyHostSnapshot(
      [hostFailure("local-failure", 30, null)],
      v110Summary({
        info: { unread: 0, attention: 0 },
        needs_action: { unread: 0, attention: 0 },
        failure: { unread: 1, attention: 1 },
        done: { unread: 0, attention: 0 },
      }),
    );
    useHostNotificationsStore.getState().setOriginReport("host-b", 7);
    useHostNotificationsStore.getState().applyOriginCopyDelta("host-b", {
      rows: [hostFailure("remote-failure", 20, null)],
      patches: [],
      hiddenIds: [],
      copyVersion: 7,
    });
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, failure: false },
    });

    const { result } = renderCenter();

    expect(result.current.ids).toContain(hostFeedId("local-failure"));
    expect(result.current.ids).toContain(
      otherOriginFeedId("host-b", "remote-failure"),
    );
    expect(result.current.unreadCount).toBe(2);
    expect(result.current.bell).toEqual({ kind: "clear" });

    act(() => {
      useSettingsStore.setState({
        notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
      });
    });
    expect(result.current.bell).toEqual({ kind: "attention", count: 2 });
  });

  it("returns the notification host to the copy when its delta stream closes", () => {
    const copiedPrompt = {
      ...cloudPrompt("copy-approval-a", 10),
      originHostId: mockLocalHostEntry.hostId,
      entry: {
        ...cloudPrompt("copy-approval-a", 10).entry,
        resolvedAt: 30,
      },
    };
    deliverCloud([copiedPrompt], { unreadCount: 0, attentionCount: 0 });
    cloudLaneReconnects();
    const lane: HostNotificationsCloudLane = {
      serving: () => false,
      copyVersion: () => 7,
      subscribe: () => () => undefined,
    };
    const client = new NegotiatedCopyDeltaClient(true);
    const close = openHostNotificationsStream(reconnectEngine, client, null, {
      windowId: "projection-delta-loss",
      now: () => 123,
      displayChannelEmission: () => undefined,
      onFeedFrame: () => undefined,
      onPresenceChanged: () => undefined,
      onStreamOpened: () => undefined,
      cloudLane: lane,
      role: {
        kind: "notificationHost",
        hostId: mockLocalHostEntry.hostId,
      },
    });
    client.sessions[0].emit(
      {
        kind: "copyDelta",
        hasBinaryPayload: false,
        rows: [hostFailure("delta-failure-a", 20, null)],
        patches: [],
        hiddenIds: ["copy-approval-a"],
        copyVersion: 7,
      },
      null,
    );

    const { result } = renderCenter();
    expect(result.current.ids).toContain(hostFeedId("delta-failure-a"));
    expect(result.current.unreadCount).toBe(1);

    act(() => {
      client.sessions[0].emitStatus("closed");
    });

    expect(result.current.ids).not.toContain(hostFeedId("delta-failure-a"));
    expect(result.current.ids).toContain(
      cloudNotificationFeedId("copy-approval-a"),
    );
    expect(result.current.unreadCount).toBe(0);
    expect(result.current.bell).toEqual({ kind: "clear" });
    close();
  });

  it("counts a cold start's host rows from the delta for the replica page's version", () => {
    useCloudNotificationsStore.getState().seedFromReplica({
      sourceGeneration: 5,
      accountId: "user-test",
      rows: [cloudDone("entry-cloud", 5_000, 5_001)],
      summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
    });
    expect(useCloudNotificationsStore.getState().copyVersion).toBe(5);
    applyHostSnapshot(
      [
        hostPrompt("new-prompt", 6_000, null),
        hostPrompt("stale-prompt", 100, null),
      ],
      { unreadCount: 2, attentionCount: 2 },
    );
    reportCopyVersion(5);
    deliverCopyDelta([hostPrompt("new-prompt", 6_000, null)], 5);

    const { result } = renderCenter();

    expect(result.current.attention).toEqual([hostFeedId("new-prompt")]);
    expect(result.current.bell).toEqual({ kind: "attention", count: 1 });
  });

  it("keeps every host row an empty cloud copy does not hold", () => {
    // Retention trims only above its cap, so an empty copy has removed
    // nothing the host could still hold.
    deliverCloud([], { unreadCount: 0, attentionCount: 0 });
    cloudLaneReconnects();
    applyHostSnapshot([hostPrompt("host-prompt", 100, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });

    const { result } = renderCenter();

    expect(result.current.attention).toEqual([hostFeedId("host-prompt")]);
    expect(result.current.bell).toEqual({ kind: "attention", count: 1 });
  });

  it("keeps counting the host rows it lists after the host disconnects", () => {
    deliverCloud([fromServingHost(cloudDone("entry-cloud", 1_000, 1_001))], {
      unreadCount: 0,
      attentionCount: 0,
    });
    applyHostSnapshot([hostPrompt("new-prompt", 2_000, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });

    const { result } = renderCenter();
    // A disconnect keeps the rendered rows and degrades only the summary.
    act(() => {
      useHostNotificationsStore.getState().setConnectionStatus("connecting");
    });

    expect(result.current.attention).toEqual([hostFeedId("new-prompt")]);
    expect(result.current.unreadCount).toBe(1);
    expect(result.current.bell).toEqual({ kind: "attention", count: 1 });
  });

  it("lists app-local rows without counting them", () => {
    deliverCloud([], { unreadCount: 0, attentionCount: 0 });
    seedAppLocal([appLocalEntry("app-fail", 10, null)]);

    const { result } = renderCenter();

    expect(result.current.ids).toEqual([appLocalFeedId("app-fail")]);
    expect(result.current.unreadCount).toBe(0);
    expect(result.current.bell).toEqual({ kind: "clear" });
  });

  it("reads the cloud count before the host summary lands, and marks the center partial", () => {
    deliverCloud([cloudDone("entry-cloud", 7, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });

    const { result } = renderCenter();

    expect(result.current.unreadCount).toBe(1);
    expect(result.current.bell).toEqual({ kind: "quietDot" });
    expect(result.current.hostState.isPartial).toBe(true);
  });

  it("counts the listed host rows, not app-local ones, but reads the bell unknown until the cloud summary lands", () => {
    applyHostSnapshot([hostPrompt("local-prompt", 200, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });
    seedAppLocal([appLocalEntry("app-fail", 10, null)]);

    const { result } = renderCenter();

    expect(result.current.ids).toEqual([
      hostFeedId("local-prompt"),
      appLocalFeedId("app-fail"),
    ]);
    expect(result.current.unreadCount).toBe(1);
    // Rows other hosts hold may be waiting in the cloud, so the bell does
    // not claim an exact number.
    expect(result.current.bell).toEqual({ kind: "unknown" });
  });

  it("never keeps the attention bell after optimistically marking every cloud failure read", () => {
    const failure = cloudFailure("entry-failure", 7, null);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [failure],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      version: 7,
    });
    const { result } = renderHook(() => useNotificationBellState());
    expect(result.current).toEqual({ kind: "attention", count: 1 });

    act(() => {
      useCloudNotificationsStore.getState().markAllReadLocally(8);
    });

    expect(result.current).toEqual({ kind: "clear" });
  });

  it("keys a row by entryId alone - originHostId is display metadata, not identity", () => {
    const cloud = cloudDone("entry-cloud", 7, null);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloud],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 7,
    });

    const { result } = renderHook(() =>
      useMergedNotificationRow(cloudNotificationFeedId("entry-cloud")),
    );

    // The feed id embeds no host, so the same entry resolves whichever host
    // relays it - and a mutation for it addresses the entry, never the host.
    expect(result.current?.feedId).toBe("cloud:entry-cloud");
    expect(result.current?.originHostId).toBe("host-cloud");
  });

  it("surfaces a reopened entry as its own unread row while the entry it superseded disappears", () => {
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, 500)],
      summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
      version: 7,
    });
    const { result } = renderHook(() => ({
      ids: useFeedIds(),
      superseded: useMergedNotificationRow(cloudNotificationFeedId("entry-a")),
      reopened: useMergedNotificationRow(cloudNotificationFeedId("entry-b")),
    }));
    expect(result.current.superseded?.readAt).toBe(500);

    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDone("entry-b", 2, null)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 8,
      });
    });

    // Nothing was un-read: the read marker still belongs to `entry-a`, which
    // is simply no longer visible. The reopen is a different entry with its
    // own null markers, so it is unread by construction.
    expect(result.current.ids).toEqual([cloudNotificationFeedId("entry-b")]);
    expect(result.current.reopened?.readAt).toBeNull();
    expect(result.current.superseded).toBeNull();
  });

  it("orders Recent by recency across planes, not by plane - a fresh cloud row beats a stale local row and vice versa", () => {
    const now = Date.now();
    const oneDayMs = 24 * 60 * 60 * 1_000;
    applyHostSnapshot(
      [
        hostDone("host-week-old", now - 7 * oneDayMs, null),
        hostDone("host-today", now - 1_000, null),
      ],
      { unreadCount: 2, attentionCount: 0 },
    );
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [
        cloudDone("cloud-today", now, null),
        cloudDone("cloud-yesterday", now - oneDayMs, null),
        // This host's newest cloud row predates both of its rows below, so
        // the cloud copy holds neither.
        fromServingHost(cloudDone("cloud-serving", now - 8 * oneDayMs, 1)),
      ],
      summary: { totalCount: 3, unreadCount: 2, attentionCount: 0 },
      version: 9,
    });

    const { result } = renderHook(() => useRecentNotificationIds());

    // Newest first purely by createdAt across planes: today's cloud row beats
    // last week's local row (cloud-over-local), and today's local row beats
    // yesterday's cloud row (local-over-cloud) - both driven by recency alone,
    // never by which plane a row belongs to.
    expect(result.current).toEqual([
      cloudNotificationFeedId("cloud-today"),
      hostFeedId("host-today"),
      cloudNotificationFeedId("cloud-yesterday"),
      hostFeedId("host-week-old"),
      cloudNotificationFeedId("cloud-serving"),
    ]);
  });

  it("orders Attention within the same severity tier by recency across planes - a newer cloud row precedes an older local row", () => {
    applyHostSnapshot([hostPrompt("local-prompt-old", 100, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });
    const cloudPromptRowBase = cloudDone("cloud-prompt-new", 200, null);
    const cloudPromptRow: HostNotificationsCloudFeedRow = {
      ...cloudPromptRowBase,
      entry: {
        ...cloudPromptRowBase.entry,
        kind: "approval.requested",
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
        readAt: null,
      },
      coalesceKey: "approval.requested:cloud-prompt-new",
    };
    useCloudNotificationsStore.getState().applySnapshot({
      // This host's newest cloud row predates its prompt.
      rows: [
        cloudPromptRow,
        fromServingHost(cloudDone("cloud-serving", 50, 51)),
      ],
      summary: { totalCount: 2, unreadCount: 1, attentionCount: 1 },
      version: 11,
    });

    const { result } = renderHook(() => useAttentionNotificationIds());

    // Both rows land in the same "blocking" tier (needs_action). Severity
    // tier is still the outer sort key, but within a tier the newer cloud row
    // precedes the older local row purely by `createdAt` - plane only breaks
    // an exact tie, it is never the primary order.
    expect(result.current).toEqual([
      cloudNotificationFeedId("cloud-prompt-new"),
      hostFeedId("local-prompt-old"),
    ]);
  });

  it("merges outage hides, MIN-joined copy markers, and host rows into one counted set", () => {
    const hidden = cloudPrompt("hidden-copy", 10);
    const patched = cloudPrompt("patched-copy", 10);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [hidden, patched],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
      version: 7,
    });
    cloudLaneReconnects();
    reportCopyVersion(7);
    act(() => {
      useHostNotificationsStore.getState().applyCopyDelta({
        rows: [hostPrompt("outage-prompt", 20, null)],
        patches: [{ entryId: "patched-copy", readAt: 5, resolvedAt: 6 }],
        hiddenIds: ["hidden-copy"],
        copyVersion: 7,
      });
    });

    const { result } = renderCenter();
    const { result: patchedRow } = renderHook(() =>
      useMergedNotificationRow(cloudNotificationFeedId("patched-copy")),
    );

    expect(result.current.ids).toContain(hostFeedId("outage-prompt"));
    expect(result.current.ids).not.toContain(
      cloudNotificationFeedId("hidden-copy"),
    );
    expect(patchedRow.current?.readAt).toBe(5);
    expect(patchedRow.current?.resolvedAt).toBe(6);
    expect(result.current.unreadCount).toBe(1);
    expect(result.current.attention).toEqual([hostFeedId("outage-prompt")]);
    expect(result.current.bell).toEqual({ kind: "attention", count: 1 });
  });

  it("joins copy hides and MIN markers from the notification host and another origin", () => {
    const hiddenByA = {
      ...cloudPrompt("hidden-copy-a", 10),
      originHostId: mockLocalHostEntry.hostId,
    };
    const hiddenByB = {
      ...cloudPrompt("hidden-copy-b", 20),
      originHostId: "host-b",
    };
    const patched = {
      ...cloudPrompt("patched-copy-both", 30),
      originHostId: mockLocalHostEntry.hostId,
    };
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [hiddenByA, hiddenByB, patched],
      summary: { totalCount: 3, unreadCount: 3, attentionCount: 3 },
      version: 7,
    });
    cloudLaneReconnects();
    reportCopyVersion(7);
    act(() => {
      useHostNotificationsStore.getState().applyCopyDelta({
        rows: [],
        patches: [{ entryId: "patched-copy-both", readAt: 20, resolvedAt: 10 }],
        hiddenIds: ["hidden-copy-a"],
        copyVersion: 7,
      });
      useHostNotificationsStore.getState().setOriginReport("host-b", 7);
      useHostNotificationsStore.getState().applyOriginCopyDelta("host-b", {
        rows: [],
        patches: [{ entryId: "patched-copy-both", readAt: 30, resolvedAt: 40 }],
        hiddenIds: ["hidden-copy-b"],
        copyVersion: 7,
      });
    });

    const { result } = renderCenter();
    const { result: patchedRow } = renderHook(() =>
      useMergedNotificationRow(cloudNotificationFeedId("patched-copy-both")),
    );

    expect(result.current.ids).not.toContain(
      cloudNotificationFeedId("hidden-copy-a"),
    );
    expect(result.current.ids).not.toContain(
      cloudNotificationFeedId("hidden-copy-b"),
    );
    expect(patchedRow.current?.readAt).toBe(20);
    expect(patchedRow.current?.resolvedAt).toBe(10);
    expect(result.current.unreadCount).toBe(0);
    expect(result.current.bell).toEqual({ kind: "clear" });
  });

  it("filters disabled Failure from a released cloud copy and the host V110 summary", () => {
    deliverCloud([fromServingHost(cloudFailure("copy-failure", 90, null))], {
      unreadCount: 1,
      attentionCount: 1,
    });
    applyHostSnapshot(
      [hostFailure("host-failure", 100, null)],
      v110Summary({
        info: { unread: 0, attention: 0 },
        needs_action: { unread: 0, attention: 0 },
        failure: { unread: 1, attention: 1 },
        done: { unread: 0, attention: 0 },
      }),
    );
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, failure: false },
    });

    const { result } = renderCenter();
    expect(result.current.bell).toEqual({ kind: "clear" });
    expect(result.current.unreadCount).toBe(2);
    expect(result.current.ids).toContain(
      cloudNotificationFeedId("copy-failure"),
    );
    expect(result.current.ids).toContain(hostFeedId("host-failure"));

    act(() => {
      useSettingsStore.setState({
        notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
      });
    });
    expect(result.current.bell).toEqual({ kind: "attention", count: 2 });
  });

  it("does not count a switched-off Failure row in the cloud host delta", () => {
    deliverCloud([], { unreadCount: 0, attentionCount: 0 });
    cloudLaneReconnects();
    reportCopyVersion(7);
    const failure = hostFailure("delta-failure", 100, null);
    applyHostSnapshot(
      [failure],
      v110Summary({
        info: { unread: 0, attention: 0 },
        needs_action: { unread: 0, attention: 0 },
        failure: { unread: 1, attention: 1 },
        done: { unread: 0, attention: 0 },
      }),
    );
    deliverCopyDelta([failure], 7);
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, failure: false },
    });

    const { result } = renderCenter();
    expect(result.current.ids).toContain(hostFeedId("delta-failure"));
    expect(result.current.unreadCount).toBe(1);
    expect(result.current.bell).toEqual({ kind: "clear" });
  });
});

describe("Recent filters leave Attention invariant", () => {
  beforeEach(() => {
    __resetHostNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    notificationFeedModeRef.value = "local";
    resetPopoverFilters();
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps Attention stable while unreadOnly and categories change Recent", () => {
    applyHostSnapshot(
      [
        hostPrompt("prompt", 100, null),
        hostDone("done-unread", 90, null),
        hostDone("done-read", 80, 10),
      ],
      { unreadCount: 2, attentionCount: 1 },
    );
    seedAppLocal([appLocalEntry("app-read", 70, 5)]);
    notificationFeedModeRef.value = "cloud";
    seedCloudRows([
      collabThreadRow({ entryId: "collab", updatedAt: 60, readAt: null }),
    ]);

    const { result: attention } = renderHook(() =>
      useAttentionNotificationIds(),
    );
    const { result: recent } = renderHook(() => useRecentNotificationIds());

    const attentionBefore = [...attention.current];
    expect(attentionBefore).toEqual([hostFeedId("prompt")]);
    expect(recent.current).toEqual([
      hostFeedId("done-unread"),
      hostFeedId("done-read"),
      appLocalFeedId("app-read"),
      cloudNotificationFeedId("collab"),
    ]);

    act(() => {
      useNotificationsPopoverStore.getState().setUnreadOnly(true);
    });
    expect(attention.current).toEqual(attentionBefore);
    expect(recent.current).toEqual([
      hostFeedId("done-unread"),
      cloudNotificationFeedId("collab"),
    ]);

    act(() => {
      useNotificationsPopoverStore.getState().setUnreadOnly(false);
      useNotificationsPopoverStore.getState().toggleCategory("task");
    });
    expect(attention.current).toEqual(attentionBefore);
    expect(recent.current).toEqual([
      appLocalFeedId("app-read"),
      cloudNotificationFeedId("collab"),
    ]);

    act(() => {
      useNotificationsPopoverStore.getState().toggleCategory("system");
      useNotificationsPopoverStore.getState().toggleCategory("collaboration");
    });
    expect(attention.current).toEqual(attentionBefore);
    expect(recent.current).toEqual([]);
  });

  it("keeps unreadOnly and categories across open and close - the filters are durable", () => {
    act(() => {
      useNotificationsPopoverStore.getState().setUnreadOnly(true);
      useNotificationsPopoverStore.getState().toggleCategory("task");
      useNotificationsPopoverStore.getState().toggleCategory("system");
    });

    expect(useNotificationsPopoverStore.getState().unreadOnly).toBe(true);
    expect(useNotificationsPopoverStore.getState().categories.has("task")).toBe(
      false,
    );
    expect(
      useNotificationsPopoverStore.getState().categories.has("system"),
    ).toBe(false);

    act(() => {
      useNotificationsPopoverStore.getState().setOpen(true);
    });

    // Opening no longer resets: the center reopens the way the user last
    // filtered it. `resetFilters` is the explicit way back to the default.
    expect(useNotificationsPopoverStore.getState().open).toBe(true);
    expect(useNotificationsPopoverStore.getState().unreadOnly).toBe(true);
    expect(useNotificationsPopoverStore.getState().categories.has("task")).toBe(
      false,
    );

    act(() => {
      useNotificationsPopoverStore.getState().resetFilters();
    });
    expect(useNotificationsPopoverStore.getState().unreadOnly).toBe(false);
    expect(
      [...useNotificationsPopoverStore.getState().categories].sort(),
    ).toEqual([...ALL_NOTIFICATION_CATEGORIES].sort());

    act(() => {
      useNotificationsPopoverStore.getState().setUnreadOnly(true);
      useNotificationsPopoverStore.getState().toggleCategory("collaboration");
      useNotificationsPopoverStore.getState().setOpen(false);
    });

    // Closing leaves filters alone too - durable in both directions.
    expect(useNotificationsPopoverStore.getState().unreadOnly).toBe(true);
    expect(
      useNotificationsPopoverStore.getState().categories.has("collaboration"),
    ).toBe(false);
  });
});

describe("useNotificationBellState", () => {
  beforeEach(() => {
    __resetHostNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    notificationFeedModeRef.value = "local";
    window.localStorage.clear();
    useSettingsStore.setState({
      notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("counts the host's attention and leaves unread app-local rows out", () => {
    applyHostSnapshot([], { unreadCount: 0, attentionCount: 3 });
    seedAppLocal([
      appLocalEntry("a1", 10, null),
      appLocalEntry("a2", 20, null),
    ]);

    const { result } = renderHook(() => ({
      bell: useNotificationBellState(),
      unreadCount: useMergedNotificationUnreadCount(),
    }));
    expect(result.current.bell).toEqual({ kind: "attention", count: 3 });
    expect(result.current.unreadCount).toBe(0);
  });

  it("renders large attention counts without capping", () => {
    applyHostSnapshot([], { unreadCount: 0, attentionCount: 150 });

    const { result } = renderHook(() => useNotificationBellState());
    expect(result.current).toEqual({ kind: "attention", count: 150 });
  });

  it("filters a switched-off failure from a local V110 summary without changing the listed unread count", () => {
    applyHostSnapshot(
      [hostFailure("failure-v110", 10, null)],
      v110Summary({
        info: { unread: 0, attention: 0 },
        needs_action: { unread: 0, attention: 0 },
        failure: { unread: 1, attention: 1 },
        done: { unread: 0, attention: 0 },
      }),
    );
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, failure: false },
    });

    const { result } = renderHook(() => ({
      bell: useNotificationBellState(),
      unreadCount: useMergedNotificationUnreadCount(),
      ids: useFeedIds(),
    }));
    expect(result.current.bell).toEqual({ kind: "clear" });
    expect(result.current.unreadCount).toBe(1);
    expect(result.current.ids).toContain(hostFeedId("failure-v110"));
    expect(
      useHostNotificationsStore.getState().byId["failure-v110"]?.readAt,
    ).toBeNull();

    act(() => {
      useSettingsStore.setState({
        notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
      });
    });
    expect(result.current.bell).toEqual({ kind: "attention", count: 1 });
  });

  it("falls back to old host totals when a summary has no bySeverity", () => {
    applyHostSnapshot([hostFailure("legacy-failure", 10, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, failure: false },
    });

    const { result } = renderHook(() => useNotificationBellState());
    expect(result.current).toEqual({ kind: "attention", count: 1 });
  });

  it("counts cloud collaboration info as a quiet dot only while Info is enabled", () => {
    applyHostSnapshot([], { unreadCount: 0, attentionCount: 0 });
    notificationFeedModeRef.value = "cloud";
    seedCloudRows([
      collabThreadRow({ entryId: "room-info", updatedAt: 20, readAt: null }),
    ]);
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, info: false },
    });

    const { result } = renderHook(() => ({
      bell: useNotificationBellState(),
      unreadCount: useMergedNotificationUnreadCount(),
    }));
    expect(result.current.bell).toEqual({ kind: "clear" });
    expect(result.current.unreadCount).toBe(1);
    act(() => {
      useSettingsStore.setState({
        notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, info: true },
      });
    });
    expect(result.current.bell).toEqual({ kind: "quietDot" });
  });

  it("counts an unread cloud invitation and respects the bell setting", () => {
    applyHostSnapshot([], { unreadCount: 0, attentionCount: 0 });
    notificationFeedModeRef.value = "cloud";
    seedCloudRows([
      collabInviteRow({ entryId: "invite", epicId: "epic-1", readAt: null }),
    ]);

    const { result } = renderHook(() => ({
      bell: useNotificationBellState(),
      unreadCount: useMergedNotificationUnreadCount(),
      attention: useAttentionNotificationIds(),
    }));
    expect(result.current.attention).toEqual([
      cloudNotificationFeedId("invite"),
    ]);
    expect(result.current.bell).toEqual({ kind: "attention", count: 1 });
    expect(result.current.unreadCount).toBe(1);

    act(() => {
      useSettingsStore.setState({
        notificationNotify: {
          ...DEFAULT_NOTIFICATION_NOTIFY,
          needs_action: false,
        },
      });
    });
    expect(result.current.bell).toEqual({ kind: "clear" });
    expect(result.current.unreadCount).toBe(1);
    expect(result.current.attention).toEqual([
      cloudNotificationFeedId("invite"),
    ]);

    act(() => {
      seedCloudRows([
        collabInviteRow({ entryId: "invite", epicId: "epic-1", readAt: null }),
        collabThreadRow({ entryId: "comment", updatedAt: 10, readAt: null }),
      ]);
      useSettingsStore.setState({
        notificationNotify: {
          ...DEFAULT_NOTIFICATION_NOTIFY,
          needs_action: false,
          info: true,
        },
      });
    });
    expect(result.current.bell).toEqual({ kind: "quietDot" });
    expect(result.current.unreadCount).toBe(2);
  });

  it("returns quietDot when there is unread activity but no attention", () => {
    applyHostSnapshot([hostDone("done", 10, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    notificationFeedModeRef.value = "cloud";
    seedCloudRows([
      collabThreadRow({ entryId: "g1", updatedAt: 5, readAt: null }),
    ]);

    const { result } = renderHook(() => useNotificationBellState());
    expect(result.current).toEqual({ kind: "quietDot" });
  });

  it("returns clear when host summary is exact and every source is fully read", () => {
    applyHostSnapshot([hostDone("done", 10, 1)], {
      unreadCount: 0,
      attentionCount: 0,
    });
    seedAppLocal([appLocalEntry("app", 5, 1)]);
    notificationFeedModeRef.value = "cloud";
    seedCloudRows([
      collabThreadRow({ entryId: "g1", updatedAt: 3, readAt: 1 }),
    ]);

    const { result } = renderHook(() => useNotificationBellState());
    expect(result.current).toEqual({ kind: "clear" });
  });

  it("returns unknown while the local host summary is missing", () => {
    seedAppLocal([appLocalEntry("app", 10, null)]);
    const { result } = renderHook(() => useNotificationBellState());
    expect(result.current).toEqual({ kind: "unknown" });
    expect(useHostNotificationsStore.getState().summary).toBeNull();
  });

  it("produces an accessible label per bell state kind", () => {
    const cases: ReadonlyArray<{
      readonly state: NotificationBellState;
      readonly expected: string;
    }> = [
      // A THIRD sibling of the flipped false-clear assertion (`s5-parity-gaps`
      // gap 3): unknown used to share clear's label because both rendered a
      // plain bell with no indicator. It renders its own indicator now, so a
      // shared label would be the same false-clear for a screen-reader user.
      {
        state: { kind: "unknown" },
        expected: "Notifications, status unavailable",
      },
      { state: { kind: "clear" }, expected: "Notifications" },
      {
        state: { kind: "quietDot" },
        expected: "Notifications, unread activity",
      },
      {
        state: { kind: "attention", count: 1 },
        expected: "Notifications, 1 notification needs attention",
      },
      {
        state: { kind: "attention", count: 150 },
        expected: "Notifications, 150 notifications need attention",
      },
    ];

    for (const { state, expected } of cases) {
      const label = notificationBellAccessibleLabel(state);
      expect(label).toBe(expected);
      if (state.kind === "attention") {
        expect(label).toContain("attention");
        expect(label).toContain(String(state.count));
      } else {
        // Non-attention states must not expose a bare count with no context.
        expect(/\b\d+\b/.test(label)).toBe(false);
      }
    }
  });
});

describe("host unavailable / partial center state", () => {
  beforeEach(() => {
    __resetHostNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    notificationFeedModeRef.value = "local";
    resetPopoverFilters();
    window.localStorage.clear();
    activeHostIdRef.value = null;
    directoryRef.value = {
      findById: () => null,
    };
  });

  afterEach(() => {
    cleanup();
  });

  it("still surfaces app-local and cloud rows when host summary is null", () => {
    seedAppLocal([appLocalEntry("app", 20, null)]);
    notificationFeedModeRef.value = "cloud";
    seedCloudRows([
      collabThreadRow({ entryId: "collab", updatedAt: 10, readAt: null }),
    ]);

    const { result: recent } = renderHook(() => useRecentNotificationIds());
    const { result: all } = renderHook(() => useFeedIds());
    const { result: attention } = renderHook(() =>
      useAttentionNotificationIds(),
    );

    expect(all.current).toEqual([
      appLocalFeedId("app"),
      cloudNotificationFeedId("collab"),
    ]);
    // Unread app-local failure is still attention-eligible without a host.
    expect(attention.current).toEqual([appLocalFeedId("app")]);
    expect(recent.current).toEqual([cloudNotificationFeedId("collab")]);
  });

  it("marks center host state partial when active host id is null", () => {
    const { result } = renderHook(() => useNotificationCenterHostState());
    expect(result.current).toEqual({
      hostLabel: null,
      isPartial: true,
    });
  });

  it("marks center host state partial when summary is null even with an active host", () => {
    activeHostIdRef.value = mockLocalHostEntry.hostId;
    directoryRef.value = {
      findById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    };

    const { result } = renderHook(() => useNotificationCenterHostState());
    expect(result.current.isPartial).toBe(true);
    expect(result.current.hostLabel).toBe(mockLocalHostEntry.label);
  });

  it("clears partial when host is active and summary has landed", () => {
    activeHostIdRef.value = mockLocalHostEntry.hostId;
    directoryRef.value = {
      findById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    };
    applyHostSnapshot([], { unreadCount: 0, attentionCount: 0 });

    const { result } = renderHook(() => useNotificationCenterHostState());
    expect(result.current).toEqual({
      hostLabel: mockLocalHostEntry.label,
      isPartial: false,
    });
  });
});

describe("row category and resolvedAt projection fields", () => {
  beforeEach(() => {
    notificationFeedModeRef.value = "local";
    __resetHostNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    notificationFeedModeRef.value = "local";
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("projects category and resolvedAt from each source", () => {
    applyHostSnapshot(
      [hostPrompt("prompt", 30, null), hostFailure("fail", 20, null)],
      { unreadCount: 2, attentionCount: 2 },
    );
    seedAppLocal([appLocalEntry("app", 15, null)]);
    notificationFeedModeRef.value = "cloud";
    seedCloudRows([
      collabThreadRow({ entryId: "g", updatedAt: 10, readAt: null }),
    ]);

    const { result: prompt } = renderHook(() =>
      useMergedNotificationRow(hostFeedId("prompt")),
    );
    const { result: fail } = renderHook(() =>
      useMergedNotificationRow(hostFeedId("fail")),
    );
    const { result: app } = renderHook(() =>
      useMergedNotificationRow(appLocalFeedId("app")),
    );
    const { result: cloud } = renderHook(() =>
      useMergedNotificationRow(cloudNotificationFeedId("g")),
    );

    const expected: ReadonlyArray<{
      readonly row: typeof prompt.current;
      readonly category: NotificationCategory;
      readonly resolvedAt: number | null;
    }> = [
      { row: prompt.current, category: "task", resolvedAt: null },
      { row: fail.current, category: "task", resolvedAt: null },
      { row: app.current, category: "system", resolvedAt: null },
      { row: cloud.current, category: "collaboration", resolvedAt: null },
    ];

    for (const item of expected) {
      expect(item.row?.category).toBe(item.category);
      expect(item.row?.resolvedAt).toBe(item.resolvedAt);
    }
  });

  it("hides all seeded local sources while upgrade is required", () => {
    notificationFeedModeRef.value = "upgrade-required";
    applyHostSnapshot([hostFailure("host", 30, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    seedAppLocal([appLocalEntry("app", 20, null)]);
    seedCloudRows([
      collabThreadRow({ entryId: "global", updatedAt: 10, readAt: null }),
    ]);

    const { result } = renderHook(() => useFeedIds());
    expect(result.current).toEqual([]);
  });
});
