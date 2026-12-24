import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import * as Y from "yjs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type AnyRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createHostReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { NotificationsPopover } from "@/components/notifications/notifications-popover";
import {
  __resetAppLocalNotificationsStoreForTests,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import {
  __resetNotificationsStoreForTests,
  openNotificationsStream,
} from "@/stores/notifications/notifications-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import {
  skillChangeFeedId,
  useSkillChangeLinesStore,
} from "@/stores/notifications/skill-change-lines-store";
import {
  useSkillReviewRequestsStore,
  type SkillReviewRequest,
} from "@/stores/notifications/skill-review-requests-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import {
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import { PERSONAL_CONFIGURATION_ID } from "@/lib/settings-environment-pages";
import type { NotificationsStreamCallbacks } from "@traycer-clients/shared/host-transport/notifications-stream-client";
import {
  type NotificationEntry,
  NOTIFICATION_EVENT_TYPES,
} from "@traycer/protocol/notifications/notification-entry";
import {
  type NotificationRoomEntryMap,
  NOTIFICATIONS_ARRAY_KEY,
  createNotificationRoomEntryMap,
} from "@traycer/protocol/notifications/notification-room";
import type {
  HostNotificationEntry,
  HostNotificationsAttentionCursor,
  HostNotificationsChronologicalCursor,
} from "@traycer/protocol/host/notifications/contracts";
import { ALL_NOTIFICATION_CATEGORIES } from "@/lib/notifications/notification-category";
import { ALL_NOTIFICATION_SEVERITIES } from "@/lib/notifications/notification-severity";
import { DEFAULT_NOTIFICATION_NOTIFY } from "@/lib/notifications/notification-notify";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useNotificationCenterGeometry } from "@/hooks/notifications/use-notification-center-geometry";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  changedWithoutApprovalLine,
  waitingSkillRequest,
} from "./skill-bell-fixtures";
import type { SkillChangeLine } from "@/stores/notifications/skill-change-lines-store";
import type { HostNotificationSeverity } from "@traycer/protocol/host/notifications/contracts";

const reconnectEngine = createHostReconnectEngine();

const hostRequestMock = vi.hoisted(() => vi.fn());

/**
 * `createRequesterForHostId` is not optional decoration: production resolves
 * the app-wide host through the spine's id-pinned requester (redesign P4.2),
 * so a stub without it takes the subject down at first render rather than
 * failing an assertion. One host per fixture means the requester IS the
 * client, which is what makes the self-return honest here.
 */
interface StubHostClient {
  readonly request: typeof hostRequestMock;
  readonly getActiveHostId: () => string | null;
  readonly createRequesterForHostId: (hostId: string | null) => StubHostClient;
}

const hostBindingState = vi.hoisted(() => ({
  current: null as { readonly hostClient: StubHostClient } | null,
}));

const activeHostIdRef = vi.hoisted(() => ({
  value: null as string | null,
}));

const directoryRef = vi.hoisted(() => ({
  value: null as {
    findById: (hostId: string) => typeof mockLocalHostEntry | null;
  } | null,
}));

vi.mock("@/lib/host", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => hostBindingState.current,
  };
});

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => activeHostIdRef.value,
}));

// The notification streams belong to the local computer. Drive their owner
// through the same fixture as the notification resolver.
vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () => activeHostIdRef.value,
  useNotificationResolveHost: () => ({
    hostId: activeHostIdRef.value,
    client: hostBindingState.current?.hostClient ?? null,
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

vi.mock("@/lib/host-error-toast", () => ({
  toastFromHostError: vi.fn(),
}));

const TASK_TITLE = "Checkout notification title";

function seedEntries(
  callbacks: NotificationsStreamCallbacks,
  entries: ReadonlyArray<NotificationEntry>,
): void {
  const donor = new Y.Doc();
  const arr = donor.getArray<NotificationRoomEntryMap>(NOTIFICATIONS_ARRAY_KEY);
  donor.transact(() => {
    for (const entry of entries) {
      arr.push([createNotificationRoomEntryMap(entry)]);
    }
  });
  callbacks.onSnapshot({ schemaVersion: "2" }, Y.encodeStateAsUpdate(donor));
}

function openGlobalStream(): {
  readonly seed: (entries: ReadonlyArray<NotificationEntry>) => void;
} {
  let current: NotificationsStreamCallbacks | null = null;
  openNotificationsStream(
    reconnectEngine,
    (callbacks) => {
      current = callbacks;
      return {
        applyUpdate: () => {},
        close: () => {},
      };
    },
    null,
  );
  return {
    seed: (entries) => {
      if (current === null) throw new Error("stream factory not invoked");
      seedEntries(current, entries);
    },
  };
}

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
      taskTitle: TASK_TITLE,
      approvalId: id,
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
      agentName: "Agent",
      taskTitle: TASK_TITLE,
      outcome: "completed",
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
      taskTitle: TASK_TITLE,
      outcome: "errored",
      code: "RATE_LIMIT",
    },
  };
}

function chronologicalCursor(
  updatedAt: number,
  id: string,
): HostNotificationsChronologicalCursor {
  return { kind: "chronological", updatedAt, id };
}

function attentionCursor(
  updatedAt: number,
  id: string,
): HostNotificationsAttentionCursor {
  return {
    kind: "attention",
    tier: "blocking",
    updatedAt,
    id,
  };
}

function applyHostSnapshot(input: {
  readonly entries: ReadonlyArray<HostNotificationEntry>;
  readonly summary: {
    readonly unreadCount: number;
    readonly attentionCount: number;
  };
  readonly recentCursor: HostNotificationsChronologicalCursor | null;
  readonly attentionCursor: HostNotificationsAttentionCursor | null;
}): void {
  useHostNotificationsStore.getState().applySnapshot({
    attention: {
      entries: input.entries.filter(
        (entry) =>
          entry.readAt === null &&
          (entry.severity === "needs_action" || entry.severity === "failure"),
      ),
      nextCursor: input.attentionCursor,
    },
    recent: {
      entries: input.entries,
      nextCursor: input.recentCursor,
    },
    summary: input.summary,
  });
}

function notificationIds(rows: ReadonlyArray<HTMLElement>) {
  return rows.map((row) => row.dataset.notificationId);
}

// A skill row's id sits on its group, around the body button the test id
// names and the tick beside it; a notification's row carries both itself.
function feedRowOf(element: HTMLElement): HTMLElement {
  const row = element.closest<HTMLElement>("[data-notification-id]");
  if (row === null) throw new Error("not inside a feed row");
  return row;
}

function resetPopoverFilters(): void {
  useNotificationsPopoverStore.setState({
    open: false,
    unreadOnly: false,
    severities: ALL_NOTIFICATION_SEVERITIES,
    categories: ALL_NOTIFICATION_CATEGORIES,
  });
}

function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function PopoverShell(): ReactNode {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  return (
    <NotificationsPopover
      variant="center"
      onNavigate={() => undefined}
      headingRef={headingRef}
      shellRef={shellRef}
      shellStyle={{}}
      onFilterMenuOpenChange={() => undefined}
    />
  );
}

function GeometryPopoverShell(props: {
  readonly open: boolean;
  readonly isColdOpen: boolean;
}): ReactNode {
  const geometry = useNotificationCenterGeometry({
    open: props.open,
    isColdOpen: props.isColdOpen,
  });
  const headingRef = useRef<HTMLHeadingElement>(null);
  if (!props.open) return null;
  return (
    <div
      data-radix-popper-content-wrapper=""
      data-testid="popper-wrapper"
      style={{ transform: "translate(0, -200%)" }}
    >
      <NotificationsPopover
        variant="center"
        onNavigate={() => undefined}
        headingRef={headingRef}
        shellRef={geometry.shellRef}
        shellStyle={geometry.style}
        onFilterMenuOpenChange={() => undefined}
      />
    </div>
  );
}

function buildRouter(component: () => ReactNode): AnyRouter {
  const rootRoute = createRootRoute({
    component: () => <Outlet />,
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

function renderPopover(): void {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <RouterProvider
        router={buildRouter(() => (
          <PopoverShell />
        ))}
      />
    </QueryClientProvider>,
  );
}

/** The strip's Notifications drawer variant: Needs you rows are pulled
 * out of Attention/Recent but must still feed scroll anchoring and arrivals. */
function InboxPopoverShell(): ReactNode {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  return (
    <NotificationsPopover
      variant="inbox"
      onNavigate={() => undefined}
      headingRef={headingRef}
      shellRef={shellRef}
      shellStyle={{}}
      onFilterMenuOpenChange={() => undefined}
    />
  );
}

function renderInboxPopover(): void {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <RouterProvider
        router={buildRouter(() => (
          <InboxPopoverShell />
        ))}
      />
    </QueryClientProvider>,
  );
}

function renderGeometryPopover(): void {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <RouterProvider
        router={buildRouter(() => (
          <GeometryPopoverShell open isColdOpen={false} />
        ))}
      />
    </QueryClientProvider>,
  );
}

function forcePopperPlacement(shell: HTMLElement): void {
  const wrapper = shell.closest<HTMLElement>(
    "[data-radix-popper-content-wrapper]",
  );
  if (wrapper === null) {
    throw new Error("missing radix popper content wrapper");
  }
  act(() => {
    wrapper.style.transform = "translate(0, -200%)";
  });
  act(() => {
    wrapper.style.transform = "translate(0px, 0px)";
  });
}

async function waitForGeometryLock(
  shell: HTMLElement,
): Promise<{ readonly width: string; readonly height: string }> {
  await waitFor(() => {
    expect(shell.style.width.length).toBeGreaterThan(0);
    expect(shell.style.height.length).toBeGreaterThan(0);
  });
  return { width: shell.style.width, height: shell.style.height };
}

function makeDomRect(width: number, height: number): DOMRect {
  return {
    x: 0,
    y: 0,
    width,
    height,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    toJSON: () => ({}),
  };
}

function bindHostClient(): void {
  const hostClient: StubHostClient = {
    request: hostRequestMock,
    getActiveHostId: () => mockLocalHostEntry.hostId,
    createRequesterForHostId: () => hostClient,
  };
  hostBindingState.current = { hostClient };
}

function setScrollTop(scrollEl: HTMLElement, scrollTop: number): void {
  Object.defineProperty(scrollEl, "scrollTop", {
    configurable: true,
    writable: true,
    value: scrollTop,
  });
  fireEvent.scroll(scrollEl);
}

function listError(): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "list failed",
    requestId: "req-fail",
    method: "host.notifications.list",
    fatalDetails: null,
  });
}

function globalEntry(
  id: string,
  createdAt: number,
  readAt: number | null,
): NotificationEntry {
  return {
    id,
    createdAt,
    readAt,
    event: {
      kind: NOTIFICATION_EVENT_TYPES.COMMENT_ADDED,
      epicId: "epic-1",
      artifactId: "art-1",
      artifactType: "ticket",
      threadId: "thread-1",
      actorName: "Alice",
    },
  };
}

