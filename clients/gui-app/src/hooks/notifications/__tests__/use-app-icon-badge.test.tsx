import "@/components/layout/shell/__tests__/row-menu-list-host-stubs";

import "fake-indexeddb/auto";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type {
  HostNotificationEntry,
  HostNotificationsCloudFeedRow,
  HostNotificationsCloudFeedRowV112,
  HostNotificationsSummaryV110,
} from "@traycer/protocol/host/notifications/contracts";
import type { AppIconBadgeCountSource } from "@traycer-clients/shared/platform/runner-host";
import { createIndexedDbViewReplicaBackend } from "@traycer-clients/shared/view-replica/indexeddb-backend";
import { ViewReplicaStore } from "@traycer-clients/shared/view-replica/store";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { TestRouterProvider } from "../../../__tests__/with-test-router";
import { NotificationEmissionController } from "@/components/layout/bridges/notification-emission-controller";
import { createPhoneNotificationRig } from "@/components/layout/__tests__/phone-notification-test-rig";
import {
  resetSkillBell,
  seedSkillBell,
} from "@/components/notifications/__tests__/skill-bell-fixtures";
import { NotificationsBell } from "@/components/notifications/notifications-bell";
import { MobileNavDrawer } from "@/components/layout/shell/mobile-nav-drawer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAppIconBadge } from "@/hooks/notifications/use-app-icon-badge";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { __resetAppLocalNotificationsStoreForTests } from "@/stores/notifications/app-local-notifications-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { holdWaitingPrompts } from "@/stores/notifications/__tests__/waiting-prompts-fixture";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { DEFAULT_NOTIFICATION_NOTIFY } from "@/lib/notifications/notification-notify";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { usePushCountedSeveritiesStore } from "@/stores/notifications/counted-notification-severities-store";
import {
  notificationFeedReplicaAddress,
  notificationFeedReplicaService,
} from "@/lib/view-replica/notification-feed-replica";
import {
  VIEW_REPLICA_DB_NAME,
  viewReplicaStore,
} from "@/lib/view-replica/view-replica-store";
import {
  useAttentionNotificationIds,
  useMergedNotificationUnreadCount,
} from "@/stores/notifications/merged-notifications";
import { collabInviteRow } from "@/stores/notifications/__tests__/collab-invite-row-fixture";

// The notifications row is not exported. The drawer's task list and Tracy row
// ask a host runtime this file does not mount, so those reads are stubbed. The
// row's mark still comes from the notification stores the publisher reads.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
}));
vi.mock("@/hooks/epic/use-epic-open-assistant-mutation", () => ({
  useEpicOpenAssistant: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/home/use-history-query", () => ({
  useHistoryQuery: () => ({
    data: {
      items: [],
      totalCount: 0,
      hostRequiresCloudToList: false,
    },
    sort: "recent",
    createdSortAvailable: true,
    isPending: false,
    cloudPagePending: false,
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
    refetchTasks: () => Promise.resolve(),
    refetchOnScreen: () => Promise.resolve(),
    pageIdentity: "badge-page",
    fetchNextPage: () => undefined,
    hasNextPage: false,
    isFetchingNextPage: false,
    currentUserId: null,
    hostId: null,
    activityRefreshScope: "",
  }),
}));

vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => ({
  useEpicGetTaskContexts: () => ({
    tasksById: new Map(),
    localHomedTaskIds: new Set<string>(),
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
    refetchBatches: [],
  }),
}));

vi.mock("@/hooks/notifications/use-notification-indicators-query", () => ({
  useNotificationIndicators: () => ({ epics: {}, chats: {} }),
}));

const notificationFeedModeRef = vi.hoisted(() => ({
  value: "local" as "local" | "cloud",
}));
const markAsRead = vi.hoisted(() => vi.fn());

vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => {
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

vi.mock("@/stores/notifications/merged-notifications", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/stores/notifications/merged-notifications")
    >();
  return {
    ...actual,
    useNotificationReadActions: () => ({
      markAsRead,
    }),
  };
});

