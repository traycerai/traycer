import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Profiler } from "react";
import {
  act,
  cleanup,
  render,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { buildNotificationActivationEnvelope } from "@/lib/notifications/notification-activation-envelope";
import type { NotificationActivationInput } from "@/hooks/notifications/use-notification-activation";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";

const navigateSpy = vi.fn();
const activate = vi.hoisted(() =>
  vi.fn<(input: NotificationActivationInput) => void>(),
);
const markAsRead = vi.hoisted(() => vi.fn<(feedId: string) => void>());
const markCloudEntryRead = vi.hoisted(() =>
  vi.fn<
    (entryId: string, accountId: string | null) => Promise<"applied" | "failed">
  >(),
);
const activeHostIdRef = vi.hoisted(() => ({
  value: null as string | null,
}));
const directoryRef = vi.hoisted(() => ({
  value: null as {
    findById: (hostId: string) => typeof mockLocalHostEntry | null;
  } | null,
}));
const discoveryRef = vi.hoisted(() => ({ value: false }));
const notificationFeedModeRef = vi.hoisted(() => ({
  value: "local",
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateSpy,
}));

vi.mock("@/hooks/notifications/use-notification-activation", () => ({
  notificationPayloadRequiresOriginHost: (payload: { readonly kind: string }) =>
    payload.kind === "approval" ||
    payload.kind === "interview" ||
    payload.kind === "feedbackDraft" ||
    payload.kind === "browserSession",
  useNotificationActivation: () => ({
    activate,
    pendingFeedId: null,
  }),
}));

vi.mock("@/stores/notifications/merged-notifications", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/stores/notifications/merged-notifications")
    >();
  return {
    ...actual,
    useNotificationReadActions: () => ({
      markAsRead,
      markCloudEntryRead,
    }),
  };
});

// The bridge reads the authority's effective host through useEffectiveHostId.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => activeHostIdRef.value,
  useDerivedEffectiveHostId: () => activeHostIdRef.value,
}));

// The notification streams belong to the local computer. Drive their owner
// through the same fixture as the notification resolver.
vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () => activeHostIdRef.value,
  useNotificationResolveHost: () => ({
    hostId: activeHostIdRef.value,
    client: null,
  }),
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) => {
    if (hostId.length === 0 || directoryRef.value === null) return null;
    return directoryRef.value.findById(hostId);
  },
}));

vi.mock("@/hooks/host/use-host-discovery-concluded", () => ({
  useHostDiscoveryConcluded: () => discoveryRef.value,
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

import { NotificationFocusBridge } from "@/components/layout/bridges/notification-focus-bridge";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { useNotificationEventsStore } from "@/stores/notifications/notification-events-store";
import {
  cloudNotificationFeedId,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  HostNotificationEntry,
  HostNotificationsCloudFeedRowV111,
} from "@traycer/protocol/host/notifications/contracts";
import type { NotificationPayload } from "@/lib/notifications/payload";

function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function renderBridge(): RenderResult {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <NotificationFocusBridge />
    </QueryClientProvider>,
  );
}

function rerenderBridge(view: RenderResult): void {
  act(() => {
    view.rerender(
      <QueryClientProvider client={createTestQueryClient()}>
        <NotificationFocusBridge />
      </QueryClientProvider>,
    );
  });
}

function hostDoneEntry(id: string): HostNotificationEntry {
  return {
    id,
    updatedAt: 20,
    readAt: null,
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
      agentName: "Agent",
      taskTitle: "Task",
      outcome: "completed",
    },
  };
}

function cloudDoneRow(
  id: string,
  readAt: number | null,
): HostNotificationsCloudFeedRowV111 {
  const entry = { ...hostDoneEntry(id), readAt };
  return {
    entryId: id,
    originHostId: "host-a",
    coalesceKey: id,
    entry,
    presentation: { epicTitle: null, chatTitle: null },
  };
}

function clearOccurrenceReadQueue(): void {
  const state = useCloudNotificationsStore.getState();
  const reads: unknown = Reflect.get(state, "occurrenceReads");
  const drop = Reflect.get(state, "dropOccurrenceReads");
  if (typeof drop === "function") {
    const ids = Object.keys(
      typeof reads === "object" && reads !== null ? reads : {},
    );
    Reflect.apply(drop, state, [ids]);
  }
}

function recordSuccessfulCloudClick(entryId: string): void {
  act(() => {
    useNotificationEventsStore.getState().recordClick(
      buildNotificationActivationEnvelope({
        route: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
        feed: { source: "cloud", id: entryId },
        chimeEventType: "done",
        originHostId: "host-a",
        sender: null,
      }),
    );
  });
  const input = activate.mock.calls.at(-1)?.at(0);
  if (input === undefined) throw new Error("expected cloud activation input");
  act(() => input.onResult?.("success"));
}

function serveCloudLane(
  accountId: string,
  rows: ReadonlyArray<HostNotificationsCloudFeedRowV111> | undefined,
): void {
  const currentRows = rows ?? [];
  act(() => {
    useCloudNotificationsStore.setState({ accountId });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: currentRows,
      summary: {
        totalCount: currentRows.length,
        unreadCount: 0,
        attentionCount: 0,
      },
      version: 1,
    });
  });
}

/** What the real action does: the optimistic read lands locally before the
 * server answers. */
function answerMark(
  outcome: "applied" | "failed",
): (entryId: string) => Promise<"applied" | "failed"> {
  return (entryId) => {
    useCloudNotificationsStore
      .getState()
      .markReadLocally(entryId, 1_777_768_800_000);
    return Promise.resolve(outcome);
  };
}

async function settleMarks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

function seedHostRow(id: string): void {
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: [], nextCursor: null },
    recent: { entries: [hostDoneEntry(id)], nextCursor: null },
    summary: { unreadCount: 1, attentionCount: 0 },
  });
}

function includeDirectoryEntry(entry: typeof mockLocalHostEntry): void {
  const current = directoryRef.value;
  if (current === null) throw new Error("expected a host directory fixture");
  directoryRef.value = {
    findById: (hostId) =>
      hostId === entry.hostId ? entry : current.findById(hostId),
  };
}