describe("NotificationsPopover feed controls (T05)", () => {
  let getBoundingClientRectSpy: { mockRestore: () => void } | null = null;

  beforeEach(() => {
    hostRequestMock.mockReset();
    hostBindingState.current = null;
    window.localStorage.clear();
    __resetNotificationsStoreForTests();
    __resetHostNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
    resetPopoverFilters();
    activeHostIdRef.value = mockLocalHostEntry.hostId;
    directoryRef.value = {
      findById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    };
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: { entries: [], nextCursor: null },
      summary: { unreadCount: 0, attentionCount: 0 },
    });
  });

  afterEach(() => {
    cleanup();
    hostBindingState.current = null;
    __resetHostNotificationsStoreForTests();
    useSkillChangeLinesStore.setState(
      useSkillChangeLinesStore.getInitialState(),
      true,
    );
    useSkillReviewRequestsStore.setState(
      useSkillReviewRequestsStore.getInitialState(),
      true,
    );
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useSettingsStore.setState({
      notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
    });
    if (getBoundingClientRectSpy !== null) {
      getBoundingClientRectSpy.mockRestore();
      getBoundingClientRectSpy = null;
    }
  });

  describe("scrollport + overflow-anchor", () => {
    it("marks the feed scrollport with overflow-anchor:none", async () => {
      applyHostSnapshot({
        entries: [hostDone("done", 10, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      renderPopover();

      const scrollport = await screen.findByTestId(
        "notifications-feed-scrollport",
      );
      expect(scrollport.className).toContain("[overflow-anchor:none]");
    });
  });

  describe("filter source combinations", () => {
    it("filters Recent by every category and Unread-only while Attention stays fixed", async () => {
      applyHostSnapshot({
        entries: [
          hostPrompt("prompt", 100),
          hostDone("task-unread", 90, null),
          hostDone("task-read", 80, 10),
          hostFailure("fail-unread", 85, null),
        ],
        summary: { unreadCount: 3, attentionCount: 2 },
        recentCursor: null,
        attentionCursor: null,
      });
      useAppLocalNotificationsStore.getState().activateIdentity("user-a");
      useAppLocalNotificationsStore.getState().upsert({
        id: "sys-1",
        updatedAt: 70,
        readAt: null,
        kind: "stream.transport.error",
        sourceRef: "sys-1",
        payload: null,
        message: "Worktree failed",
        detail: null,
      });
      const stream = openGlobalStream();
      stream.seed([globalEntry("collab", 60, null)]);

      renderPopover();

      await screen.findByText("Needs attention");
      const attentionAll = [
        "host:prompt",
        "host:fail-unread",
        "app-local:sys-1",
      ];

      // Default: Attention first, then Recent (newest-first across sources).
      const defaultIds = notificationIds(
        screen.getAllByTestId("notification-entry"),
      );
      expect(defaultIds.slice(0, attentionAll.length)).toEqual(attentionAll);
      expect(new Set(defaultIds.slice(attentionAll.length))).toEqual(
        new Set(["host:task-unread", "host:task-read", "global:collab"]),
      );

      // Drive the full filter matrix through the store (same state the menu
      // mutates). Filters apply across both Attention and Recent.
      act(() => {
        useNotificationsPopoverStore.setState({
          unreadOnly: true,
          severities: ALL_NOTIFICATION_SEVERITIES,
        });
      });
      await waitFor(() => {
        const ids = notificationIds(
          screen.getAllByTestId("notification-entry"),
        );
        expect(ids.slice(0, attentionAll.length)).toEqual(attentionAll);
        expect(ids).not.toContain("host:task-read");
        expect(ids).toContain("host:task-unread");
        expect(ids).toContain("global:collab");
      });

      act(() => {
        useNotificationsPopoverStore.setState({
          unreadOnly: true,
          severities: new Set(["failure", "info"]),
        });
      });
      await waitFor(() => {
        const ids = notificationIds(
          screen.getAllByTestId("notification-entry"),
        );
        // Needs action (prompt) and Done (task-unread) drop; Failures and Info remain.
        expect(ids).toEqual([
          "host:fail-unread",
          "app-local:sys-1",
          "global:collab",
        ]);
      });

      act(() => {
        useNotificationsPopoverStore.setState({
          unreadOnly: true,
          severities: new Set(),
        });
      });
      await waitFor(() => {
        // Whole feed filtered out: Attention hides and Reset filters appears.
        expect(screen.queryAllByTestId("notification-entry")).toEqual([]);
        expect(screen.queryByText("Needs attention")).toBeNull();
        expect(screen.getByTestId("notifications-filter-empty")).not.toBeNull();
      });

      // Filter-empty Reset filters recovers the whole feed without closing the center.
      fireEvent.click(screen.getByTestId("notifications-filter-reset"));
      await waitFor(() => {
        expect(screen.queryByTestId("notifications-filter-empty")).toBeNull();
        expect(
          notificationIds(screen.getAllByTestId("notification-entry")).length,
        ).toBeGreaterThan(attentionAll.length);
      });
      expect(useNotificationsPopoverStore.getState().unreadOnly).toBe(false);
      expect(
        [...useNotificationsPopoverStore.getState().severities].sort(),
      ).toEqual([...ALL_NOTIFICATION_SEVERITIES].sort());
      expect(
        [...useNotificationsPopoverStore.getState().categories].sort(),
      ).toEqual([...ALL_NOTIFICATION_CATEGORIES].sort());
    });

    it("hides Needs attention and its Load more control when Needs action and Failure are both unchecked", async () => {
      bindHostClient();
      applyHostSnapshot({
        entries: [hostPrompt("prompt-a", 100), hostDone("done-a", 90, null)],
        summary: { unreadCount: 2, attentionCount: 1 },
        recentCursor: null,
        attentionCursor: attentionCursor(100, "prompt-a"),
      });

      renderPopover();
      expect(
        await screen.findByTestId("notifications-load-more-attention"),
      ).not.toBeNull();

      act(() => {
        useNotificationsPopoverStore.setState({
          severities: new Set(["done", "info"]),
        });
      });

      await waitFor(() => {
        expect(screen.queryByText("Needs attention")).toBeNull();
        expect(
          screen.queryByTestId("notifications-load-more-attention"),
        ).toBeNull();
      });
      expect(
        notificationIds(screen.getAllByTestId("notification-entry")),
      ).toEqual(["host:done-a"]);
    });
  });

  describe("independent Attention / Recent continuation", () => {
    it("loads each track in isolation and merges correctly under interleaved resolution order", async () => {
      bindHostClient();
      const attentionCursorValue = attentionCursor(100, "prompt-a");
      const recentCursorValue = chronologicalCursor(90, "done-a");
      applyHostSnapshot({
        entries: [hostPrompt("prompt-a", 100), hostDone("done-a", 90, null)],
        summary: { unreadCount: 2, attentionCount: 1 },
        recentCursor: recentCursorValue,
        attentionCursor: attentionCursorValue,
      });

      const pendingByFilter = new Map<
        string,
        {
          resolve: (value: {
            readonly entries: ReadonlyArray<HostNotificationEntry>;
            readonly nextCursor:
              | HostNotificationsAttentionCursor
              | HostNotificationsChronologicalCursor
              | null;
          }) => void;
        }
      >();
      hostRequestMock.mockImplementation(
        (method: string, params: { readonly filter?: string }) => {
          if (method === "host.notifications.list") {
            const filter = params.filter ?? "";
            return new Promise((resolve) => {
              pendingByFilter.set(filter, { resolve });
            });
          }
          return Promise.resolve({});
        },
      );

      renderPopover();

      // --- Attention-only load leaves Recent byte-for-byte unchanged ---
      const recentBeforeAttention = {
        cursor: useHostNotificationsStore.getState().recentCursor,
        status: useHostNotificationsStore.getState().recentStatus,
        byId: useHostNotificationsStore.getState().byId,
      };
      fireEvent.click(
        await screen.findByTestId("notifications-load-more-attention"),
      );
      await waitFor(() => {
        expect(useHostNotificationsStore.getState().attentionStatus).toBe(
          "loading",
        );
      });
      expect(hostRequestMock).toHaveBeenCalledWith("host.notifications.list", {
        filter: "attention",
        limit: 50,
        cursor: attentionCursorValue,
      });
      expect(useHostNotificationsStore.getState().recentCursor).toEqual(
        recentBeforeAttention.cursor,
      );
      expect(useHostNotificationsStore.getState().recentStatus).toBe(
        recentBeforeAttention.status,
      );
      expect(useHostNotificationsStore.getState().byId).toBe(
        recentBeforeAttention.byId,
      );

      const nextAttentionCursor = attentionCursor(50, "prompt-b");
      await act(async () => {
        pendingByFilter.get("attention")?.resolve({
          entries: [hostPrompt("prompt-b", 50)],
          nextCursor: nextAttentionCursor,
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(useHostNotificationsStore.getState().attentionStatus).toBe(
          "idle",
        );
      });
      expect(useHostNotificationsStore.getState().attentionCursor).toEqual(
        nextAttentionCursor,
      );
      expect(
        useHostNotificationsStore.getState().byId["prompt-b"],
      ).toBeDefined();
      expect(useHostNotificationsStore.getState().recentCursor).toEqual(
        recentCursorValue,
      );
      expect(useHostNotificationsStore.getState().byId["done-a"]).toBe(
        recentBeforeAttention.byId["done-a"],
      );

      // --- Recent-only load leaves Attention unchanged ---
      const attentionBeforeRecent = {
        cursor: useHostNotificationsStore.getState().attentionCursor,
        status: useHostNotificationsStore.getState().attentionStatus,
        promptB: useHostNotificationsStore.getState().byId["prompt-b"],
        promptA: useHostNotificationsStore.getState().byId["prompt-a"],
      };
      fireEvent.click(screen.getByTestId("notifications-load-older"));
      await waitFor(() => {
        expect(useHostNotificationsStore.getState().recentStatus).toBe(
          "loading",
        );
      });
      expect(hostRequestMock).toHaveBeenLastCalledWith(
        "host.notifications.list",
        {
          filter: "recent",
          limit: 50,
          cursor: recentCursorValue,
        },
      );
      expect(useHostNotificationsStore.getState().attentionCursor).toEqual(
        attentionBeforeRecent.cursor,
      );
      expect(useHostNotificationsStore.getState().attentionStatus).toBe(
        attentionBeforeRecent.status,
      );

      const nextRecentCursor = chronologicalCursor(40, "done-b");
      await act(async () => {
        pendingByFilter.get("recent")?.resolve({
          entries: [hostDone("done-b", 40, null)],
          nextCursor: nextRecentCursor,
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(useHostNotificationsStore.getState().recentStatus).toBe("idle");
      });
      expect(useHostNotificationsStore.getState().recentCursor).toEqual(
        nextRecentCursor,
      );
      expect(useHostNotificationsStore.getState().byId["done-b"]).toBeDefined();
      expect(useHostNotificationsStore.getState().attentionCursor).toEqual(
        nextAttentionCursor,
      );
      expect(useHostNotificationsStore.getState().byId["prompt-b"]).toBe(
        attentionBeforeRecent.promptB,
      );

      // --- Interleaved in-flight: start both, resolve recent first then attention ---
      const attentionCursor2 = nextAttentionCursor;
      const attentionReqCountBefore = hostRequestMock.mock.calls.filter(
        (call) =>
          call[0] === "host.notifications.list" &&
          (call[1] as { filter?: string }).filter === "attention",
      ).length;
      const recentReqCountBefore = hostRequestMock.mock.calls.filter(
        (call) =>
          call[0] === "host.notifications.list" &&
          (call[1] as { filter?: string }).filter === "recent",
      ).length;

      fireEvent.click(screen.getByTestId("notifications-load-more-attention"));
      fireEvent.click(screen.getByTestId("notifications-load-older"));
      await waitFor(() => {
        expect(useHostNotificationsStore.getState().attentionStatus).toBe(
          "loading",
        );
        expect(useHostNotificationsStore.getState().recentStatus).toBe(
          "loading",
        );
      });

      const attentionCursorAfter = attentionCursor(20, "prompt-c");
      const recentCursorAfter = chronologicalCursor(10, "done-c");
      await act(async () => {
        pendingByFilter.get("recent")?.resolve({
          entries: [hostDone("done-c", 10, null)],
          nextCursor: recentCursorAfter,
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(useHostNotificationsStore.getState().recentStatus).toBe("idle");
      });
      // Attention still loading; its cursor/rows untouched by recent merge.
      expect(useHostNotificationsStore.getState().attentionStatus).toBe(
        "loading",
      );
      expect(useHostNotificationsStore.getState().attentionCursor).toEqual(
        attentionCursor2,
      );
      expect(useHostNotificationsStore.getState().byId["done-c"]).toBeDefined();
      expect(
        useHostNotificationsStore.getState().byId["prompt-c"],
      ).toBeUndefined();

      await act(async () => {
        pendingByFilter.get("attention")?.resolve({
          entries: [hostPrompt("prompt-c", 20)],
          nextCursor: attentionCursorAfter,
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(useHostNotificationsStore.getState().attentionStatus).toBe(
          "idle",
        );
      });
      expect(useHostNotificationsStore.getState().attentionCursor).toEqual(
        attentionCursorAfter,
      );
      expect(useHostNotificationsStore.getState().recentCursor).toEqual(
        recentCursorAfter,
      );
      expect(
        useHostNotificationsStore.getState().byId["prompt-c"],
      ).toBeDefined();
      expect(useHostNotificationsStore.getState().byId["done-c"]).toBeDefined();

      // --- Reverse interleave: attention first, then recent ---
      fireEvent.click(screen.getByTestId("notifications-load-more-attention"));
      fireEvent.click(screen.getByTestId("notifications-load-older"));
      await waitFor(() => {
        expect(useHostNotificationsStore.getState().attentionStatus).toBe(
          "loading",
        );
        expect(useHostNotificationsStore.getState().recentStatus).toBe(
          "loading",
        );
      });

      const attentionCursorFinal = attentionCursor(5, "prompt-d");
      const recentCursorFinal = chronologicalCursor(1, "done-d");
      await act(async () => {
        pendingByFilter.get("attention")?.resolve({
          entries: [hostPrompt("prompt-d", 5)],
          nextCursor: attentionCursorFinal,
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(useHostNotificationsStore.getState().attentionStatus).toBe(
          "idle",
        );
      });
      expect(useHostNotificationsStore.getState().recentStatus).toBe("loading");
      expect(useHostNotificationsStore.getState().recentCursor).toEqual(
        recentCursorAfter,
      );
      expect(
        useHostNotificationsStore.getState().byId["done-d"],
      ).toBeUndefined();

      await act(async () => {
        pendingByFilter.get("recent")?.resolve({
          entries: [hostDone("done-d", 1, null)],
          nextCursor: recentCursorFinal,
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(useHostNotificationsStore.getState().recentStatus).toBe("idle");
      });
      expect(useHostNotificationsStore.getState().attentionCursor).toEqual(
        attentionCursorFinal,
      );
      expect(useHostNotificationsStore.getState().recentCursor).toEqual(
        recentCursorFinal,
      );
      expect(
        useHostNotificationsStore.getState().byId["prompt-d"],
      ).toBeDefined();
      expect(useHostNotificationsStore.getState().byId["done-d"]).toBeDefined();

      // Each track issued two more requests during the interleaved pairs.
      const attentionReqCountAfter = hostRequestMock.mock.calls.filter(
        (call) =>
          call[0] === "host.notifications.list" &&
          (call[1] as { filter?: string }).filter === "attention",
      ).length;
      const recentReqCountAfter = hostRequestMock.mock.calls.filter(
        (call) =>
          call[0] === "host.notifications.list" &&
          (call[1] as { filter?: string }).filter === "recent",
      ).length;
      expect(attentionReqCountAfter - attentionReqCountBefore).toBe(2);
      expect(recentReqCountAfter - recentReqCountBefore).toBe(2);

      // DOM reflects both tracks' merged rows without cross-contamination.
      const feedIds = new Set(
        notificationIds(screen.getAllByTestId("notification-entry")),
      );
      expect(feedIds.has("host:prompt-a")).toBe(true);
      expect(feedIds.has("host:prompt-b")).toBe(true);
      expect(feedIds.has("host:prompt-c")).toBe(true);
      expect(feedIds.has("host:prompt-d")).toBe(true);
      expect(feedIds.has("host:done-a")).toBe(true);
      expect(feedIds.has("host:done-b")).toBe(true);
      expect(feedIds.has("host:done-c")).toBe(true);
      expect(feedIds.has("host:done-d")).toBe(true);
    });

    // Zero loaded attention rows must not hide Load more when the cursor still has more.
    it("keeps Load more when all loaded attention rows leave and the cursor remains", async () => {
      bindHostClient();
      const cursor = attentionCursor(50, "older-prompt");
      applyHostSnapshot({
        entries: [hostPrompt("prompt", 100), hostDone("done", 90, null)],
        summary: { unreadCount: 2, attentionCount: 1 },
        recentCursor: null,
        attentionCursor: cursor,
      });

      renderPopover();
      expect(
        await screen.findByTestId("notifications-load-more-attention"),
      ).not.toBeNull();
      expect(
        notificationIds(screen.getAllByTestId("notification-entry")),
      ).toContain("host:prompt");

      // Resolve the only loaded attention row in place; host attentionCursor is
      // unchanged so canLoadMoreAttention stays true while attentionIds is empty.
      act(() => {
        useHostNotificationsStore.getState().applyReadStateFrame(["prompt"], {
          readAt: 150,
          resolvedAt: 150,
          removedIds: [],
          summary: { unreadCount: 1, attentionCount: 0 },
        });
      });

      await waitFor(() => {
        expect(screen.getByText("Needs attention")).not.toBeNull();
        expect(
          screen.getByTestId("notifications-load-more-attention"),
        ).not.toBeNull();
      });
      expect(useHostNotificationsStore.getState().attentionCursor).toEqual(
        cursor,
      );

      const loadMore = screen.getByTestId("notifications-load-more-attention");
      const attentionSection = loadMore.closest("section");
      expect(attentionSection).not.toBeNull();
      expect(
        attentionSection?.querySelectorAll(
          '[data-testid="notification-entry"]',
        ),
      ).toHaveLength(0);
      // Resolved prompt + done remain under Recent so the center is non-empty.
      expect(
        new Set(notificationIds(screen.getAllByTestId("notification-entry"))),
      ).toEqual(new Set(["host:prompt", "host:done"]));
    });
  });

  describe("pagination error / retry", () => {
    it("shows load-older error/retry without losing the recent cursor, then recovers", async () => {
      bindHostClient();
      const cursor = chronologicalCursor(90, "task-unread");
      applyHostSnapshot({
        entries: [hostDone("task-unread", 90, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: cursor,
        attentionCursor: null,
      });

      hostRequestMock.mockRejectedValueOnce(listError());

      renderPopover();

      fireEvent.click(await screen.findByTestId("notifications-load-older"));

      expect(
        await screen.findByTestId("notifications-load-older-error"),
      ).not.toBeNull();
      expect(
        screen.getByTestId("notifications-load-older-retry"),
      ).not.toBeNull();
      expect(screen.queryByTestId("notifications-load-older")).toBeNull();

      // Cursor must survive the error path - retry reuses it.
      expect(useHostNotificationsStore.getState().recentCursor).toEqual(cursor);
      expect(useHostNotificationsStore.getState().recentStatus).toBe("error");

      expect(hostRequestMock).toHaveBeenCalledWith("host.notifications.list", {
        filter: "recent",
        limit: 50,
        cursor,
      });

      hostRequestMock.mockResolvedValueOnce({
        entries: [hostDone("older", 40, null)],
        nextCursor: chronologicalCursor(40, "older"),
      });

      fireEvent.click(screen.getByTestId("notifications-load-older-retry"));

      await waitFor(() => {
        expect(
          screen.queryByTestId("notifications-load-older-error"),
        ).toBeNull();
      });
      expect(useHostNotificationsStore.getState().recentStatus).toBe("idle");
      expect(useHostNotificationsStore.getState().recentCursor).toEqual(
        chronologicalCursor(40, "older"),
      );
      expect(useHostNotificationsStore.getState().byId.older).toBeDefined();
      expect(hostRequestMock).toHaveBeenLastCalledWith(
        "host.notifications.list",
        {
          filter: "recent",
          limit: 50,
          cursor,
        },
      );
    });

    it("shows attention load-more error/retry against the still-current attention cursor", async () => {
      bindHostClient();
      const cursor = attentionCursor(100, "prompt");
      applyHostSnapshot({
        entries: [hostPrompt("prompt", 100), hostDone("done", 90, null)],
        summary: { unreadCount: 2, attentionCount: 1 },
        recentCursor: null,
        attentionCursor: cursor,
      });

      hostRequestMock.mockRejectedValueOnce(listError());
      renderPopover();

      fireEvent.click(
        await screen.findByTestId("notifications-load-more-attention"),
      );

      expect(
        await screen.findByTestId("notifications-load-more-attention-error"),
      ).not.toBeNull();
      expect(useHostNotificationsStore.getState().attentionCursor).toEqual(
        cursor,
      );
      expect(useHostNotificationsStore.getState().attentionStatus).toBe(
        "error",
      );
      expect(hostRequestMock).toHaveBeenCalledWith("host.notifications.list", {
        filter: "attention",
        limit: 50,
        cursor,
      });

      hostRequestMock.mockResolvedValueOnce({
        entries: [hostPrompt("older-prompt", 50)],
        nextCursor: null,
      });
      fireEvent.click(
        screen.getByTestId("notifications-load-more-attention-retry"),
      );

      await waitFor(() => {
        expect(
          screen.queryByTestId("notifications-load-more-attention-error"),
        ).toBeNull();
      });
      expect(useHostNotificationsStore.getState().attentionStatus).toBe("idle");
      expect(useHostNotificationsStore.getState().attentionCursor).toBeNull();
      expect(
        useHostNotificationsStore.getState().byId["older-prompt"],
      ).toBeDefined();
    });

    it("hydrates Unread-only with a null unreadRecent cursor on first load", async () => {
      bindHostClient();
      applyHostSnapshot({
        entries: [hostDone("task-unread", 90, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: chronologicalCursor(90, "task-unread"),
        attentionCursor: null,
      });
      // unreadRecentCursor starts null after applySnapshot; hasLoadedOnce is
      // false so canLoadMoreUnreadRecent still exposes the footer pre-hydration.
      expect(
        useHostNotificationsStore.getState().unreadRecentCursor,
      ).toBeNull();
      expect(
        useHostNotificationsStore.getState().unreadRecentHasLoadedOnce,
      ).toBe(false);

      hostRequestMock.mockResolvedValueOnce({
        entries: [hostDone("unread-page", 40, null)],
        nextCursor: chronologicalCursor(40, "unread-page"),
      });

      renderPopover();
      await screen.findByTestId("notifications-popover");

      // Drive Unread-only via the store (same path the filter menu uses) so
      // the first-page hydration call is independent of menu portal timing.
      act(() => {
        useNotificationsPopoverStore.getState().setUnreadOnly(true);
      });

      // Footer still available before any unreadRecent page has loaded.
      fireEvent.click(await screen.findByTestId("notifications-load-older"));

      await waitFor(() => {
        expect(hostRequestMock).toHaveBeenCalledWith(
          "host.notifications.list",
          {
            filter: "unreadRecent",
            limit: 50,
            cursor: undefined,
          },
        );
      });
      await waitFor(() => {
        expect(useHostNotificationsStore.getState().unreadRecentCursor).toEqual(
          chronologicalCursor(40, "unread-page"),
        );
        expect(
          useHostNotificationsStore.getState().unreadRecentHasLoadedOnce,
        ).toBe(true);
      });
      // Non-null cursor keeps the footer available for the next page.
      expect(screen.getByTestId("notifications-load-older")).not.toBeNull();
    });

    it("hides Unread-only Load older after a successful exhausted page (null nextCursor)", async () => {
      bindHostClient();
      applyHostSnapshot({
        entries: [hostDone("task-unread", 90, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: chronologicalCursor(90, "task-unread"),
        attentionCursor: null,
      });
      expect(
        useHostNotificationsStore.getState().unreadRecentHasLoadedOnce,
      ).toBe(false);

      hostRequestMock.mockResolvedValueOnce({
        entries: [hostDone("last-unread", 40, null)],
        nextCursor: null,
      });

      renderPopover();
      await screen.findByTestId("notifications-popover");

      act(() => {
        useNotificationsPopoverStore.getState().setUnreadOnly(true);
      });

      // Pre-hydration: footer still present so the first page can load.
      fireEvent.click(await screen.findByTestId("notifications-load-older"));

      await waitFor(() => {
        expect(
          useHostNotificationsStore.getState().unreadRecentHasLoadedOnce,
        ).toBe(true);
        expect(
          useHostNotificationsStore.getState().unreadRecentCursor,
        ).toBeNull();
      });
      // Exhausted: canLoadMoreUnreadRecent is false — footer gone entirely
      // (not merely swapped into the error/retry chrome).
      await waitFor(() => {
        expect(screen.queryByTestId("notifications-load-older")).toBeNull();
        expect(
          screen.queryByTestId("notifications-load-older-error"),
        ).toBeNull();
        expect(
          screen.queryByTestId("notifications-load-older-retry"),
        ).toBeNull();
      });
    });

    it("routes Unread-only footer errors to the unreadRecent status track", async () => {
      bindHostClient();
      applyHostSnapshot({
        entries: [hostDone("task-unread", 90, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: chronologicalCursor(90, "task-unread"),
        attentionCursor: null,
      });
      hostRequestMock.mockRejectedValueOnce(listError());
      renderPopover();
      await screen.findByTestId("notifications-popover");

      act(() => {
        useNotificationsPopoverStore.getState().setUnreadOnly(true);
      });
      fireEvent.click(await screen.findByTestId("notifications-load-older"));

      expect(
        await screen.findByTestId("notifications-load-older-error"),
      ).not.toBeNull();
      expect(useHostNotificationsStore.getState().unreadRecentStatus).toBe(
        "error",
      );
      // Recent track must remain independent.
      expect(useHostNotificationsStore.getState().recentStatus).toBe("idle");
      expect(useHostNotificationsStore.getState().recentCursor).toEqual(
        chronologicalCursor(90, "task-unread"),
      );
    });
  });

  describe("N-new arrivals integration", () => {
    it("shows the sticky pill while scrolled, clears on click (scroll + reveal), and on natural return to top", async () => {
      applyHostSnapshot({
        entries: [hostDone("baseline", 100, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      renderPopover();

      await screen.findByTestId("notification-entry");
      const scrollport = screen.getByTestId("notifications-feed-scrollport");
      expect(screen.queryByTestId("notifications-new-arrivals")).toBeNull();

      setScrollTop(scrollport, 80);

      act(() => {
        useHostNotificationsStore
          .getState()
          .applyUpsertFrame(hostDone("live-new", 200, null), [], {
            unreadCount: 2,
            attentionCount: 0,
          });
      });

      const pill = await screen.findByTestId("notifications-new-arrivals");
      expect(pill.textContent).toMatch(/1 new notification$/);
      expect(pill.className).toContain("sticky");
      expect(pill.className).toContain("top-2");
      expect(pill.className).toContain("z-30");

      const scrollToSpy = vi.fn();
      scrollport.scrollTo = scrollToSpy as typeof scrollport.scrollTo;

      fireEvent.click(pill);

      expect(scrollToSpy).toHaveBeenCalledWith({ top: 0 });
      await waitFor(() => {
        expect(screen.queryByTestId("notifications-new-arrivals")).toBeNull();
      });

      // Natural return to top also clears without requiring another click.
      setScrollTop(scrollport, 80);
      act(() => {
        useHostNotificationsStore
          .getState()
          .applyUpsertFrame(hostDone("live-new-2", 300, null), [], {
            unreadCount: 3,
            attentionCount: 0,
          });
      });
      expect(
        await screen.findByTestId("notifications-new-arrivals"),
      ).not.toBeNull();

      setScrollTop(scrollport, 0);
      await waitFor(() => {
        expect(screen.queryByTestId("notifications-new-arrivals")).toBeNull();
      });
    });

    it("never promotes pre-baseline rows to new when a filter reveals them", async () => {
      applyHostSnapshot({
        entries: [hostDone("task", 100, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      const stream = openGlobalStream();
      stream.seed([globalEntry("collab-pre", 50, null)]);

      renderPopover();
      await screen.findByText("Recent activity");

      // Hide info while at top so it is part of the full baseline.
      fireEvent.pointerDown(
        screen.getByTestId("notifications-filter-trigger"),
        {
          button: 0,
        },
      );
      fireEvent.click(
        await screen.findByTestId("notifications-filter-kind-info"),
      );
      await waitFor(() => {
        expect(
          notificationIds(screen.getAllByTestId("notification-entry")),
        ).toEqual(["host:task"]);
      });

      const scrollport = screen.getByTestId("notifications-feed-scrollport");
      setScrollTop(scrollport, 80);

      // Live task arrival should count.
      act(() => {
        useHostNotificationsStore
          .getState()
          .applyUpsertFrame(hostDone("task-new", 200, null), [], {
            unreadCount: 2,
            attentionCount: 0,
          });
      });
      expect(
        (await screen.findByTestId("notifications-new-arrivals")).textContent,
      ).toMatch(/1 new notification$/);

      // Re-enable info: the pre-baseline collab row must not bump N.
      fireEvent.click(
        await screen.findByTestId("notifications-filter-kind-info"),
      );
      await waitFor(() => {
        expect(
          notificationIds(screen.getAllByTestId("notification-entry")),
        ).toContain("global:collab-pre");
      });
      expect(
        screen.getByTestId("notifications-new-arrivals").textContent,
      ).toMatch(/1 new notification$/);
    });

    it("uses singular/plural copy for the N-new pill", async () => {
      applyHostSnapshot({
        entries: [hostDone("baseline", 100, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      renderPopover();
      await screen.findByTestId("notification-entry");
      setScrollTop(screen.getByTestId("notifications-feed-scrollport"), 80);

      act(() => {
        useHostNotificationsStore
          .getState()
          .applyUpsertFrame(hostDone("n1", 200, null), [], {
            unreadCount: 2,
            attentionCount: 0,
          });
      });
      expect(
        (await screen.findByTestId("notifications-new-arrivals")).textContent,
      ).toBe("1 new notification");

      act(() => {
        useHostNotificationsStore
          .getState()
          .applyUpsertFrame(hostDone("n2", 300, null), [], {
            unreadCount: 3,
            attentionCount: 0,
          });
      });
      await waitFor(() => {
        expect(
          screen.getByTestId("notifications-new-arrivals").textContent,
        ).toBe("2 new notifications");
      });
    });

    it("counts a same-feedId host recurrence via applyUpsertFrame as 1 new", async () => {
      // Store replaces byId[id] in place, so the prior
      // occurrence key never survives. A scrolled user must still see N-new
      // for a genuine recurrence (stable id, newer updatedAt).
      applyHostSnapshot({
        entries: [hostDone("approval-1", 100, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      renderPopover();
      await screen.findByTestId("notification-entry");
      expect(
        screen.getByTestId("notification-entry").dataset.notificationId,
      ).toBe("host:approval-1");

      setScrollTop(screen.getByTestId("notifications-feed-scrollport"), 80);

      act(() => {
        useHostNotificationsStore
          .getState()
          .applyUpsertFrame(hostDone("approval-1", 250, null), [], {
            unreadCount: 1,
            attentionCount: 0,
          });
      });

      const pill = await screen.findByTestId("notifications-new-arrivals");
      expect(pill.textContent).toBe("1 new notification");
      // Still a single DOM row for the stable feedId (store replaced in place).
      expect(screen.getAllByTestId("notification-entry")).toHaveLength(1);
      expect(
        useHostNotificationsStore.getState().byId["approval-1"].updatedAt,
      ).toBe(250);
    });

    it("counts an ordinary arrival while a skill request stays on the feed", async () => {
      applyHostSnapshot({
        entries: [hostDone("baseline", 100, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "user-a",
          userName: "A",
          email: "a@example.test",
        },
        contextMetadata: { userId: "user-a", username: "a" },
      });
      useSkillReviewRequestsStore.setState({
        userId: "user-a",
        requests: [waitingSkillRequest("notes", "Notes")],
      });
      renderPopover();
      await screen.findByTestId("notification-entry");
      const notes = await screen.findByTestId("skill-review-item");
      expect(within(notes).getByText("Notes")).toBeTruthy();
      setScrollTop(screen.getByTestId("notifications-feed-scrollport"), 80);

      act(() => {
        useHostNotificationsStore
          .getState()
          .applyUpsertFrame(hostDone("live-new", 200, null), [], {
            unreadCount: 2,
            attentionCount: 0,
          });
      });

      expect(
        (await screen.findByTestId("notifications-new-arrivals")).textContent,
      ).toBe("1 new notification");
      expect(
        within(screen.getByTestId("skill-review-item")).getByText("Notes"),
      ).toBeTruthy();
    });

    it("does not count a same-timestamp retitle via applyUpsertFrame as new", async () => {
      applyHostSnapshot({
        entries: [hostDone("approval-1", 100, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      renderPopover();
      await screen.findByTestId("notification-entry");
      setScrollTop(screen.getByTestId("notifications-feed-scrollport"), 80);

      // Same id + same updatedAt, only task title content changes - occurrence
      // key is feedId@updatedAt and is unchanged.
      const retitled: HostNotificationEntry = {
        ...hostDone("approval-1", 100, null),
        payload: {
          kind: "chat",
          epicId: "epic-1",
          chatId: "chat-1",
          agentName: "Agent",
          taskTitle: "Retitled checkout notification",
          outcome: "completed",
        },
      };

      act(() => {
        useHostNotificationsStore.getState().applyUpsertFrame(retitled, [], {
          unreadCount: 1,
          attentionCount: 0,
        });
      });

      // Give the hook a turn to re-render if it were going to mint a count.
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByTestId("notifications-new-arrivals")).toBeNull();
      expect(
        useHostNotificationsStore.getState().byId["approval-1"].updatedAt,
      ).toBe(100);
    });
  });

  describe("Inbox variant: Needs you feeds arrivals (finding 2)", () => {
    it("counts an unresolved approval prompt arriving while scrolled away from top", async () => {
      applyHostSnapshot({
        entries: [hostDone("baseline", 100, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      renderInboxPopover();

      await screen.findByTestId("notification-entry");
      const scrollport = screen.getByTestId("notifications-feed-scrollport");
      expect(screen.queryByTestId("notifications-new-arrivals")).toBeNull();

      setScrollTop(scrollport, 80);

      act(() => {
        useHostNotificationsStore
          .getState()
          .applyUpsertFrame(hostPrompt("approval-new", 200), [], {
            unreadCount: 2,
            attentionCount: 1,
          });
      });

      const pill = await screen.findByTestId("notifications-new-arrivals");
      expect(pill.textContent).toMatch(/1 new notification$/);
    });
  });

  describe("geometry regression across feed control transitions", () => {
    it("keeps the locked shell size across pagination error, retry, N-new pill, and filter switch", async () => {
      bindHostClient();
      getBoundingClientRectSpy = vi
        .spyOn(Element.prototype, "getBoundingClientRect")
        .mockImplementation(function (this: Element) {
          if (
            this instanceof HTMLElement &&
            this.getAttribute("data-testid") === "notifications-popover"
          ) {
            return makeDomRect(420, 260);
          }
          return makeDomRect(0, 0);
        });
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: 1280,
      });
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        writable: true,
        value: 900,
      });
      document.documentElement.style.fontSize = "16px";

      applyHostSnapshot({
        entries: [
          hostPrompt("prompt", 100),
          hostDone("task-unread", 90, null),
          hostDone("task-read", 80, 10),
        ],
        summary: { unreadCount: 2, attentionCount: 1 },
        recentCursor: chronologicalCursor(80, "task-read"),
        attentionCursor: attentionCursor(100, "prompt"),
      });

      renderGeometryPopover();
      const shell = await screen.findByTestId("notifications-popover");
      forcePopperPlacement(shell);
      const locked = await waitForGeometryLock(shell);

      // Pagination error + retry.
      hostRequestMock.mockRejectedValueOnce(listError());
      fireEvent.click(await screen.findByTestId("notifications-load-older"));
      expect(
        await screen.findByTestId("notifications-load-older-error"),
      ).not.toBeNull();
      expect(shell.style.width).toBe(locked.width);
      expect(shell.style.height).toBe(locked.height);

      hostRequestMock.mockResolvedValueOnce({
        entries: [hostDone("older", 40, null)],
        nextCursor: null,
      });
      fireEvent.click(screen.getByTestId("notifications-load-older-retry"));
      await waitFor(() => {
        expect(
          screen.queryByTestId("notifications-load-older-error"),
        ).toBeNull();
      });
      expect(shell.style.width).toBe(locked.width);
      expect(shell.style.height).toBe(locked.height);

      // N-new pill appear/disappear.
      const scrollport = screen.getByTestId("notifications-feed-scrollport");
      setScrollTop(scrollport, 80);
      act(() => {
        useHostNotificationsStore
          .getState()
          .applyUpsertFrame(hostDone("live", 300, null), [], {
            unreadCount: 3,
            attentionCount: 1,
          });
      });
      expect(
        await screen.findByTestId("notifications-new-arrivals"),
      ).not.toBeNull();
      expect(shell.style.width).toBe(locked.width);
      expect(shell.style.height).toBe(locked.height);

      setScrollTop(scrollport, 0);
      await waitFor(() => {
        expect(screen.queryByTestId("notifications-new-arrivals")).toBeNull();
      });
      expect(shell.style.width).toBe(locked.width);
      expect(shell.style.height).toBe(locked.height);

      // Filter switch.
      fireEvent.pointerDown(
        screen.getByTestId("notifications-filter-trigger"),
        {
          button: 0,
        },
      );
      fireEvent.click(
        await screen.findByTestId("notifications-filter-unread-only"),
      );
      await waitFor(() => {
        expect(useNotificationsPopoverStore.getState().unreadOnly).toBe(true);
      });
      expect(shell.style.width).toBe(locked.width);
      expect(shell.style.height).toBe(locked.height);

      document.documentElement.style.fontSize = "";
    });
  });

  describe("pagination and arrival analytics", () => {
    it("tracks notification_page_loaded success and failure for recent and attention", async () => {
      const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
      bindHostClient();
      const recentCursor = chronologicalCursor(90, "task-unread");
      const attentionCursorValue = attentionCursor(100, "prompt");
      applyHostSnapshot({
        entries: [hostPrompt("prompt", 100), hostDone("task-unread", 90, null)],
        summary: { unreadCount: 2, attentionCount: 1 },
        recentCursor,
        attentionCursor: attentionCursorValue,
      });

      hostRequestMock.mockResolvedValueOnce({
        entries: [
          hostDone("older-1", 40, null),
          hostDone("older-2", 39, null),
          hostDone("older-3", 38, null),
        ],
        nextCursor: chronologicalCursor(38, "older-3"),
      });
      renderPopover();

      fireEvent.click(await screen.findByTestId("notifications-load-older"));
      await waitFor(() => {
        expect(
          useHostNotificationsStore.getState().byId["older-1"],
        ).toBeDefined();
      });

      const recentSuccess = trackSpy.mock.calls.filter(
        (call) =>
          call[0] === AnalyticsEvent.NotificationPageLoaded &&
          call[1] !== null &&
          typeof call[1] === "object" &&
          "section" in call[1] &&
          call[1].section === "recent" &&
          call[1].outcome === "success",
      );
      expect(recentSuccess).toHaveLength(1);
      expect(recentSuccess[0]?.[1]).toEqual({
        section: "recent",
        outcome: "success",
        result_count_bucket: "2-5",
        has_more: true,
      });

      hostRequestMock.mockRejectedValueOnce(listError());
      fireEvent.click(screen.getByTestId("notifications-load-older"));
      await waitFor(() => {
        expect(useHostNotificationsStore.getState().recentStatus).toBe("error");
      });
      const recentFailure = trackSpy.mock.calls.filter(
        (call) =>
          call[0] === AnalyticsEvent.NotificationPageLoaded &&
          call[1] !== null &&
          typeof call[1] === "object" &&
          "section" in call[1] &&
          call[1].section === "recent" &&
          call[1].outcome === "failure",
      );
      expect(recentFailure).toHaveLength(1);
      expect(recentFailure[0]?.[1]).toEqual({
        section: "recent",
        outcome: "failure",
        result_count_bucket: null,
        has_more: null,
      });

      hostRequestMock.mockResolvedValueOnce({
        entries: [hostPrompt("older-prompt", 50)],
        nextCursor: null,
      });
      fireEvent.click(screen.getByTestId("notifications-load-more-attention"));
      await waitFor(() => {
        expect(
          useHostNotificationsStore.getState().byId["older-prompt"],
        ).toBeDefined();
      });
      const attentionSuccess = trackSpy.mock.calls.filter(
        (call) =>
          call[0] === AnalyticsEvent.NotificationPageLoaded &&
          call[1] !== null &&
          typeof call[1] === "object" &&
          "section" in call[1] &&
          call[1].section === "attention" &&
          call[1].outcome === "success",
      );
      expect(attentionSuccess).toHaveLength(1);
      expect(attentionSuccess[0]?.[1]).toEqual({
        section: "attention",
        outcome: "success",
        result_count_bucket: "1",
        has_more: false,
      });

      // Re-seed attention cursor for a failure pass.
      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: {
            entries: [hostPrompt("prompt", 100)],
            nextCursor: attentionCursor(100, "prompt"),
          },
          recent: {
            entries: [hostDone("task-unread", 90, null)],
            nextCursor: null,
          },
          summary: { unreadCount: 2, attentionCount: 1 },
        });
      });
      hostRequestMock.mockRejectedValueOnce(listError());
      fireEvent.click(
        await screen.findByTestId("notifications-load-more-attention"),
      );
      await waitFor(() => {
        expect(useHostNotificationsStore.getState().attentionStatus).toBe(
          "error",
        );
      });
      const attentionFailure = trackSpy.mock.calls.filter(
        (call) =>
          call[0] === AnalyticsEvent.NotificationPageLoaded &&
          call[1] !== null &&
          typeof call[1] === "object" &&
          "section" in call[1] &&
          call[1].section === "attention" &&
          call[1].outcome === "failure",
      );
      expect(attentionFailure).toHaveLength(1);
      expect(attentionFailure[0]?.[1]).toEqual({
        section: "attention",
        outcome: "failure",
        result_count_bucket: null,
        has_more: null,
      });

      trackSpy.mockRestore();
    });

    it("emits no page_loaded event when a pagination response is discarded as stale", async () => {
      const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
      bindHostClient();
      const cursor = chronologicalCursor(90, "task-unread");
      applyHostSnapshot({
        entries: [hostDone("task-unread", 90, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: cursor,
        attentionCursor: null,
      });

      let resolveList: (value: {
        readonly entries: ReadonlyArray<HostNotificationEntry>;
        readonly nextCursor: HostNotificationsChronologicalCursor | null;
      }) => void = () => undefined;
      hostRequestMock.mockImplementation((method: string) => {
        if (method === "host.notifications.list") {
          return new Promise((resolve) => {
            resolveList = resolve;
          });
        }
        return Promise.resolve({});
      });

      renderPopover();
      fireEvent.click(await screen.findByTestId("notifications-load-older"));

      await waitFor(() => {
        expect(useHostNotificationsStore.getState().recentStatus).toBe(
          "loading",
        );
      });

      // Bump snapshotEpoch mid-flight so the deferred response is stale.
      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries: [], nextCursor: null },
          recent: {
            entries: [hostDone("task-unread", 90, null)],
            nextCursor: cursor,
          },
          summary: { unreadCount: 1, attentionCount: 0 },
        });
      });

      await act(async () => {
        resolveList({
          entries: [hostDone("stale-older", 40, null)],
          nextCursor: null,
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(
        useHostNotificationsStore.getState().byId["stale-older"],
      ).toBeUndefined();
      expect(
        trackSpy.mock.calls.filter(
          (call) => call[0] === AnalyticsEvent.NotificationPageLoaded,
        ),
      ).toHaveLength(0);
      trackSpy.mockRestore();
    });

    it("emits no page_loaded success when an ordinary live frame crosses the request (same epoch)", async () => {
      // An ordinary live upsert bumps liveLifecycleRevision without touching
      // snapshotEpoch, so host/epoch equality alone would wrongly treat the
      // crossed response as current. The store's merge already rejects it;
      // this proves the analytics tracker uses the identical revision guard
      // rather than a looser one.
      const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
      bindHostClient();
      const cursor = chronologicalCursor(90, "task-unread");
      applyHostSnapshot({
        entries: [hostDone("task-unread", 90, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: cursor,
        attentionCursor: null,
      });

      let resolveList: (value: {
        readonly entries: ReadonlyArray<HostNotificationEntry>;
        readonly nextCursor: HostNotificationsChronologicalCursor | null;
      }) => void = () => undefined;
      hostRequestMock.mockImplementation((method: string) => {
        if (method === "host.notifications.list") {
          return new Promise((resolve) => {
            resolveList = resolve;
          });
        }
        return Promise.resolve({});
      });

      renderPopover();
      fireEvent.click(await screen.findByTestId("notifications-load-older"));

      await waitFor(() => {
        expect(useHostNotificationsStore.getState().recentStatus).toBe(
          "loading",
        );
      });

      // A live arrival crosses the in-flight request: same host, same
      // snapshotEpoch, but liveLifecycleRevision advances.
      act(() => {
        useHostNotificationsStore
          .getState()
          .applyUpsertFrame(hostDone("live-new", 200, null), [], {
            unreadCount: 2,
            attentionCount: 0,
          });
      });

      await act(async () => {
        resolveList({
          entries: [hostDone("crossed-older", 40, null)],
          nextCursor: null,
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(
        useHostNotificationsStore.getState().byId["crossed-older"],
      ).toBeUndefined();
      expect(
        trackSpy.mock.calls.filter(
          (call) => call[0] === AnalyticsEvent.NotificationPageLoaded,
        ),
      ).toHaveLength(0);
      trackSpy.mockRestore();
    });

    it("keeps stale Load-older rows out of the feed DOM after a live upsert crosses the request", async () => {
      // Complement to the analytics-only same-epoch race above: assert the
      // rendered feed never shows the discarded page's rows, the Load older
      // control recovers to a usable idle state, and a subsequent real load
      // still uses the unchanged cursor.
      bindHostClient();
      const cursor = chronologicalCursor(90, "task-unread");
      applyHostSnapshot({
        entries: [hostDone("task-unread", 90, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: cursor,
        attentionCursor: null,
      });

      const listResolvers: Array<
        (value: {
          readonly entries: ReadonlyArray<HostNotificationEntry>;
          readonly nextCursor: HostNotificationsChronologicalCursor | null;
        }) => void
      > = [];
      hostRequestMock.mockImplementation((method: string) => {
        if (method === "host.notifications.list") {
          return new Promise((resolve) => {
            listResolvers.push(resolve);
          });
        }
        return Promise.resolve({});
      });

      renderPopover();
      fireEvent.click(await screen.findByTestId("notifications-load-older"));

      await waitFor(() => {
        expect(useHostNotificationsStore.getState().recentStatus).toBe(
          "loading",
        );
      });
      expect(listResolvers).toHaveLength(1);

      act(() => {
        useHostNotificationsStore
          .getState()
          .applyUpsertFrame(hostDone("live-new", 200, null), [], {
            unreadCount: 2,
            attentionCount: 0,
          });
      });

      await act(async () => {
        listResolvers[0]?.({
          entries: [hostDone("stale-page-row", 40, null)],
          nextCursor: chronologicalCursor(40, "stale-page-row"),
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(useHostNotificationsStore.getState().recentStatus).toBe("idle");
      });
      expect(
        useHostNotificationsStore.getState().byId["stale-page-row"],
      ).toBeUndefined();
      expect(useHostNotificationsStore.getState().recentCursor).toEqual(cursor);

      const feedIds = notificationIds(
        screen.getAllByTestId("notification-entry"),
      );
      expect(feedIds).not.toContain("host:stale-page-row");
      expect(feedIds).toContain("host:task-unread");
      expect(feedIds).toContain("host:live-new");

      // Control is usable again with the original cursor.
      expect(screen.getByTestId("notifications-load-older")).not.toBeNull();
      expect(screen.queryByTestId("notifications-load-older-error")).toBeNull();

      fireEvent.click(screen.getByTestId("notifications-load-older"));
      await waitFor(() => {
        expect(listResolvers).toHaveLength(2);
      });
      expect(hostRequestMock).toHaveBeenLastCalledWith(
        "host.notifications.list",
        {
          filter: "recent",
          limit: 50,
          cursor,
        },
      );

      await act(async () => {
        listResolvers[1]?.({
          entries: [hostDone("real-older", 40, null)],
          nextCursor: chronologicalCursor(40, "real-older"),
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(
          useHostNotificationsStore.getState().byId["real-older"],
        ).toBeDefined();
      });
      expect(useHostNotificationsStore.getState().recentCursor).toEqual(
        chronologicalCursor(40, "real-older"),
      );
      expect(
        notificationIds(screen.getAllByTestId("notification-entry")),
      ).toContain("host:real-older");
      expect(
        notificationIds(screen.getAllByTestId("notification-entry")),
      ).not.toContain("host:stale-page-row");
    });

    it("tracks notification_new_revealed with the arrival count bucket before clear", async () => {
      const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
      applyHostSnapshot({
        entries: [hostDone("baseline", 100, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      renderPopover();

      await screen.findByTestId("notification-entry");
      const scrollport = screen.getByTestId("notifications-feed-scrollport");
      setScrollTop(scrollport, 80);

      act(() => {
        useHostNotificationsStore
          .getState()
          .applyUpsertFrame(hostDone("live-new-a", 200, null), [], {
            unreadCount: 2,
            attentionCount: 0,
          });
        useHostNotificationsStore
          .getState()
          .applyUpsertFrame(hostDone("live-new-b", 210, null), [], {
            unreadCount: 3,
            attentionCount: 0,
          });
      });

      const pill = await screen.findByTestId("notifications-new-arrivals");
      scrollport.scrollTo = vi.fn() as typeof scrollport.scrollTo;
      fireEvent.click(pill);

      const revealed = trackSpy.mock.calls.filter(
        (call) => call[0] === AnalyticsEvent.NotificationNewRevealed,
      );
      expect(revealed).toHaveLength(1);
      expect(revealed[0]?.[1]).toEqual({ count_bucket: "2-5" });
      trackSpy.mockRestore();
    });
  });

  describe("keyboard traversal", () => {
    /** The feed id of the row that currently holds focus, if any. */
    function focusedRowId(): string | undefined {
      const active = document.activeElement;
      if (!(active instanceof HTMLElement)) return undefined;
      return active.dataset.notificationId;
    }

    function seedTraversalFeed(): void {
      applyHostSnapshot({
        entries: [
          hostPrompt("prompt", 100),
          hostDone("done-unread", 90, null),
          hostDone("done-read", 80, 10),
        ],
        summary: { unreadCount: 2, attentionCount: 1 },
        recentCursor: null,
        attentionCursor: null,
      });
      // Read AND payload-less: nothing inside this row is focusable, so it is
      // exactly the row a control-focusing traversal would silently skip.
      useAppLocalNotificationsStore.getState().activateIdentity("user-a");
      useAppLocalNotificationsStore.getState().upsert({
        id: "sys-read",
        updatedAt: 70,
        readAt: 75,
        kind: "stream.transport.error",
        sourceRef: "sys-read",
        payload: null,
        message: "Worktree failed",
        detail: null,
      });
    }

    it("walks every row with Down/Up and wraps at both ends", async () => {
      seedTraversalFeed();
      renderPopover();

      await screen.findByText("Needs attention");
      const shell = screen.getByTestId("notifications-popover");
      const ids = notificationIds(screen.getAllByTestId("notification-entry"));
      expect(ids).toHaveLength(4);

      for (const id of ids) {
        fireEvent.keyDown(shell, { key: "ArrowDown" });
        expect(focusedRowId()).toBe(id);
      }
      // Past the last row, back to the first.
      fireEvent.keyDown(shell, { key: "ArrowDown" });
      expect(focusedRowId()).toBe(ids[0]);
      // And back off the top to the last.
      fireEvent.keyDown(shell, { key: "ArrowUp" });
      expect(focusedRowId()).toBe(ids[ids.length - 1]);

      fireEvent.keyDown(shell, { key: "Home" });
      expect(focusedRowId()).toBe(ids[0]);
      fireEvent.keyDown(shell, { key: "End" });
      expect(focusedRowId()).toBe(ids[ids.length - 1]);
    });

    it("reaches a read row that has no focusable control of its own", async () => {
      seedTraversalFeed();
      renderPopover();

      await screen.findByText("Needs attention");
      const shell = screen.getByTestId("notifications-popover");
      const rows = screen.getAllByTestId("notification-entry");
      const unfocusable = rows.find(
        (row) => row.dataset.notificationId === "app-local:sys-read",
      );
      if (unfocusable === undefined) throw new Error("missing app-local row");
      expect(unfocusable.querySelector("button")).toBeNull();

      const visited = new Set<string | undefined>();
      for (let step = 0; step < rows.length; step += 1) {
        fireEvent.keyDown(shell, { key: "ArrowDown" });
        visited.add(focusedRowId());
      }
      expect(visited.has("app-local:sys-read")).toBe(true);
    });

    it("walks the waiting skill rows among Recent's, in the order drawn, and back", async () => {
      seedTraversalFeed();
      signInUserA();
      // The team's group is newer than Recent's notifications (90 and below)
      // and Personal's row older, so they sit around them.
      useSkillReviewRequestsStore.setState({
        userId: "user-a",
        requests: [
          waitingRequestOf("gamma", 150),
          {
            ...waitingRequestOf("journal", 50),
            configurationId: PERSONAL_CONFIGURATION_ID,
            environmentId: "env-personal",
            environmentName: "Personal",
          },
          waitingRequestOf("alpha", 10),
        ],
      });
      renderPopover();

      await screen.findByText("Recent activity");
      const shell = screen.getByTestId("notifications-popover");
      const ids = notificationIds(
        screen
          .getAllByTestId(
            /^(skill-review-environment-item|skill-review-item|notification-entry)$/,
          )
          .map(feedRowOf),
      );
      expect(ids).toEqual([
        "host:prompt",
        "skill-review-environment:env-team",
        "host:done-unread",
        "host:done-read",
        "app-local:sys-read",
        "skill-review:journal:journal-w",
      ]);

      for (const id of ids) {
        fireEvent.keyDown(shell, { key: "ArrowDown" });
        expect(focusedRowId()).toBe(id);
      }
      for (const id of ids.slice(0, -1).reverse()) {
        fireEvent.keyDown(shell, { key: "ArrowUp" });
        expect(focusedRowId()).toBe(id);
      }
    });

    it("hands focus to the heading when the focused skill row leaves, and Down then reaches Recent", async () => {
      applyHostSnapshot({
        entries: [hostDone("recent", 100, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      signInUserA();
      useSkillReviewRequestsStore.setState({
        userId: "user-a",
        requests: [waitingRequestOf("notes", 300)],
      });
      renderPopover();
      const review = await screen.findByTestId("skill-review-item");
      review.focus();
      expect(document.activeElement).toBe(review);

      // Another reviewer decides the change: the row goes.
      act(() => {
        useSkillReviewRequestsStore.setState({
          userId: "user-a",
          requests: [],
        });
      });

      await waitFor(() =>
        expect(screen.queryByTestId("skill-review-item")).toBeNull(),
      );
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Notifications" }),
      );
      fireEvent.keyDown(screen.getByTestId("notifications-popover"), {
        key: "ArrowDown",
      });
      expect(focusedRowId()).toBe("host:recent");
    });

    it("steps from the notification above a changed-without-approval line onto it, then onto the one below, and back", async () => {
      const now = Date.now();
      applyHostSnapshot({
        entries: [
          hostDone("above", now - 60_000, null),
          hostDone("below", now - 600_000, null),
        ],
        summary: { unreadCount: 2, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      signInUserA();
      const line = changedWithoutApprovalLine(0, now - 120_000);
      useSkillChangeLinesStore.setState({ userId: "user-a", lines: [line] });
      renderPopover();

      await screen.findByTestId("skill-change-line");
      const shell = screen.getByTestId("notifications-popover");
      const order = ["host:above", skillChangeFeedId(line), "host:below"];
      for (const id of order) {
        fireEvent.keyDown(shell, { key: "ArrowDown" });
        expect(focusedRowId()).toBe(id);
      }
      for (const id of order.slice(0, -1).reverse()) {
        fireEvent.keyDown(shell, { key: "ArrowUp" });
        expect(focusedRowId()).toBe(id);
      }
    });

    describe("on a changed-without-approval line", () => {
      afterEach(() => {
        useSkillsPickStore.setState({ pick: null });
        useSettingsEnvironmentPickStore.setState({ pick: null });
        resetSettingsOpenIntentForTests();
      });

      /** A line between two notifications, which the feed draws in that order. */
      async function renderLineBetweenTwoNotifications(): Promise<{
        readonly shell: HTMLElement;
        readonly row: HTMLElement;
        readonly rowId: string;
      }> {
        const now = Date.now();
        applyHostSnapshot({
          entries: [
            hostDone("above", now - 60_000, null),
            hostDone("below", now - 600_000, null),
          ],
          summary: { unreadCount: 2, attentionCount: 0 },
          recentCursor: null,
          attentionCursor: null,
        });
        signInUserA();
        const line = changedWithoutApprovalLine(0, now - 120_000);
        useSkillChangeLinesStore.setState({ userId: "user-a", lines: [line] });
        renderPopover();
        const row = await screen.findByTestId("skill-change-line");
        return {
          shell: screen.getByTestId("notifications-popover"),
          row,
          rowId: skillChangeFeedId(line),
        };
      }

      it("steps on from its tick, Down to the notification below and Up to the one above", async () => {
        const { shell, row } = await renderLineBetweenTwoNotifications();
        const tick = within(row).getByRole("button", { name: "Mark read" });

        tick.focus();
        expect(document.activeElement).toBe(tick);
        fireEvent.keyDown(shell, { key: "ArrowDown" });
        expect(focusedRowId()).toBe("host:below");

        tick.focus();
        fireEvent.keyDown(shell, { key: "ArrowUp" });
        expect(focusedRowId()).toBe("host:above");
      });

      it("opens that environment's Activity on Enter on the row, and not on Enter on its tick", async () => {
        const { shell, row, rowId } = await renderLineBetweenTwoNotifications();
        for (const id of ["host:above", rowId]) {
          fireEvent.keyDown(shell, { key: "ArrowDown" });
          expect(focusedRowId()).toBe(id);
        }
        expect(document.activeElement).toBe(row);

        fireEvent.keyDown(
          within(row).getByRole("button", { name: "Mark read" }),
          { key: "Enter" },
        );
        expect(useSettingsOpenIntentStore.getState().intent).toBeNull();

        fireEvent.keyDown(row, { key: "Enter" });
        expect(useSettingsOpenIntentStore.getState().intent).toMatchObject({
          section: "skills",
          page: { environmentId: "env-0", opens: "activity" },
        });
      });
    });

    describe("on a waiting skill row", () => {
      /** An unread row and a read one among Recent's, each beside notifications, under a prompt in Attention. */
      async function renderWaitingRowsBesideNotifications(): Promise<{
        readonly shell: HTMLElement;
        readonly unread: HTMLElement;
      }> {
        applyHostSnapshot({
          entries: [
            hostPrompt("prompt", 400),
            hostDone("newer", 250, null),
            hostDone("older", 150, null),
          ],
          summary: { unreadCount: 3, attentionCount: 1 },
          recentCursor: null,
          attentionCursor: null,
        });
        signInUserA();
        useSkillReviewRequestsStore.setState({
          userId: "user-a",
          requests: [
            waitingRequestOf("notes", 300),
            personalWaitingRequestOf("journal", 200),
          ],
          seenUpTo: new Map([["env-personal", 200]]),
        });
        renderPopover();
        const recent = sectionLabelled(
          await screen.findByText("Recent activity"),
        );
        return {
          shell: screen.getByTestId("notifications-popover"),
          unread: feedRowOf(
            within(recent).getAllByTestId("skill-review-item")[0],
          ),
        };
      }

      it("lands on an unread row and a read one among Recent's, in the order drawn, and back", async () => {
        const { shell } = await renderWaitingRowsBesideNotifications();
        const order = [
          "host:prompt",
          "skill-review:notes:notes-w",
          "host:newer",
          "skill-review:journal:journal-w",
          "host:older",
        ];

        for (const id of order) {
          fireEvent.keyDown(shell, { key: "ArrowDown" });
          expect(focusedRowId()).toBe(id);
        }
        for (const id of order.slice(0, -1).reverse()) {
          fireEvent.keyDown(shell, { key: "ArrowUp" });
          expect(focusedRowId()).toBe(id);
        }
      });

      it("steps on from its tick, Down to the row below and Up to the one above", async () => {
        const { shell, unread } = await renderWaitingRowsBesideNotifications();
        const tick = within(unread).getByTestId("skill-review-item-mark-read");

        tick.focus();
        expect(document.activeElement).toBe(tick);
        fireEvent.keyDown(shell, { key: "ArrowDown" });
        expect(focusedRowId()).toBe("host:newer");

        tick.focus();
        fireEvent.keyDown(shell, { key: "ArrowUp" });
        expect(focusedRowId()).toBe("host:prompt");
      });
    });

    it("leaves modified arrows to the rest of the app", async () => {
      seedTraversalFeed();
      renderPopover();

      await screen.findByText("Needs attention");
      const shell = screen.getByTestId("notifications-popover");
      fireEvent.keyDown(shell, { key: "ArrowDown", metaKey: true });
      expect(focusedRowId()).toBeUndefined();
      fireEvent.keyDown(shell, { key: "ArrowDown", altKey: true });
      expect(focusedRowId()).toBeUndefined();
    });
  });

  describe("unread waiting skill rows among Recent activity's rows", () => {
    it("places a waiting row by its time among Recent activity's notifications and a changed-without-approval line", async () => {
      const now = Date.now();
      applyHostSnapshot({
        entries: [
          hostDone("newest", now - 60_000, null),
          hostDone("oldest", now - 900_000, null),
        ],
        summary: { unreadCount: 2, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      signInUserA();
      const line = changedWithoutApprovalLine(0, now - 300_000);
      useSkillChangeLinesStore.setState({ userId: "user-a", lines: [line] });
      useSkillReviewRequestsStore.setState({
        userId: "user-a",
        requests: [waitingRequestOf("notes", now - 600_000)],
      });
      renderPopover();

      const recent = sectionLabelled(
        await screen.findByText("Recent activity"),
      );
      const rows = within(recent).getAllByTestId(
        /^(notification-entry|skill-change-line|skill-review-item)$/,
      );
      expect(notificationIds(rows.map(feedRowOf))).toEqual([
        "host:newest",
        skillChangeFeedId(line),
        "skill-review:notes:notes-w",
        "host:oldest",
      ]);
    });

    it("draws no Needs attention section for waiting rows alone", async () => {
      signInUserA();
      useSkillReviewRequestsStore.setState({
        userId: "user-a",
        requests: [waitingRequestOf("notes", 300)],
      });
      renderPopover();

      await screen.findByTestId("skill-review-item");
      expect(screen.queryByText("Needs attention")).toBeNull();
    });

    it("holds only prompts in the drawer's Needs you group, and draws the waiting rows under Recent activity", async () => {
      applyHostSnapshot({
        entries: [hostPrompt("prompt", 100)],
        summary: { unreadCount: 1, attentionCount: 1 },
        recentCursor: null,
        attentionCursor: null,
      });
      signInUserA();
      useSkillReviewRequestsStore.setState({
        userId: "user-a",
        requests: [
          waitingRequestOf("alpha", 300),
          waitingRequestOf("gamma", 200),
        ],
      });
      renderInboxPopover();

      const needsYou = await screen.findByTestId("needs-you-group");
      expect(needsYou.textContent).toContain("Needs you · 1");
      const prompts = within(needsYou).getAllByTestId("needs-you-item");
      expect(notificationIds(prompts)).toEqual(["host:prompt"]);
      expect(within(needsYou).queryByTestId(/^skill-review/)).toBeNull();
      // The team's two skills are one row, under Recent activity.
      const recent = sectionLabelled(screen.getByText("Recent activity"));
      expect(
        notificationIds(
          within(recent)
            .getAllByTestId(/^skill-review(-environment)?-item$/)
            .map(feedRowOf),
        ),
      ).toEqual(["skill-review-environment:env-team"]);
    });
  });

  describe("waiting skill rows' look, filters and Needs action", () => {
    const UNREAD_ID = "skill-review:notes:notes-w";
    const READ_ID = "skill-review:journal:journal-w";

    /** notes waits in the team with no seen moment, journal in Personal asked for at the moment itself. */
    function seedUnreadAndReadRows(): void {
      signInUserA();
      useSkillReviewRequestsStore.setState({
        userId: "user-a",
        requests: [
          waitingRequestOf("notes", 300),
          personalWaitingRequestOf("journal", 200),
        ],
        seenUpTo: new Map([["env-personal", 200]]),
      });
    }

    function waitingRowIds(): Array<string | undefined> {
      return notificationIds(
        screen
          .queryAllByTestId(/^skill-review(-environment)?-item$/)
          .map(feedRowOf),
      );
    }

    it("draws an unread row with its dot, medium title and tick, and a read one in the read look with no tick, among Recent activity's rows", async () => {
      applyHostSnapshot({
        entries: [hostDone("newer", 250, null), hostDone("older", 150, null)],
        summary: { unreadCount: 2, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      seedUnreadAndReadRows();
      renderPopover();

      const recent = sectionLabelled(
        await screen.findByText("Recent activity"),
      );
      const rows = within(recent).getAllByTestId(
        /^(notification-entry|skill-review-item)$/,
      );
      expect(notificationIds(rows.map(feedRowOf))).toEqual([
        UNREAD_ID,
        "host:newer",
        READ_ID,
        "host:older",
      ]);
      const unread = rows[0];
      const read = rows[2];
      expect(lookOf(feedRowOf(unread), "notes")).toEqual({
        dot: "shown",
        title: "medium",
      });
      expect(
        within(feedRowOf(unread)).getByTestId("skill-review-item-mark-read"),
      ).toBeTruthy();
      expect(lookOf(feedRowOf(read), "journal")).toEqual({
        dot: "hidden",
        title: "normal",
      });
      expect(
        within(feedRowOf(read)).queryByTestId("skill-review-item-mark-read"),
      ).toBeNull();
    });

    it.each([
      {
        filter: "Unread only",
        keeps: [UNREAD_ID],
        turnOn: () =>
          useNotificationsPopoverStore.setState({ unreadOnly: true }),
        turnOff: () =>
          useNotificationsPopoverStore.setState({ unreadOnly: false }),
      },
      {
        filter: "Needs action off",
        keeps: [],
        turnOn: () =>
          useNotificationsPopoverStore.setState({
            severities: new Set(
              [...ALL_NOTIFICATION_SEVERITIES].filter(
                (severity) => severity !== "needs_action",
              ),
            ),
          }),
        turnOff: () =>
          useNotificationsPopoverStore.setState({
            severities: ALL_NOTIFICATION_SEVERITIES,
          }),
      },
      {
        filter: "Collaboration off",
        keeps: [],
        turnOn: () =>
          useNotificationsPopoverStore.setState({
            categories: new Set(
              [...ALL_NOTIFICATION_CATEGORIES].filter(
                (category) => category !== "collaboration",
              ),
            ),
          }),
        turnOff: () =>
          useNotificationsPopoverStore.setState({
            categories: ALL_NOTIFICATION_CATEGORIES,
          }),
      },
    ])(
      "under $filter keeps $keeps among the waiting rows, and draws both again once it is off",
      async ({ keeps, turnOn, turnOff }) => {
        // An unread task notification stays under either filter: it says the feed is drawn.
        applyHostSnapshot({
          entries: [hostDone("anchor", 250, null)],
          summary: { unreadCount: 1, attentionCount: 0 },
          recentCursor: null,
          attentionCursor: null,
        });
        seedUnreadAndReadRows();
        turnOn();
        renderPopover();

        await screen.findByTestId("notification-entry");
        expect(waitingRowIds()).toEqual(keeps);

        act(() => {
          turnOff();
        });

        await waitFor(() =>
          expect(waitingRowIds()).toEqual([UNREAD_ID, READ_ID]),
        );
      },
    );

    it("keeps listing waiting rows in Recent activity while Needs action is switched off", async () => {
      useSettingsStore.setState({
        notificationNotify: {
          ...DEFAULT_NOTIFICATION_NOTIFY,
          needs_action: false,
        },
      });
      seedUnreadAndReadRows();
      renderPopover();

      await screen.findByText("Recent activity");
      expect(waitingRowIds()).toEqual([UNREAD_ID, READ_ID]);
    });
  });

  describe("changed-without-approval lines among Recent activity's rows", () => {
    it("draws a line as a row of Recent activity between a newer and an older notification, with its age and its tick", async () => {
      const now = Date.now();
      applyHostSnapshot({
        entries: [
          hostDone("newer", now - 60_000, null),
          hostDone("older", now - 600_000, null),
        ],
        summary: { unreadCount: 2, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      signInUserA();
      useSkillChangeLinesStore.setState({
        userId: "user-a",
        lines: [changedWithoutApprovalLine(0, now - 120_000)],
      });
      renderPopover();

      const recent = sectionLabelled(
        await screen.findByText("Recent activity"),
      );
      const rows = within(recent).getAllByTestId(
        /^(notification-entry|skill-change-line)$/,
      );
      expect(rows.map((row) => row.dataset.testid)).toEqual([
        "notification-entry",
        "skill-change-line",
        "notification-entry",
      ]);
      expect(within(rows[1]).getByText("Skill 0 changed")).toBeTruthy();
      expect(within(rows[1]).getByText("2m ago")).toBeTruthy();
      expect(
        within(rows[1]).getByRole("button", { name: "Mark read" }),
      ).toBeTruthy();
      expect(screen.queryByText("Changed without approval")).toBeNull();
    });

    it("puts a line from yesterday under a Yesterday separator of its own among today's notifications", async () => {
      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);
      // Today's notification stays today even a minute past midnight.
      const today = Math.max(startOfToday.getTime() + 1, Date.now() - 60_000);
      applyHostSnapshot({
        entries: [hostDone("today", today, null)],
        summary: { unreadCount: 1, attentionCount: 0 },
        recentCursor: null,
        attentionCursor: null,
      });
      signInUserA();
      useSkillChangeLinesStore.setState({
        userId: "user-a",
        lines: [
          changedWithoutApprovalLine(
            0,
            startOfToday.getTime() - 12 * 3_600_000,
          ),
        ],
      });
      renderPopover();

      const recent = sectionLabelled(
        await screen.findByText("Recent activity"),
      );
      const items = within(recent).getAllByTestId(
        /^(notification-temporal-separator|notification-entry|skill-change-line)$/,
      );
      expect(
        items.map((item) =>
          item.dataset.testid === "notification-temporal-separator"
            ? item.textContent
            : item.dataset.testid,
        ),
      ).toEqual([
        "Today",
        "notification-entry",
        "Yesterday",
        "skill-change-line",
      ]);
    });

    it("hides the line under a kind filter without info and shows the filter-empty state, then shows it again", async () => {
      signInUserA();
      useSkillChangeLinesStore.setState({
        userId: "user-a",
        lines: [changedWithoutApprovalLine(0, Date.now() - 120_000)],
      });
      useNotificationsPopoverStore.setState({
        severities: new Set(
          [...ALL_NOTIFICATION_SEVERITIES].filter(
            (severity) => severity !== "info",
          ),
        ),
      });
      renderPopover();

      expect(
        within(
          await screen.findByTestId("notifications-filter-empty"),
        ).getByText("No notifications match"),
      ).toBeTruthy();
      expect(screen.queryByTestId("skill-change-line")).toBeNull();

      act(() => {
        useNotificationsPopoverStore.setState({
          severities: ALL_NOTIFICATION_SEVERITIES,
        });
      });

      expect(await screen.findByTestId("skill-change-line")).toBeTruthy();
      expect(screen.queryByTestId("notifications-filter-empty")).toBeNull();
    });
  });

  describe("Review on a waiting skill change", () => {
    const settings = {
      active: null,
      openSettings: vi.fn(),
      openHistory: vi.fn(),
      close: vi.fn(),
      setSection: vi.fn(),
      isOverlayActive: () => false,
    };

    beforeEach(() => {
      settings.openSettings.mockClear();
      setSystemTabModalApi(settings);
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "user-a",
          userName: "A",
          email: "a@example.test",
        },
        contextMetadata: { userId: "user-a", username: "a" },
      });
    });

    afterEach(() => {
      setSystemTabModalApi(null);
      useSkillsPickStore.setState({ pick: null });
      useSettingsEnvironmentPickStore.setState({ pick: null });
      resetSettingsOpenIntentForTests();
    });

    it.each([
      {
        request: waitingSkillRequest("notes", "Notes"),
        skillsPick: {
          kind: "environment",
          environment: {
            environmentId: "env-team",
            name: "Acme",
            personal: false,
          },
        },
        environmentPick: { kind: "team", environmentId: "env-team" },
      },
      {
        request: {
          ...waitingSkillRequest("notes", "Notes"),
          configurationId: PERSONAL_CONFIGURATION_ID,
          environmentId: "env-personal",
          environmentName: "Personal",
        },
        skillsPick: {
          kind: "environment",
          environment: {
            environmentId: "env-personal",
            name: "Personal",
            personal: true,
          },
        },
        environmentPick: { kind: "personal" },
      },
    ])(
      "opens Settings on Skills for $skillsPick.environment.name, the environment the change waits in",
      async ({ request, skillsPick, environmentPick }) => {
        useSkillReviewRequestsStore.setState({
          userId: "user-a",
          requests: [request],
        });
        renderPopover();

        fireEvent.click(await screen.findByTestId("skill-review-item"));

        expect(settings.openSettings).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ section: "skills" }),
        );
        expect(useSkillsPickStore.getState().pick).toEqual(skillsPick);
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          environmentPick,
        );
      },
    );

    it("opens Review on Enter on the row, and not on Enter on its tick", async () => {
      useSkillReviewRequestsStore.setState({
        userId: "user-a",
        requests: [waitingRequestOf("notes", 300)],
      });
      renderPopover();
      const row = feedRowOf(await screen.findByTestId("skill-review-item"));

      fireEvent.keyDown(
        within(row).getByTestId("skill-review-item-mark-read"),
        { key: "Enter" },
      );
      expect(settings.openSettings).not.toHaveBeenCalled();

      fireEvent.keyDown(row, { key: "Enter" });
      expect(settings.openSettings).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ section: "skills" }),
      );
    });

    it("opens Settings on the team's Skills from the grouped row, with no review asked, and asks for its Needs approval list", async () => {
      useSkillReviewRequestsStore.setState({
        userId: "user-a",
        requests: [
          waitingRequestOf("alpha", 300),
          waitingRequestOf("gamma", 200),
        ],
      });
      renderPopover();

      fireEvent.click(
        await screen.findByTestId("skill-review-environment-item"),
      );

      expect(settings.openSettings).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ section: "skills" }),
      );
      expect(useSkillsPickStore.getState().pick).toEqual({
        kind: "environment",
        environment: {
          environmentId: "env-team",
          name: "Acme",
          personal: false,
        },
      });
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: "env-team",
      });
      expect(useSettingsOpenIntentStore.getState().intent).toMatchObject({
        section: "skills",
        review: null,
        page: { environmentId: "env-team", opens: "needs approval" },
      });
    });
  });
});

/** `waitingSkillRequest` for `skillId`, asked at `at`. */
function waitingRequestOf(skillId: string, at: number): SkillReviewRequest {
  const request = waitingSkillRequest(skillId, skillId);
  const change = { ...request.change, at };
  return {
    ...request,
    skill: { ...request.skill, waiting: [change] },
    change,
  };
}

/** `waitingRequestOf` in Personal, a different environment from the team's, so the two have their own seen moments. */
function personalWaitingRequestOf(
  skillId: string,
  at: number,
): SkillReviewRequest {
  return {
    ...waitingRequestOf(skillId, at),
    configurationId: PERSONAL_CONFIGURATION_ID,
    environmentId: "env-personal",
    environmentName: "Personal",
  };
}

/** A waiting row's dot and the weight of its title, which say whether the person has read it. */
function lookOf(
  row: HTMLElement,
  title: string,
): {
  readonly dot: "shown" | "hidden";
  readonly title: "normal" | "medium";
} {
  const dot = row.querySelector(".bg-info");
  if (dot === null) throw new Error("A waiting row has no dot");
  return {
    dot: dot.classList.contains("invisible") ? "hidden" : "shown",
    title: within(row).getByText(title).classList.contains("font-normal")
      ? "normal"
      : "medium",
  };
}

/** The section whose label is `label`. */
function sectionLabelled(label: HTMLElement): HTMLElement {
  const section = label.closest("section");
  if (section === null) throw new Error("The label has no section");
  return section;
}

/** The person the skill stores answer for. */
function signInUserA(): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: "user-a", userName: "A", email: "a@example.test" },
    contextMetadata: { userId: "user-a", username: "a" },
  });
}

describe("skill news under a filter", () => {
  beforeEach(() => {
    hostRequestMock.mockReset();
    hostBindingState.current = null;
    __resetHostNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
    __resetNotificationsStoreForTests();
    resetPopoverFilters();
    signInUserA();
  });

  afterEach(() => {
    cleanup();
    resetPopoverFilters();
    useSkillChangeLinesStore.setState(
      useSkillChangeLinesStore.getInitialState(),
      true,
    );
    useSkillReviewRequestsStore.setState(
      useSkillReviewRequestsStore.getInitialState(),
      true,
    );
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  function teamLine(at: number): SkillChangeLine {
    return {
      ...changedWithoutApprovalLine(9, at),
      configurationId: "env-team",
      environmentId: "env-team",
    };
  }

  /** Renders the center and answers the moves of the seen moment it starts. */
  function renderForMoves(severity: HostNotificationSeverity): () => unknown[] {
    useNotificationsPopoverStore.setState({
      severities: new Set(
        [...ALL_NOTIFICATION_SEVERITIES].filter((each) => each !== severity),
      ),
    });
    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider
          router={buildRouter(() => (
            <PopoverShell />
          ))}
        />
      </QueryClientProvider>,
    );
    return () =>
      queryClient
        .getMutationCache()
        .getAll()
        .map((mutation) => mutation.state.variables)
        .filter((variables) => isSeenMove(variables));
  }

  it("leaves a shown line unread when reading it would read a hidden older row", async () => {
    useSkillReviewRequestsStore.setState({
      userId: "user-a",
      requests: [waitingRequestOf("notes", 100)],
      seenUpTo: new Map(),
    });
    useSkillChangeLinesStore.setState({
      userId: "user-a",
      lines: [teamLine(500), changedWithoutApprovalLine(1, 500)],
    });
    const moves = renderForMoves("needs_action");

    fireEvent.click(await screen.findByRole("button", { name: "Mark 1 read" }));

    await waitFor(() =>
      expect(moves()).toEqual([{ environmentId: "env-1", upTo: 500 }]),
    );
  });

  it("leaves a shown waiting row unread when reading it would read a hidden older line", async () => {
    useSkillReviewRequestsStore.setState({
      userId: "user-a",
      requests: [
        waitingRequestOf("notes", 300),
        personalWaitingRequestOf("journal", 300),
      ],
      seenUpTo: new Map(),
    });
    useSkillChangeLinesStore.setState({
      userId: "user-a",
      lines: [teamLine(100)],
    });
    const moves = renderForMoves("info");

    fireEvent.click(await screen.findByRole("button", { name: "Mark 1 read" }));

    await waitFor(() =>
      expect(moves()).toEqual([{ environmentId: "env-personal", upTo: 300 }]),
    );
  });

  it("leaves skill news out of a filtered Clear, and reads it on an unfiltered one", async () => {
    useAppLocalNotificationsStore.getState().activateIdentity("user-a");
    useAppLocalNotificationsStore.getState().upsert({
      id: "local-row",
      updatedAt: 50,
      readAt: null,
      kind: "stream.transport.error",
      sourceRef: "local-row",
      payload: null,
      message: "Worktree failed",
      detail: null,
    });
    useSkillChangeLinesStore.setState({
      userId: "user-a",
      lines: [changedWithoutApprovalLine(1, 500)],
    });
    // `done` off: a filter that hides none of the rows here.
    const moves = renderForMoves("done");

    fireEvent.click(await screen.findByRole("button", { name: "Clear 1…" }));
    expect(screen.getByRole("dialog").textContent).toContain(
      "1 more shown can't be cleared this way, so it stays too.",
    );
    fireEvent.click(screen.getByTestId("confirm-action"));
    await waitFor(() =>
      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]),
    );
    expect(moves()).toEqual([]);

    act(() => {
      resetPopoverFilters();
    });
    fireEvent.click(screen.getByRole("button", { name: "Clear all…" }));
    fireEvent.click(screen.getByTestId("confirm-action"));
    await waitFor(() =>
      expect(moves()).toEqual([{ environmentId: "env-1", upTo: 500 }]),
    );
  });
});

/** A move of the seen moment, among whatever else was written. */
function isSeenMove(variables: unknown): boolean {
  return (
    typeof variables === "object" &&
    variables !== null &&
    "environmentId" in variables &&
    "upTo" in variables
  );
}