const SIGNED_IN_PROFILE = {
  userId: "badge-user",
  userName: "Badge User",
  email: "badge@example.com",
} as const;

const NEEDS_YOU = 4;
const ATTENTION = 7;
const QUIET_UNREAD = 3;
const ATTENTION_OVER_CAP = 120;

function signIn(): void {
  useAuthStore.getState().setSignedIn(
    SIGNED_IN_PROFILE,
    {
      userId: SIGNED_IN_PROFILE.userId,
      username: SIGNED_IN_PROFILE.userName,
    },
    [],
  );
}

function resetPlanes(): void {
  __resetHostNotificationsStoreForTests();
  __resetAppLocalNotificationsStoreForTests();
  useCloudNotificationsStore.getState().reset();
  resetSkillBell();
  useSettingsStore.setState({
    notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
  });
  useNotificationsPopoverStore.getState().setOpen(false);
  useMobileNavStore.setState({ open: false });
  window.localStorage.clear();
}

/** An unread approval prompt the host holds, made at `updatedAt`. */
function hostPrompt(id: string, updatedAt: number): HostNotificationEntry {
  return {
    id,
    updatedAt,
    readAt: null,
    kind: "approval.requested",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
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
      agentName: "Agent",
      taskTitle: "Task",
      outcome: "errored",
    },
  };
}

/** A read completion the cloud copy holds, made at `updatedAt`. */
function readCloudRow(
  entryId: string,
  updatedAt: number,
): HostNotificationsCloudFeedRow {
  return {
    entryId,
    originHostId: "host-cloud",
    coalesceKey: `agent.stopped:${entryId}`,
    entry: {
      id: entryId,
      updatedAt,
      readAt: updatedAt,
      kind: "agent.stopped",
      sourceRef: entryId,
      severity: "done",
      outcome: "completed",
      epicId: "epic-1",
      chatId: "chat-1",
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        outcome: "completed",
      },
    },
    presentation: { epicTitle: null, chatTitle: null },
  };
}

function applyHostEntries(entries: ReadonlyArray<HostNotificationEntry>): void {
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries, nextCursor: null },
    recent: { entries, nextCursor: null },
    summary: { unreadCount: entries.length, attentionCount: entries.length },
  });
}

function applyHostSummary(unreadCount: number, attentionCount: number): void {
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: [], nextCursor: null },
    recent: { entries: [], nextCursor: null },
    summary: { unreadCount, attentionCount },
  });
}

/** `count` prompts waiting while the host summary's counts are unknown. */
function holdWaitingWithUnknownSummary(count: number): void {
  holdWaitingPrompts(count, { unreadCount: 0, attentionCount: 0 });
  useHostNotificationsStore.getState().markSummaryUnknown();
}

function applyFailureFeed(): void {
  const failure = hostFailure("failure-for-badge", 10, null);
  const summary = {
    unreadCount: 1,
    attentionCount: 1,
    bySeverity: {
      info: { unread: 0, attention: 0 },
      needs_action: { unread: 0, attention: 0 },
      failure: { unread: 1, attention: 1 },
      done: { unread: 0, attention: 0 },
    },
  } satisfies HostNotificationsSummaryV110;
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: [failure], nextCursor: null },
    recent: { entries: [failure], nextCursor: null },
    summary,
  });
}

function Publisher(): null {
  useAppIconBadge();
  return null;
}