function setSignedInUser(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.test` },
      { userId, username: userId },
      [],
    );
}

function exactEnvelope(
  route: NotificationPayload,
  originHostId: string,
): unknown {
  return buildNotificationActivationEnvelope({
    route,
    feed: { source: "cloud", id: `exact-${route.kind}` },
    chimeEventType: "needs_action",
    originHostId,
    sender: null,
  });
}

describe("NotificationFocusBridge", () => {
  beforeEach(() => {
    __resetTabNavigationControllerForTesting();
    useAuthStore.getState().setSignedOut();
    vi.useFakeTimers();
    vi.setSystemTime(1_777_768_800_000);
    navigateSpy.mockReset();
    activate.mockReset();
    markAsRead.mockReset();
    markCloudEntryRead.mockReset();
    markCloudEntryRead.mockImplementation(answerMark("applied"));
    notificationFeedModeRef.value = "local";
    discoveryRef.value = false;
    activeHostIdRef.value = mockLocalHostEntry.hostId;
    directoryRef.value = {
      findById: (hostId) => {
        if (hostId === mockLocalHostEntry.hostId) return mockLocalHostEntry;
        if (hostId === "other-host") {
          return {
            ...mockLocalHostEntry,
            hostId: "other-host",
            label: "Other Machine",
            transportDialability: "not-dialable",
          };
        }
        return null;
      },
    };
    useEpicCanvasStore.setState({
      tabsById: {},
      openTabOrder: [],
      activeTabId: null,
      mostRecentTabIdByEpicId: {},
    });
    useNotificationEventsStore.getState().clear();
    useNotificationsPopoverStore.getState().setOpen(false);
    __resetHostNotificationsStoreForTests();
    clearOccurrenceReadQueue();
    useCloudNotificationsStore.getState().reset();
  });

  afterEach(() => {
    cleanup();
    __resetTabNavigationControllerForTesting();
    vi.useRealTimers();
    useNotificationEventsStore.getState().clear();
    useNotificationsPopoverStore.getState().setOpen(false);
    __resetHostNotificationsStoreForTests();
    clearOccurrenceReadQueue();
    useCloudNotificationsStore.getState().reset();
    useAuthStore.getState().setSignedOut();
    directoryRef.value = null;
    discoveryRef.value = false;
  });

  it("opens the center for unknown payloads without routing or acknowledging", () => {
    renderBridge();

    act(() => {
      useNotificationEventsStore.getState().recordClick({ nonsense: true });
    });

    expect(useNotificationsPopoverStore.getState().open).toBe(true);
    expect(activate).not.toHaveBeenCalled();
    expect(markAsRead).not.toHaveBeenCalled();
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it("sends a pruned cloud occurrence once the lane serves its account and settles it when applied", async () => {
    notificationFeedModeRef.value = "cloud";
    setSignedInUser("user-a");
    renderBridge();

    act(() => {
      useNotificationEventsStore.getState().recordClick(
        buildNotificationActivationEnvelope({
          route: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
          feed: { source: "cloud", id: "removed-row" },
          chimeEventType: "done",
          originHostId: "host-a",
          sender: null,
        }),
      );
    });

    expect(activate).toHaveBeenCalledTimes(1);
    const input = activate.mock.calls.at(0)?.at(0);
    if (input === undefined) {
      throw new Error("expected cloud activation input");
    }
    act(() => input.onResult?.("success"));
    expect(markCloudEntryRead).not.toHaveBeenCalled();
    expect(useCloudNotificationsStore.getState().occurrenceReads).toEqual({
      "removed-row": {
        readAt: expect.any(Number) as number,
        accountId: "user-a",
        delivery: "pending",
        attempt: null,
        sentInGeneration: null,
      },
    });
    expect(markAsRead).not.toHaveBeenCalled();

    serveCloudLane("user-a", []);
    expect(markCloudEntryRead).toHaveBeenCalledOnce();
    expect(markCloudEntryRead).toHaveBeenCalledWith("removed-row", "user-a");
    await settleMarks();

    expect(useCloudNotificationsStore.getState().occurrenceReads).toEqual({});
    expect(markAsRead).not.toHaveBeenCalled();
  });

  it("keeps an unapplied mark whose row it marked read locally, and sends it when the lane serves again", async () => {
    notificationFeedModeRef.value = "cloud";
    setSignedInUser("user-a");
    markCloudEntryRead.mockImplementationOnce(answerMark("failed"));
    renderBridge();
    recordSuccessfulCloudClick("unread-row");

    serveCloudLane("user-a", [cloudDoneRow("unread-row", null)]);
    await settleMarks();
    expect(markCloudEntryRead).toHaveBeenCalledOnce();
    expect(
      useCloudNotificationsStore.getState().rows[
        cloudNotificationFeedId("unread-row")
      ]?.entry.readAt,
    ).not.toBeNull();
    expect(
      useCloudNotificationsStore.getState().occurrenceReads["unread-row"],
    ).toMatchObject({ accountId: "user-a", delivery: "failed" });

    act(() =>
      useCloudNotificationsStore.getState().setConnectionState("reconnecting"),
    );
    act(() =>
      useCloudNotificationsStore.getState().setConnectionState("connected"),
    );
    await settleMarks();

    expect(markCloudEntryRead).toHaveBeenCalledTimes(2);
    expect(markCloudEntryRead).toHaveBeenLastCalledWith("unread-row", "user-a");
    expect(useCloudNotificationsStore.getState().occurrenceReads).toEqual({});
  });

  it("drops a queued occurrence when another account's cloud lane serves", () => {
    notificationFeedModeRef.value = "cloud";
    setSignedInUser("user-a");
    renderBridge();
    recordSuccessfulCloudClick("wrong-account-row");
    expect(markCloudEntryRead).not.toHaveBeenCalled();

    act(() => setSignedInUser("user-b"));
    serveCloudLane("user-b", []);

    expect(markCloudEntryRead).not.toHaveBeenCalled();
    expect(
      useCloudNotificationsStore.getState().occurrenceReads,
    ).not.toHaveProperty("wrong-account-row");
  });

  it("sends the mark even when its row already reads as read, since that may be a local write", async () => {
    notificationFeedModeRef.value = "cloud";
    setSignedInUser("user-a");
    renderBridge();
    recordSuccessfulCloudClick("read-row");

    serveCloudLane("user-a", [cloudDoneRow("read-row", 1_777_768_700_000)]);
    await settleMarks();

    expect(markCloudEntryRead).toHaveBeenCalledOnce();
    expect(markCloudEntryRead).toHaveBeenCalledWith("read-row", "user-a");
    expect(useCloudNotificationsStore.getState().occurrenceReads).toEqual({});
  });

  it("sends a failure answered after the relay was replaced again at once", async () => {
    notificationFeedModeRef.value = "cloud";
    setSignedInUser("user-a");
    let answerFirst: (outcome: "applied" | "failed") => void = () => {
      throw new Error("expected the first mark to be in flight");
    };
    markCloudEntryRead.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerFirst = resolve;
        }),
    );
    renderBridge();
    recordSuccessfulCloudClick("in-flight-row");
    serveCloudLane("user-a", []);
    expect(markCloudEntryRead).toHaveBeenCalledOnce();

    act(() => {
      useCloudNotificationsStore.getState().retainRowsForNewSession();
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [],
        summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
        version: 2,
      });
    });
    expect(markCloudEntryRead).toHaveBeenCalledOnce();

    answerFirst("failed");
    await settleMarks();

    expect(markCloudEntryRead).toHaveBeenCalledTimes(2);
    expect(markCloudEntryRead).toHaveBeenLastCalledWith(
      "in-flight-row",
      "user-a",
    );
    expect(useCloudNotificationsStore.getState().occurrenceReads).toEqual({});
  });

  it("sends a failure answered after a reconnect that kept the session again at once", async () => {
    notificationFeedModeRef.value = "cloud";
    setSignedInUser("user-a");
    let answerFirst: (outcome: "applied" | "failed") => void = () => {
      throw new Error("expected the first mark to be in flight");
    };
    markCloudEntryRead.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerFirst = resolve;
        }),
    );
    renderBridge();
    recordSuccessfulCloudClick("same-epoch-row");
    serveCloudLane("user-a", []);
    expect(markCloudEntryRead).toHaveBeenCalledOnce();
    const epoch = useCloudNotificationsStore.getState().sessionEpoch;

    act(() =>
      useCloudNotificationsStore.getState().setConnectionState("reconnecting"),
    );
    act(() =>
      useCloudNotificationsStore.getState().setConnectionState("connected"),
    );
    expect(useCloudNotificationsStore.getState().sessionEpoch).toBe(epoch);
    expect(markCloudEntryRead).toHaveBeenCalledOnce();

    answerFirst("failed");
    await settleMarks();

    expect(markCloudEntryRead).toHaveBeenCalledTimes(2);
    expect(markCloudEntryRead).toHaveBeenLastCalledWith(
      "same-epoch-row",
      "user-a",
    );
    expect(useCloudNotificationsStore.getState().occurrenceReads).toEqual({});
  });

  it("holds a mark while the feed is not cloud and sends it once it is, without a reconnect", async () => {
    notificationFeedModeRef.value = "cloud";
    setSignedInUser("user-a");
    const view = renderBridge();
    recordSuccessfulCloudClick("gated-row");
    notificationFeedModeRef.value = "local";
    rerenderBridge(view);
    serveCloudLane("user-a", []);
    expect(markCloudEntryRead).not.toHaveBeenCalled();

    notificationFeedModeRef.value = "cloud";
    rerenderBridge(view);
    await settleMarks();

    expect(markCloudEntryRead).toHaveBeenCalledOnce();
    expect(markCloudEntryRead).toHaveBeenCalledWith("gated-row", "user-a");
    expect(useCloudNotificationsStore.getState().occurrenceReads).toEqual({});
  });

  it("sends a failure answered after the feed left cloud and came back again at once", async () => {
    notificationFeedModeRef.value = "cloud";
    setSignedInUser("user-a");
    let answerFirst: (outcome: "applied" | "failed") => void = () => {
      throw new Error("expected the first mark to be in flight");
    };
    markCloudEntryRead.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerFirst = resolve;
        }),
    );
    const view = renderBridge();
    recordSuccessfulCloudClick("gate-flip-row");
    serveCloudLane("user-a", []);
    expect(markCloudEntryRead).toHaveBeenCalledOnce();

    notificationFeedModeRef.value = "local";
    rerenderBridge(view);
    notificationFeedModeRef.value = "cloud";
    rerenderBridge(view);
    expect(markCloudEntryRead).toHaveBeenCalledOnce();

    answerFirst("failed");
    await settleMarks();

    expect(markCloudEntryRead).toHaveBeenCalledTimes(2);
    expect(useCloudNotificationsStore.getState().occurrenceReads).toEqual({});
  });

  it("sends a failure answered after the bridge remounted on a recovered lane again at once", async () => {
    notificationFeedModeRef.value = "cloud";
    setSignedInUser("user-a");
    let answerFirst: (outcome: "applied" | "failed") => void = () => {
      throw new Error("expected the first mark to be in flight");
    };
    markCloudEntryRead.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerFirst = resolve;
        }),
    );
    const first = renderBridge();
    recordSuccessfulCloudClick("remount-row");
    serveCloudLane("user-a", []);
    expect(markCloudEntryRead).toHaveBeenCalledOnce();

    first.unmount();
    act(() =>
      useCloudNotificationsStore.getState().setConnectionState("reconnecting"),
    );
    act(() =>
      useCloudNotificationsStore.getState().setConnectionState("connected"),
    );
    renderBridge();
    expect(markCloudEntryRead).toHaveBeenCalledOnce();

    answerFirst("failed");
    await settleMarks();

    expect(markCloudEntryRead).toHaveBeenCalledTimes(2);
    expect(markCloudEntryRead).toHaveBeenLastCalledWith(
      "remount-row",
      "user-a",
    );
    expect(useCloudNotificationsStore.getState().occurrenceReads).toEqual({});
  });

  it("queues a painted replica row's mark instead of writing the row before the lane serves", async () => {
    notificationFeedModeRef.value = "cloud";
    setSignedInUser("user-a");
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    const painted = cloudDoneRow("painted-row", null);
    act(() =>
      useCloudNotificationsStore.getState().seedFromReplica({
        accountId: "user-a",
        rows: [painted],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        sourceGeneration: 3,
      }),
    );
    renderBridge();
    recordSuccessfulCloudClick("painted-row");

    expect(
      trackSpy.mock.calls.filter(
        (call) => call[0] === AnalyticsEvent.NotificationActivationCompleted,
      ),
    ).toHaveLength(1);
    trackSpy.mockRestore();
    expect(markAsRead).not.toHaveBeenCalled();
    expect(markCloudEntryRead).not.toHaveBeenCalled();
    expect(useCloudNotificationsStore.getState().occurrenceReads).toEqual({
      "painted-row": {
        readAt: expect.any(Number) as number,
        accountId: "user-a",
        delivery: "pending",
        attempt: null,
        sentInGeneration: null,
      },
    });
    const paintedReadAt = (): number | null | undefined =>
      useCloudNotificationsStore.getState().rows[
        cloudNotificationFeedId("painted-row")
      ]?.entry.readAt;
    expect(paintedReadAt()).toBeTypeOf("number");
    expect(useCloudNotificationsStore.getState().summary?.unreadCount).toBe(0);

    serveCloudLane("user-a", [painted]);
    expect(paintedReadAt()).toBeTypeOf("number");
    await settleMarks();

    expect(markCloudEntryRead).toHaveBeenCalledOnce();
    expect(markCloudEntryRead).toHaveBeenCalledWith("painted-row", "user-a");
    expect(useCloudNotificationsStore.getState().occurrenceReads).toEqual({});
  });

  it("keeps a queued occurrence through the stream's initial reset", () => {
    notificationFeedModeRef.value = "cloud";
    setSignedInUser("user-a");
    renderBridge();
    recordSuccessfulCloudClick("cold-start-row");

    act(() => useCloudNotificationsStore.getState().reset());
    expect(useCloudNotificationsStore.getState().occurrenceReads).toEqual({
      "cold-start-row": {
        readAt: expect.any(Number) as number,
        accountId: "user-a",
        delivery: "pending",
        attempt: null,
        sentInGeneration: null,
      },
    });
    expect(markCloudEntryRead).not.toHaveBeenCalled();

    serveCloudLane("user-a", []);

    expect(markCloudEntryRead).toHaveBeenCalledOnce();
    expect(markCloudEntryRead).toHaveBeenCalledWith("cold-start-row", "user-a");
  });

  it("credits a click made before sign-in only to an account whose feed holds its row", () => {
    notificationFeedModeRef.value = "cloud";
    renderBridge();
    recordSuccessfulCloudClick("pre-sign-in-row");
    expect(useCloudNotificationsStore.getState().occurrenceReads).toEqual({
      "pre-sign-in-row": {
        readAt: expect.any(Number) as number,
        accountId: null,
        delivery: "pending",
        attempt: null,
        sentInGeneration: null,
      },
    });

    act(() => setSignedInUser("user-b"));
    serveCloudLane("user-b", []);
    expect(markCloudEntryRead).not.toHaveBeenCalled();

    act(() => {
      useCloudNotificationsStore.getState().retainRowsForNewSession();
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDoneRow("pre-sign-in-row", null)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 1,
      });
    });
    expect(markCloudEntryRead).toHaveBeenCalledOnce();
    expect(markCloudEntryRead).toHaveBeenCalledWith(
      "pre-sign-in-row",
      "user-b",
    );
  });

  it("skips an unrelated cloud row and delivers a queued account-less read once its row arrives", async () => {
    notificationFeedModeRef.value = "cloud";
    const bridgeCommits = { current: 0 };
    render(
      <Profiler
        id="notification-focus-bridge"
        onRender={() => {
          bridgeCommits.current += 1;
        }}
      >
        <QueryClientProvider client={createTestQueryClient()}>
          <NotificationFocusBridge />
        </QueryClientProvider>
      </Profiler>,
    );
    recordSuccessfulCloudClick("pre-sign-in-row");
    act(() => setSignedInUser("user-b"));
    serveCloudLane("user-b", []);
    expect(markCloudEntryRead).not.toHaveBeenCalled();

    const commitsBeforeUnrelatedRow = bridgeCommits.current;
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDoneRow("unrelated-row", null)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 2,
      });
    });
    expect(bridgeCommits.current).toBe(commitsBeforeUnrelatedRow);
    expect(markCloudEntryRead).not.toHaveBeenCalled();

    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDoneRow("pre-sign-in-row", null)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 3,
      });
    });
    expect(markCloudEntryRead).toHaveBeenCalledOnce();
    expect(markCloudEntryRead).toHaveBeenCalledWith(
      "pre-sign-in-row",
      "user-b",
    );
    await settleMarks();
    expect(markCloudEntryRead).toHaveBeenCalledOnce();
  });

  it("holds an exact browser route until discovery lists its origin", () => {
    const route = {
      kind: "browserSession" as const,
      epicId: "epic-1",
      sessionId: "session-9",
      tabId: "browser-tab-3",
      requestingChatId: undefined,
    };
    const view = renderBridge();

    act(() => {
      useNotificationEventsStore
        .getState()
        .recordClick(exactEnvelope(route, "host-h"));
    });

    expect(activate).not.toHaveBeenCalled();
    expect(useNotificationsPopoverStore.getState().open).toBe(false);

    includeDirectoryEntry({
      ...mockLocalHostEntry,
      hostId: "host-h",
      label: "Browser Host",
    });
    act(() => {
      view.rerender(
        <QueryClientProvider client={createTestQueryClient()}>
          <NotificationFocusBridge />
        </QueryClientProvider>,
      );
    });

    expect(activate).toHaveBeenCalledTimes(1);
    expect(activate.mock.calls[0][0]).toMatchObject({
      payload: route,
      originHostId: "host-h",
    });
    expect(useNotificationsPopoverStore.getState().open).toBe(false);
  });

  it("opens the origin-unavailable center when discovery concludes without the origin", () => {
    const route = {
      kind: "approval" as const,
      epicId: "epic-1",
      chatId: "chat-1",
      approvalId: "approval-9",
      sessionId: undefined,
      artifactId: undefined,
    };
    const view = renderBridge();

    act(() => {
      useNotificationEventsStore
        .getState()
        .recordClick(exactEnvelope(route, "host-h"));
    });

    expect(activate).not.toHaveBeenCalled();
    expect(useNotificationsPopoverStore.getState().open).toBe(false);

    discoveryRef.value = true;
    act(() => {
      view.rerender(
        <QueryClientProvider client={createTestQueryClient()}>
          <NotificationFocusBridge />
        </QueryClientProvider>,
      );
    });

    expect(activate).not.toHaveBeenCalled();
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(useNotificationsPopoverStore.getState()).toMatchObject({
      open: true,
      originUnavailable: true,
    });
  });

  it("drops a held click after the signed-in account changes", () => {
    setSignedInUser("user-a");
    const view = renderBridge();
    const route = {
      kind: "browserSession" as const,
      epicId: "epic-1",
      sessionId: "session-9",
      tabId: "browser-tab-3",
      requestingChatId: undefined,
    };

    act(() => {
      useNotificationEventsStore
        .getState()
        .recordClick(exactEnvelope(route, "host-h"));
    });
    expect(activate).not.toHaveBeenCalled();

    act(() => {
      setSignedInUser("user-b");
    });
    expect(useNotificationEventsStore.getState().notificationEvent).toBeNull();
    expect(activate).not.toHaveBeenCalled();
    expect(useNotificationsPopoverStore.getState().open).toBe(false);

    discoveryRef.value = true;
    act(() => {
      view.rerender(
        <QueryClientProvider client={createTestQueryClient()}>
          <NotificationFocusBridge />
        </QueryClientProvider>,
      );
    });
    expect(activate).not.toHaveBeenCalled();
    expect(useNotificationsPopoverStore.getState().open).toBe(false);
  });

  it("never owes a held click made before sign-in to the account that signs in", () => {
    notificationFeedModeRef.value = "cloud";
    const view = renderBridge();
    const route = {
      kind: "browserSession" as const,
      epicId: "epic-1",
      sessionId: "session-9",
      tabId: "browser-tab-3",
      requestingChatId: undefined,
    };

    act(() => {
      useNotificationEventsStore
        .getState()
        .recordClick(exactEnvelope(route, "host-h"));
    });
    expect(activate).not.toHaveBeenCalled();

    act(() => setSignedInUser("user-b"));
    includeDirectoryEntry({
      ...mockLocalHostEntry,
      hostId: "host-h",
      label: "Browser Host",
    });
    act(() => {
      view.rerender(
        <QueryClientProvider client={createTestQueryClient()}>
          <NotificationFocusBridge />
        </QueryClientProvider>,
      );
    });
    const input = activate.mock.calls.at(0)?.at(0);
    if (input === undefined) throw new Error("expected held activation input");
    act(() => input.onResult?.("success"));

    expect(useCloudNotificationsStore.getState().occurrenceReads).toMatchObject(
      {
        "exact-browserSession": {
          accountId: null,
          delivery: "pending",
          attempt: null,
          sentInGeneration: null,
        },
      },
    );
    serveCloudLane("user-b", []);
    expect(markCloudEntryRead).not.toHaveBeenCalled();
  });

  it("drops a held click when the origin appears in the same render as an account switch", () => {
    setSignedInUser("user-a");
    const view = renderBridge();
    const route = {
      kind: "browserSession" as const,
      epicId: "epic-1",
      sessionId: "session-9",
      tabId: "browser-tab-3",
      requestingChatId: undefined,
    };

    act(() => {
      useNotificationEventsStore
        .getState()
        .recordClick(exactEnvelope(route, "host-h"));
    });
    expect(
      useNotificationEventsStore.getState().notificationEvent,
    ).not.toBeNull();

    act(() => {
      setSignedInUser("user-b");
      includeDirectoryEntry({
        ...mockLocalHostEntry,
        hostId: "host-h",
        label: "Browser Host",
      });
      view.rerender(
        <QueryClientProvider client={createTestQueryClient()}>
          <NotificationFocusBridge />
        </QueryClientProvider>,
      );
    });

    expect(activate).not.toHaveBeenCalled();
    expect(useNotificationsPopoverStore.getState().open).toBe(false);
    expect(useNotificationEventsStore.getState().notificationEvent).toBeNull();
  });

  it("consumes an account-A held click when the bridge remounts as account B", () => {
    setSignedInUser("user-a");
    const view = renderBridge();
    const route = {
      kind: "browserSession" as const,
      epicId: "epic-1",
      sessionId: "session-9",
      tabId: "browser-tab-3",
      requestingChatId: undefined,
    };

    act(() => {
      useNotificationEventsStore
        .getState()
        .recordClick(exactEnvelope(route, "host-h"));
    });
    expect(
      useNotificationEventsStore.getState().notificationEvent,
    ).not.toBeNull();
    expect(activate).not.toHaveBeenCalled();

    view.unmount();
    includeDirectoryEntry({
      ...mockLocalHostEntry,
      hostId: "host-h",
      label: "Browser Host",
    });
    setSignedInUser("user-b");
    renderBridge();

    expect(activate).not.toHaveBeenCalled();
    expect(useNotificationEventsStore.getState().notificationEvent).toBeNull();
    expect(useNotificationsPopoverStore.getState().open).toBe(false);
  });

  it("consumes a dispatched click so remounting the bridge cannot dispatch it again", () => {
    const view = renderBridge();

    act(() => {
      useNotificationEventsStore.getState().recordClick(
        buildNotificationActivationEnvelope({
          route: { kind: "epic", epicId: "epic-1" },
          feed: { source: "cloud", id: "remount-exact-click" },
          chimeEventType: "done",
          originHostId: null,
          sender: null,
        }),
      );
    });

    expect(activate).toHaveBeenCalledTimes(1);
    view.unmount();
    renderBridge();
    expect(activate).toHaveBeenCalledTimes(1);
  });

  it("refuses a listed-but-offline browser origin immediately", () => {
    const route = {
      kind: "browserSession" as const,
      epicId: "epic-1",
      sessionId: "session-9",
      tabId: "browser-tab-3",
      requestingChatId: undefined,
    };
    renderBridge();

    act(() => {
      useNotificationEventsStore
        .getState()
        .recordClick(exactEnvelope(route, "other-host"));
    });

    expect(activate).not.toHaveBeenCalled();
    expect(useNotificationsPopoverStore.getState()).toMatchObject({
      open: true,
      originUnavailable: true,
    });
  });

  it("routes a legacy known payload without opening the center or acknowledging", () => {
    renderBridge();

    act(() => {
      useNotificationEventsStore
        .getState()
        .recordClick({ kind: "epic", epicId: "epic-1" });
    });

    expect(useNotificationsPopoverStore.getState().open).toBe(false);
    expect(activate).toHaveBeenCalledTimes(1);
    expect(activate).toHaveBeenCalledWith({
      payload: { kind: "epic", epicId: "epic-1" },
      receivedAt: 1_777_768_800_000,
      feedId: null,
      originHostId: null,
      onResult: null,
    });
    expect(markAsRead).not.toHaveBeenCalled();
  });

  it("routes a legacy artifact payload without opening the center or acknowledging", () => {
    renderBridge();

    act(() => {
      useNotificationEventsStore.getState().recordClick({
        kind: "artifact",
        epicId: "epic-2",
        artifactId: "artifact-7",
        threadId: "thread-3",
      });
    });

    expect(useNotificationsPopoverStore.getState().open).toBe(false);
    expect(activate).toHaveBeenCalledTimes(1);
    expect(activate).toHaveBeenCalledWith({
      payload: {
        kind: "artifact",
        epicId: "epic-2",
        artifactId: "artifact-7",
        threadId: "thread-3",
      },
      receivedAt: 1_777_768_800_000,
      feedId: null,
      originHostId: null,
      onResult: null,
    });
    expect(markAsRead).not.toHaveBeenCalled();
  });

  it.each([
    [
      "approval",
      {
        kind: "approval" as const,
        epicId: "epic-legacy",
        chatId: "chat-legacy",
        approvalId: "approval-legacy",
        sessionId: undefined,
        artifactId: undefined,
      },
    ],
    [
      "interview",
      {
        kind: "interview" as const,
        epicId: "epic-legacy",
        chatId: "chat-legacy",
        interviewBlockId: "interview-legacy",
      },
    ],
  ])("fails closed for a null-origin legacy %s payload", (_label, payload) => {
    renderBridge();

    act(() => {
      useNotificationEventsStore.getState().recordClick(payload);
    });

    expect(useNotificationsPopoverStore.getState().open).toBe(true);
    expect(activate).not.toHaveBeenCalled();
    expect(markAsRead).not.toHaveBeenCalled();
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it("routes a legacy chat payload without opening the center or acknowledging", () => {
    renderBridge();

    act(() => {
      useNotificationEventsStore
        .getState()
        .recordClick({ kind: "chat", epicId: "epic-9", chatId: "chat-1" });
    });

    expect(useNotificationsPopoverStore.getState().open).toBe(false);
    expect(activate).toHaveBeenCalledTimes(1);
    expect(activate).toHaveBeenCalledWith({
      payload: { kind: "chat", epicId: "epic-9", chatId: "chat-1" },
      receivedAt: 1_777_768_800_000,
      feedId: null,
      originHostId: null,
      onResult: null,
    });
    expect(markAsRead).not.toHaveBeenCalled();
  });

  it("routes in-app Chat toast clicks without opening the popover", () => {
    useEpicCanvasStore.getState().openEpicTab("epic-in-app", "In-app epic");
    renderBridge();

    act(() => {
      useNotificationEventsStore.getState().recordInAppClick(
        {
          kind: "chat",
          epicId: "epic-in-app",
          chatId: "chat-in-app",
        },
        1_777_768_800_123,
      );
    });

    expect(useNotificationsPopoverStore.getState().open).toBe(false);
    expect(activate).toHaveBeenCalledTimes(1);
    expect(activate).toHaveBeenCalledWith({
      payload: {
        kind: "chat",
        epicId: "epic-in-app",
        chatId: "chat-in-app",
      },
      receivedAt: 1_777_768_800_123,
      feedId: null,
      originHostId: null,
      onResult: null,
    });
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it("parses and routes terminal payloads to their exact canvas tile", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-terminal", "Terminal epic");
    store.openTileInTab(tabId, {
      id: "terminal-1",
      instanceId: "terminal-instance-1",
      type: "terminal",
      name: "Terminal",
      titleSource: "manual",
      hostId: "host-1",
      cwd: "/repo",
    });
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined || canvas.activePaneId === null) {
      throw new Error("expected terminal canvas");
    }
    const paneId = canvas.activePaneId;
    const terminalPayload = {
      kind: "terminal" as const,
      epicId: "epic-terminal",
      terminalId: "terminal-1",
      tabId,
      paneId,
      tileInstanceId: "terminal-instance-1",
    };
    renderBridge();

    act(() => {
      useNotificationEventsStore.getState().recordClick(terminalPayload);
    });

    // Routable payloads activate and leave the center closed (legacy path:
    // feedId/onResult stay null - no envelope to acknowledge against).
    expect(useNotificationsPopoverStore.getState().open).toBe(false);
    expect(activate).toHaveBeenCalledTimes(1);
    expect(activate).toHaveBeenCalledWith({
      payload: terminalPayload,
      receivedAt: 1_777_768_800_000,
      feedId: null,
      originHostId: null,
      onResult: null,
    });
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it.each([
    ["session", { kind: "session", sessionId: "session-1" }],
    [
      "approval missing chat",
      {
        kind: "approval",
        sessionId: "session-2",
        approvalId: "approval-1",
        artifactId: "artifact-9",
      },
    ],
    ["artifact without epicId", { kind: "artifact", artifactId: "artifact-8" }],
  ])(
    "opens the center without activating for non-routable legacy %s payloads",
    (_label, payload) => {
      renderBridge();

      act(() => {
        useNotificationEventsStore.getState().recordClick(payload);
      });

      expect(useNotificationsPopoverStore.getState().open).toBe(true);
      expect(activate).not.toHaveBeenCalled();
      expect(markAsRead).not.toHaveBeenCalled();
    },
  );

  it("routes a V1 origin-valid envelope directly without opening the center", () => {
    renderBridge();
    const envelope = buildNotificationActivationEnvelope({
      route: { kind: "chat", epicId: "epic-9", chatId: "chat-1" },
      feed: { source: "host", id: "n-9" },
      chimeEventType: "done",
      originHostId: mockLocalHostEntry.hostId,
      sender: null,
    });

    act(() => {
      useNotificationEventsStore.getState().recordClick(envelope);
    });

    expect(useNotificationsPopoverStore.getState().open).toBe(false);
    expect(activate).toHaveBeenCalledTimes(1);
    const firstCall = activate.mock.calls[0][0];
    expect(firstCall).toMatchObject({
      payload: envelope.route,
      receivedAt: 1_777_768_800_000,
      feedId: "host:n-9",
    });
    expect(typeof firstCall.onResult).toBe("function");
  });

  it("acknowledges the correlated feed only on V1 success", () => {
    seedHostRow("n-1");
    renderBridge();
    const envelope = buildNotificationActivationEnvelope({
      route: {
        kind: "approval",
        epicId: "epic-1",
        chatId: "chat-1",
        approvalId: "approval-1",
        sessionId: undefined,
        artifactId: undefined,
      },
      feed: { source: "host", id: "n-1" },
      chimeEventType: "needs_action",
      originHostId: mockLocalHostEntry.hostId,
      sender: null,
    });

    act(() => {
      useNotificationEventsStore.getState().recordClick(envelope);
    });

    const onResult = activate.mock.calls[0][0].onResult;
    expect(typeof onResult).toBe("function");
    if (onResult === null) {
      throw new Error("expected onResult callback");
    }

    act(() => {
      onResult("failure");
    });
    expect(markAsRead).not.toHaveBeenCalled();

    act(() => {
      onResult("success");
    });
    expect(markAsRead).toHaveBeenCalledTimes(1);
    expect(markAsRead).toHaveBeenCalledWith("host:n-1");
  });

  it("origin-mismatch opens origin-unavailable center without routing, acknowledging, or switching hosts", () => {
    renderBridge();
    const envelope = buildNotificationActivationEnvelope({
      route: {
        kind: "approval",
        epicId: "epic-1",
        chatId: "chat-1",
        approvalId: "approval-1",
        sessionId: undefined,
        artifactId: undefined,
      },
      feed: { source: "host", id: "n-cross" },
      chimeEventType: "needs_action",
      originHostId: "other-host",
      sender: null,
    });

    act(() => {
      useNotificationEventsStore.getState().recordClick(envelope);
    });

    const popover = useNotificationsPopoverStore.getState();
    expect(popover.open).toBe(true);
    expect(popover.originUnavailable).toBe(true);
    expect(popover.originUnavailableHostLabel).toBe("Other Machine");
    expect(activate).not.toHaveBeenCalled();
    expect(markAsRead).not.toHaveBeenCalled();
    expect(navigateSpy).not.toHaveBeenCalled();
    // Opening a notification must leave the serving computer unchanged.
    expect(activeHostIdRef.value).toBe(mockLocalHostEntry.hostId);
  });

  it("opens the center for a non-routable V1 route without activating", () => {
    renderBridge();
    const envelope = buildNotificationActivationEnvelope({
      route: { kind: "session", sessionId: "session-1" },
      feed: { source: "host", id: "n-session" },
      chimeEventType: "done",
      originHostId: mockLocalHostEntry.hostId,
      sender: null,
    });

    act(() => {
      useNotificationEventsStore.getState().recordClick(envelope);
    });

    expect(useNotificationsPopoverStore.getState().open).toBe(true);
    expect(useNotificationsPopoverStore.getState().originUnavailable).toBe(
      false,
    );
    expect(activate).not.toHaveBeenCalled();
    expect(markAsRead).not.toHaveBeenCalled();
  });

  it("routes a host-less V1 envelope (null origin) without opening the center", () => {
    renderBridge();
    const envelope = buildNotificationActivationEnvelope({
      route: { kind: "epic", epicId: "epic-local" },
      feed: { source: "app-local", id: "local-1" },
      chimeEventType: "failure",
      originHostId: null,
      sender: null,
    });

    act(() => {
      useNotificationEventsStore.getState().recordClick(envelope);
    });

    expect(useNotificationsPopoverStore.getState().open).toBe(false);
    const call = activate.mock.calls[0][0];
    expect(call).toMatchObject({
      payload: envelope.route,
      receivedAt: 1_777_768_800_000,
      feedId: "app-local:local-1",
    });
    expect(typeof call.onResult).toBe("function");
  });

  describe("native activation analytics", () => {
    it("emits zero analytics for legacy activation while still calling activate", () => {
      const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
      renderBridge();

      act(() => {
        useNotificationEventsStore
          .getState()
          .recordClick({ kind: "epic", epicId: "epic-1" });
      });

      expect(activate).toHaveBeenCalledTimes(1);
      expect(activate.mock.calls[0][0].onResult).toBeNull();
      expect(trackSpy).not.toHaveBeenCalled();
      trackSpy.mockRestore();
    });

    it("emits zero activation analytics on origin-unavailable open", () => {
      const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
      renderBridge();
      const envelope = buildNotificationActivationEnvelope({
        route: {
          kind: "approval",
          epicId: "epic-1",
          chatId: "chat-1",
          approvalId: "approval-1",
          sessionId: undefined,
          artifactId: undefined,
        },
        feed: { source: "host", id: "n-cross" },
        chimeEventType: "needs_action",
        originHostId: "other-host",
        sender: null,
      });

      act(() => {
        useNotificationEventsStore.getState().recordClick(envelope);
      });

      expect(useNotificationsPopoverStore.getState().open).toBe(true);
      expect(activate).not.toHaveBeenCalled();
      expect(
        trackSpy.mock.calls.filter(
          (call) => call[0] === AnalyticsEvent.NotificationActivationCompleted,
        ),
      ).toHaveLength(0);
      expect(
        trackSpy.mock.calls.filter(
          (call) => call[0] === AnalyticsEvent.NotificationMarkedRead,
        ),
      ).toHaveLength(0);
      trackSpy.mockRestore();
    });

    it("tracks native surface activation and activation-sourced mark-read for V1 success", () => {
      const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
      seedHostRow("n-9");
      renderBridge();
      const envelope = buildNotificationActivationEnvelope({
        route: { kind: "chat", epicId: "epic-9", chatId: "chat-1" },
        feed: { source: "host", id: "n-9" },
        chimeEventType: "done",
        originHostId: mockLocalHostEntry.hostId,
        sender: null,
      });

      act(() => {
        useNotificationEventsStore.getState().recordClick(envelope);
      });

      const onResult = activate.mock.calls[0][0].onResult;
      if (onResult === null) {
        throw new Error("expected onResult callback");
      }

      act(() => {
        onResult("failure");
      });
      expect(
        trackSpy.mock.calls.filter(
          (call) => call[0] === AnalyticsEvent.NotificationActivationCompleted,
        ),
      ).toEqual([
        [
          AnalyticsEvent.NotificationActivationCompleted,
          {
            category: "task",
            section: "recent",
            surface: "native",
            outcome: "failure",
          },
        ],
      ]);
      expect(
        trackSpy.mock.calls.filter(
          (call) => call[0] === AnalyticsEvent.NotificationMarkedRead,
        ),
      ).toHaveLength(0);

      act(() => {
        onResult("success");
      });
      expect(
        trackSpy.mock.calls.filter(
          (call) => call[0] === AnalyticsEvent.NotificationActivationCompleted,
        ),
      ).toHaveLength(2);
      expect(
        trackSpy.mock.calls.filter(
          (call) => call[0] === AnalyticsEvent.NotificationMarkedRead,
        ),
      ).toEqual([
        [
          AnalyticsEvent.NotificationMarkedRead,
          {
            category: "task",
            acknowledgment_source: "activation",
          },
        ],
      ]);
      trackSpy.mockRestore();
    });
  });
});

describe("a push that names who it was sent to", () => {
  // The server's format: the first 16 lowercase hex characters of the SHA-256
  // of the user id's UTF-8 bytes. These are "user-a" and "user-b".
  const TO_A = "fc95297aa4f56781";
  const TO_B = "eb1c58aa404f0ada";

  type Step =
    | { readonly signIn: "user-a" | "user-b" }
    | { readonly tap: string | null; readonly chatId: string };

  function take(step: Step): void {
    if ("signIn" in step) {
      setSignedInUser(step.signIn);
      return;
    }
    useNotificationEventsStore.getState().recordClick({
      ...buildNotificationActivationEnvelope({
        route: { kind: "chat", epicId: "epic-1", chatId: step.chatId },
        feed: { source: "cloud", id: step.chatId },
        chimeEventType: "done",
        originHostId: null,
        sender: null,
      }),
      recipient: step.tap,
    });
  }

  /** The chats opened so far, then the notification list if it was opened. */
  function shown(): string {
    return [
      ...activate.mock.calls.map(([input]) =>
        input.payload.kind === "chat" ? input.payload.chatId : "other",
      ),
      ...(useNotificationsPopoverStore.getState().open ? ["list"] : []),
    ].join(" ");
  }

  const tapA = { tap: TO_A, chatId: "first" };
  const laterTapA = { tap: TO_A, chatId: "second" };
  const signInA = { signIn: "user-a" } as const;
  const signInB = { signIn: "user-b" } as const;

  beforeEach(() => {
    __resetTabNavigationControllerForTesting();
    useAuthStore.getState().setSignedOut();
    useNotificationEventsStore.getState().clear();
    useNotificationsPopoverStore.getState().setOpen(false);
    activate.mockReset();
  });

  afterEach(() => {
    cleanup();
    useNotificationEventsStore.getState().clear();
    useNotificationsPopoverStore.getState().setOpen(false);
    useAuthStore.getState().setSignedOut();
  });

  it.each<{
    readonly order: string;
    readonly steps: readonly Step[];
    readonly after: readonly string[];
  }>([
    {
      order: "A's push, A signs in",
      steps: [tapA, signInA],
      after: ["", "first"],
    },
    {
      order: "A's push, B signs in",
      steps: [tapA, signInB],
      after: ["", "list"],
    },
    {
      order: "B signed in, A's push",
      steps: [signInB, tapA],
      after: ["", "list"],
    },
    {
      order: "A signed in, A's push",
      steps: [signInA, tapA],
      after: ["", "first"],
    },
    {
      order: "a push naming nobody, A signs in",
      steps: [{ tap: null, chatId: "first" }, signInA],
      after: ["first", "first"],
    },
    {
      order: "A signed in, a push naming nobody",
      steps: [signInA, { tap: null, chatId: "first" }],
      after: ["", "first"],
    },
    {
      order: "A's push, another of A's, A signs in",
      steps: [tapA, laterTapA, signInA],
      after: ["", "", "second"],
    },
    {
      order: "A's push, B's push, A signs in",
      steps: [tapA, { tap: TO_B, chatId: "second" }, signInA],
      after: ["", "", "list"],
    },
    {
      order: "A's push, a push naming nobody, A signs in",
      steps: [tapA, { tap: null, chatId: "second" }, signInA],
      after: ["", "second", "second"],
    },
  ])("$order", ({ steps, after }) => {
    renderBridge();

    expect(
      steps.map((step) => {
        act(() => take(step));
        return shown();
      }),
    ).toEqual(after);
  });
});