async function renderPublisher(input: {
  readonly countSource: AppIconBadgeCountSource;
  readonly drawer: boolean;
  readonly setCount: (count: number) => Promise<void>;
}): Promise<RenderResult> {
  const runnerHost = createFakeRunnerHost({
    appIconBadge: {
      countSource: input.countSource,
      setCount: input.setCount,
    },
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <TooltipProvider>
          <TestRouterProvider>
            <Publisher />
            <NotificationsBell />
            {input.drawer ? <MobileNavDrawer /> : null}
          </TestRouterProvider>
        </TooltipProvider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  // The in-memory router paints its root on a later turn.
  await screen.findByTestId("notifications-bell");
  return view;
}

async function expectPublished(
  counts: readonly number[],
  count: number,
): Promise<void> {
  await waitFor(() => {
    expect(counts.at(-1)).toBe(count);
  });
}

function renderedInteger(testId: string): number {
  const text = screen.getByTestId(testId).textContent.trim();
  const value = Number(text);
  if (!Number.isInteger(value)) {
    throw new Error(`${testId} rendered ${JSON.stringify(text)}`);
  }
  return value;
}

function expectNoBellNumber(): void {
  expect(screen.queryByTestId("notifications-needs-you-count")).toBeNull();
  expect(screen.queryByTestId("notifications-attention-count")).toBeNull();
}

function expectNoRowNumber(): void {
  expect(
    screen.queryByTestId("mobile-notifications-attention-badge"),
  ).toBeNull();
}

describe("useAppIconBadge", () => {
  beforeEach(() => {
    resetPlanes();
    signIn();
  });

  afterEach(() => {
    cleanup();
    notificationFeedModeRef.value = "local";
    resetPlanes();
    useAuthStore.getState().setSignedOut();
  });

  it.each([
    { page: "an uncounted invitation", saved: 0, mixed: false },
    { page: "an already counted invitation", saved: 1, mixed: false },
    { page: "a muted invitation beside a failure", saved: 1, mixed: true },
  ])(
    "shows one badge for $page before and after the first snapshot",
    async ({ saved, mixed }) => {
      notificationFeedModeRef.value = "cloud";
      const accountId = SIGNED_IN_PROFILE.userId;
      const address = notificationFeedReplicaAddress(
        accountId,
        "badge-cloud-tier",
      );
      if (address === null) throw new Error("Expected a feed address");
      const rows: HostNotificationsCloudFeedRowV112[] = [
        collabInviteRow({
          entryId: "invite",
          epicId: "invited-task",
          readAt: null,
        }),
      ];
      if (mixed) {
        rows.push({
          ...readCloudRow("failure", 9),
          entry: hostFailure("failure", 9, null),
        });
        useSettingsStore.setState({
          notificationNotify: {
            ...DEFAULT_NOTIFICATION_NOTIFY,
            needs_action: false,
          },
        });
      }

      const previous = new ViewReplicaStore(
        createIndexedDbViewReplicaBackend(
          () => globalThis.indexedDB,
          VIEW_REPLICA_DB_NAME,
        ),
      );
      onTestFinished(() =>
        viewReplicaStore.evict({ kind: "identity-retired" }),
      );
      await previous.warm(accountId);
      previous.write(
        notificationFeedReplicaService,
        address,
        {
          rows,
          summary: {
            totalCount: rows.length,
            unreadCount: saved,
            attentionCount: saved,
          },
          cloudFeedVersion: { major: 1, minor: 12 },
        },
        { observedAt: 100, sourceGeneration: 7 },
      );
      await previous.drain();

      await viewReplicaStore.warm(accountId);
      const hit = viewReplicaStore.read(
        notificationFeedReplicaService,
        address,
      );
      if (hit === null) throw new Error("Expected the previous feed page");
      const store = useCloudNotificationsStore.getState();
      store.seedFromReplica({
        ...hit.page,
        accountId,
        sourceGeneration: hit.sourceGeneration,
      });
      const counts: number[] = [];
      await renderPublisher({
        countSource: "attention",
        drawer: false,
        setCount: (count) => {
          counts.push(count);
          return Promise.resolve();
        },
      });
      const { result } = renderHook(() => ({
        unread: useMergedNotificationUnreadCount(),
        attention: useAttentionNotificationIds().length,
      }));
      function expectCounts(): void {
        expect(result.current).toEqual({
          unread: rows.length,
          attention: rows.length,
        });
        expect(renderedInteger("notifications-attention-count")).toBe(1);
        expect(new Set(counts)).toEqual(new Set([1]));
      }
      expect(useCloudNotificationsStore.getState().paintedFrom).toBe("replica");
      expectCounts();
      act(() => {
        store.applySnapshot({
          rows,
          summary: {
            totalCount: rows.length,
            unreadCount: rows.length,
            attentionCount: rows.length,
          },
          version: 8,
        });
      });
      expect(useCloudNotificationsStore.getState().paintedFrom).toBe("live");
      expectCounts();
    },
  );

  it("publishes the number the bell renders for each mark", async () => {
    const counts: number[] = [];
    await renderPublisher({
      countSource: "bell",
      drawer: false,
      setCount: (count) => {
        counts.push(count);
        return Promise.resolve();
      },
    });

    expect(screen.getByTestId("notifications-unknown-indicator")).toBeTruthy();
    expectNoBellNumber();
    await expectPublished(counts, 0);

    act(() => {
      holdWaitingWithUnknownSummary(NEEDS_YOU);
    });
    expect(renderedInteger("notifications-needs-you-count")).toBe(NEEDS_YOU);
    expect(screen.queryByTestId("notifications-unknown-indicator")).toBeNull();
    await expectPublished(counts, NEEDS_YOU);

    act(() => {
      holdWaitingWithUnknownSummary(0);
    });
    expect(screen.getByTestId("notifications-unknown-indicator")).toBeTruthy();
    expectNoBellNumber();
    await expectPublished(counts, 0);

    act(() => {
      holdWaitingPrompts(NEEDS_YOU, { unreadCount: 0, attentionCount: 0 });
    });
    expect(renderedInteger("notifications-needs-you-count")).toBe(NEEDS_YOU);
    expect(screen.queryByTestId("notifications-unknown-indicator")).toBeNull();
    expect(screen.queryByTestId("notifications-quiet-dot")).toBeNull();
    await expectPublished(counts, NEEDS_YOU);

    act(() => {
      applyHostSummary(0, ATTENTION);
    });
    expect(renderedInteger("notifications-attention-count")).toBe(ATTENTION);
    expect(screen.queryByTestId("notifications-needs-you-count")).toBeNull();
    await expectPublished(counts, ATTENTION);

    act(() => {
      applyHostSummary(QUIET_UNREAD, 0);
    });
    expect(screen.getByTestId("notifications-quiet-dot")).toBeTruthy();
    expectNoBellNumber();
    await expectPublished(counts, 0);

    act(() => {
      applyHostSummary(0, 0);
    });
    expectNoBellNumber();
    expect(screen.queryByTestId("notifications-quiet-dot")).toBeNull();
    expect(screen.queryByTestId("notifications-unknown-indicator")).toBeNull();
    await expectPublished(counts, 0);
  });

  it("publishes the waiting prompts alone while changed-without-approval lines wait, and nothing for the lines", async () => {
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, info: true },
    });
    const counts: number[] = [];
    await renderPublisher({
      countSource: "bell",
      drawer: false,
      setCount: (count) => {
        counts.push(count);
        return Promise.resolve();
      },
    });

    act(() => {
      seedSkillBell(SIGNED_IN_PROFILE.userId, { decisions: 0, notices: 2 });
      holdWaitingPrompts(NEEDS_YOU, { unreadCount: 0, attentionCount: 0 });
    });
    expect(renderedInteger("notifications-needs-you-count")).toBe(NEEDS_YOU);
    await expectPublished(counts, NEEDS_YOU);

    act(() => {
      applyHostSummary(0, 0);
    });
    // The lines are left: a dot, which the icon does not carry.
    expect(screen.getByTestId("notifications-quiet-dot")).toBeTruthy();
    expectNoBellNumber();
    await expectPublished(counts, 0);
  });

  it("publishes the failures alone while waiting skill rows wait beside them, and nothing for the rows", async () => {
    const counts: number[] = [];
    await renderPublisher({
      countSource: "bell",
      drawer: false,
      setCount: (count) => {
        counts.push(count);
        return Promise.resolve();
      },
    });

    act(() => {
      applyHostSummary(0, ATTENTION);
      seedSkillBell(SIGNED_IN_PROFILE.userId, { decisions: 2, notices: 0 });
    });
    expect(renderedInteger("notifications-attention-count")).toBe(ATTENTION);
    await expectPublished(counts, ATTENTION);

    act(() => {
      applyHostSummary(0, 0);
    });
    // Only the rows are left: a dot, which the icon does not carry.
    expect(screen.getByTestId("notifications-quiet-dot")).toBeTruthy();
    expectNoBellNumber();
    await expectPublished(counts, 0);
  });

  it("publishes zero for waiting prompts while Needs action is switched off", async () => {
    const counts: number[] = [];
    useSettingsStore.setState({
      notificationNotify: {
        ...DEFAULT_NOTIFICATION_NOTIFY,
        needs_action: false,
      },
    });
    await renderPublisher({
      countSource: "bell",
      drawer: false,
      setCount: (count) => {
        counts.push(count);
        return Promise.resolve();
      },
    });
    act(() => {
      holdWaitingPrompts(NEEDS_YOU, { unreadCount: 0, attentionCount: 0 });
    });
    expect(screen.queryByTestId("notifications-needs-you-badge")).toBeNull();
    await expectPublished(counts, 0);
  });

  it.each([
    { countSource: "bell" as const, drawer: false },
    { countSource: "attention" as const, drawer: true },
  ])(
    "publishes only enabled Failure counts for the $countSource app-icon source",
    async ({ countSource, drawer }) => {
      const counts: number[] = [];
      if (drawer) useMobileNavStore.setState({ open: true });
      await renderPublisher({
        countSource,
        drawer,
        setCount: (count) => {
          counts.push(count);
          return Promise.resolve();
        },
      });
      act(() => applyFailureFeed());
      expect(
        useHostNotificationsStore.getState().byId["failure-for-badge"]?.readAt,
      ).toBeNull();
      await expectPublished(counts, 1);

      act(() => {
        useSettingsStore.setState({
          notificationNotify: {
            ...DEFAULT_NOTIFICATION_NOTIFY,
            failure: false,
          },
        });
      });
      await expectPublished(counts, 0);

      act(() => {
        useSettingsStore.setState({
          notificationNotify: {
            ...DEFAULT_NOTIFICATION_NOTIFY,
            failure: true,
          },
        });
      });
      await expectPublished(counts, 1);
    },
  );

  it("clears the phone header, drawer, and app-icon marks when Push mutes a kind", async () => {
    const counts: number[] = [];
    const phone = createPhoneNotificationRig({
      userId: SIGNED_IN_PROFILE.userId,
      permission: "granted",
      muted: [],
      readsHeld: false,
      cachedMuted: null,
      rejectReread: false,
      appIconBadge: {
        countSource: "attention",
        setCount: (count) => {
          counts.push(count);
          return Promise.resolve();
        },
      },
    });
    useMobileNavStore.setState({ open: true });
    render(
      <QueryClientProvider client={phone.queryClient}>
        <RunnerHostProvider runnerHost={phone.runnerHost}>
          <TooltipProvider>
            <TestRouterProvider>
              <NotificationEmissionController />
              <Publisher />
              <MobileNavDrawer />
            </TestRouterProvider>
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );
    await screen.findByTestId("mobile-notifications-button");
    await waitFor(() => {
      expect(usePushCountedSeveritiesStore.getState()).toMatchObject({
        userId: SIGNED_IN_PROFILE.userId,
        delivers: { failure: true },
      });
    });

    act(() => applyFailureFeed());
    expect(renderedInteger("mobile-notifications-attention-count")).toBe(1);
    await expectPublished(counts, 1);

    act(() => {
      phone.push.setStoredMuted(["failure"]);
      phone.push.fireChange();
    });
    await waitFor(() => {
      expect(usePushCountedSeveritiesStore.getState()).toMatchObject({
        userId: SIGNED_IN_PROFILE.userId,
        delivers: { failure: false },
      });
    });
    await waitFor(expectNoRowNumber);
    expect(
      useHostNotificationsStore.getState().byId["failure-for-badge"]?.readAt,
    ).toBeNull();
    await expectPublished(counts, 0);
  });

  it("publishes the phone row's attention count and ignores needs-you", async () => {
    const counts: number[] = [];
    useMobileNavStore.setState({ open: true });
    await renderPublisher({
      countSource: "attention",
      drawer: true,
      setCount: (count) => {
        counts.push(count);
        return Promise.resolve();
      },
    });

    const row = await screen.findByTestId("mobile-notifications-button");
    expect(row.getAttribute("aria-label")).toBe(
      "Notifications, status unavailable",
    );
    expect(screen.getByTestId("notifications-unknown-indicator")).toBeTruthy();
    expectNoRowNumber();
    await expectPublished(counts, 0);

    act(() => {
      holdWaitingWithUnknownSummary(NEEDS_YOU);
    });
    expect(renderedInteger("notifications-needs-you-count")).toBe(NEEDS_YOU);
    expect(row.getAttribute("aria-label")).toBe(
      "Notifications, status unavailable",
    );
    expectNoRowNumber();
    await expectPublished(counts, 0);
    expect(counts.includes(NEEDS_YOU)).toBe(false);

    act(() => {
      holdWaitingPrompts(NEEDS_YOU, { unreadCount: 0, attentionCount: 0 });
    });
    expect(renderedInteger("notifications-needs-you-count")).toBe(NEEDS_YOU);
    expect(row.getAttribute("aria-label")).toBe("Notifications");
    expectNoRowNumber();
    expect(screen.queryByTestId("mobile-notifications-quiet-dot")).toBeNull();
    await expectPublished(counts, 0);
    expect(counts.includes(NEEDS_YOU)).toBe(false);

    act(() => {
      applyHostSummary(0, ATTENTION);
    });
    expect(renderedInteger("notifications-attention-count")).toBe(ATTENTION);
    expect(renderedInteger("mobile-notifications-attention-count")).toBe(
      ATTENTION,
    );
    await expectPublished(counts, ATTENTION);

    act(() => {
      holdWaitingPrompts(NEEDS_YOU, {
        unreadCount: 0,
        attentionCount: ATTENTION,
      });
    });
    expect(renderedInteger("notifications-needs-you-count")).toBe(NEEDS_YOU);
    expect(screen.queryByTestId("notifications-attention-count")).toBeNull();
    expect(renderedInteger("mobile-notifications-attention-count")).toBe(
      ATTENTION,
    );
    await expectPublished(counts, ATTENTION);
    expect(counts.includes(NEEDS_YOU)).toBe(false);

    act(() => {
      applyHostSummary(QUIET_UNREAD, 0);
    });
    expect(screen.getByTestId("notifications-quiet-dot")).toBeTruthy();
    expect(screen.getByTestId("mobile-notifications-quiet-dot")).toBeTruthy();
    expectNoBellNumber();
    expectNoRowNumber();
    await expectPublished(counts, 0);

    act(() => {
      applyHostSummary(0, 0);
    });
    expect(row.getAttribute("aria-label")).toBe("Notifications");
    expectNoBellNumber();
    expectNoRowNumber();
    expect(screen.queryByTestId("notifications-quiet-dot")).toBeNull();
    expect(screen.queryByTestId("mobile-notifications-quiet-dot")).toBeNull();
    expect(screen.queryByTestId("notifications-unknown-indicator")).toBeNull();
    await expectPublished(counts, 0);

    act(() => {
      applyHostSummary(0, ATTENTION_OVER_CAP);
    });
    // Every badge caps at 99+; only the app icon publishes the real count.
    expect(
      screen.getByTestId("notifications-attention-count").textContent.trim(),
    ).toBe("99+");
    expect(
      screen
        .getByTestId("mobile-notifications-attention-badge")
        .textContent.trim(),
    ).toBe("99+");
    await expectPublished(counts, ATTENTION_OVER_CAP);
  });

  it("publishes the cloud count through a cloud-lane reconnect, and a host prompt made after it", async () => {
    notificationFeedModeRef.value = "cloud";
    const counts: number[] = [];
    await renderPublisher({
      countSource: "attention",
      drawer: false,
      setCount: (count) => {
        counts.push(count);
        return Promise.resolve();
      },
    });

    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [readCloudRow("cloud-read", 2_000)],
        summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
        version: 1,
      });
      useCloudNotificationsStore.getState().setConnectionState("reconnecting");
      // The host's opening projection still holds a prompt the cloud has
      // since let go; the copy's version is reported, and its delta is not
      // here yet.
      applyHostEntries([hostPrompt("stale-prompt", 1_000)]);
      useHostNotificationsStore.setState({ copyReport: 1 });
    });
    await expectPublished(counts, 0);
    expect(counts.includes(1)).toBe(false);

    act(() => {
      useHostNotificationsStore.getState().applyCopyDelta({
        rows: [hostPrompt("new-prompt", 3_000)],
        patches: [],
        hiddenIds: [],
        copyVersion: 1,
      });
    });
    // The bell draws the waiting prompt in amber; the icon keeps its own count.
    expect(renderedInteger("notifications-needs-you-count")).toBe(1);
    await expectPublished(counts, 1);
  });

  it("drops the icon when a copy-delta patch reads its prompt during an outage", async () => {
    notificationFeedModeRef.value = "cloud";
    const counts: number[] = [];
    await renderPublisher({
      countSource: "attention",
      drawer: false,
      setCount: (count) => {
        counts.push(count);
        return Promise.resolve();
      },
    });
    const done = readCloudRow("copy-prompt", 1_000);
    const prompt: HostNotificationsCloudFeedRow = {
      ...done,
      coalesceKey: "approval.requested:copy-prompt",
      entry: {
        ...done.entry,
        kind: "approval.requested",
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
        readAt: null,
        payload: {
          kind: "approval",
          epicId: "epic-1",
          chatId: "chat-1",
          chatTitle: "Deploy checkout fix",
          taskTitle: "Checkout notifications",
          approvalId: "copy-prompt",
        },
      },
    };

    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [prompt],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 4,
      });
      useCloudNotificationsStore.getState().setConnectionState("reconnecting");
      applyHostEntries([hostPrompt("stale-prompt", 500)]);
      useHostNotificationsStore.setState({ copyReport: 4 });
    });
    await expectPublished(counts, 1);

    act(() => {
      useHostNotificationsStore.getState().applyCopyDelta({
        rows: [],
        patches: [{ entryId: "copy-prompt", readAt: 5, resolvedAt: 6 }],
        hiddenIds: [],
        copyVersion: 4,
      });
    });
    await expectPublished(counts, 0);
    expectNoBellNumber();
  });

  it("publishes 0 when the session signs out", async () => {
    const counts: number[] = [];
    act(() => {
      holdWaitingPrompts(NEEDS_YOU, { unreadCount: 0, attentionCount: 0 });
    });
    await renderPublisher({
      countSource: "bell",
      drawer: false,
      setCount: (count) => {
        counts.push(count);
        return Promise.resolve();
      },
    });

    expect(renderedInteger("notifications-needs-you-count")).toBe(NEEDS_YOU);
    await expectPublished(counts, NEEDS_YOU);

    act(() => {
      useAuthStore.getState().setSignedOut();
    });

    await expectPublished(counts, 0);
  });

  it("publishes 0 when the publisher unmounts", async () => {
    const counts: number[] = [];
    act(() => {
      applyHostSummary(0, ATTENTION);
    });
    const view = await renderPublisher({
      countSource: "bell",
      drawer: false,
      setCount: (count) => {
        counts.push(count);
        return Promise.resolve();
      },
    });

    expect(renderedInteger("notifications-attention-count")).toBe(ATTENTION);
    await expectPublished(counts, ATTENTION);

    view.unmount();

    await expectPublished(counts, 0);
  });
});
