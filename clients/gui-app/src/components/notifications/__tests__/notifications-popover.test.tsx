import {
  useMergedNotificationRows,
  useMergedNotificationUnreadCount,
  useNotificationBellState,
  useMergedNotificationsActions,
} from "@/stores/notifications/merged-notifications";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { DEFAULT_NOTIFICATION_NOTIFY } from "@/lib/notifications/notification-notify";
import { collabInviteRow } from "@/stores/notifications/__tests__/collab-invite-row-fixture";
import { publishCloudRows, commentEntry } from "./collaboration-feed-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type AnyRouter,
  Outlet,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { NotificationsPopover } from "@/components/notifications/notifications-popover";
import {
  __resetAppLocalNotificationsStoreForTests,
  emitTerminalCrashedNotification,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
} from "@/stores/notifications/host-notifications-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { setSystemModalsAvailable } from "@/stores/tabs/system-tab-modal-bridge";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import type {
  HostNotificationEntry,
  HostNotificationEntryV23,
  HostNotificationsCloudFeedRow,
  HostNotificationsCloudFeedRowV113,
  HostNotificationSeverity,
} from "@traycer/protocol/host/notifications/contracts";
import { ALL_NOTIFICATION_CATEGORIES } from "@/lib/notifications/notification-category";
import { ALL_NOTIFICATION_SEVERITIES } from "@/lib/notifications/notification-severity";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { toastFromHostError } from "@/lib/host-error-toast";
import { toast } from "sonner";
import {
  cloudNotificationFeedId,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";

const hostRequestMock = vi.hoisted(() =>
  vi.fn<(method: string, params: unknown) => Promise<unknown>>(),
);

/**
 * `createRequesterForHostId` is not optional decoration: production resolves
 * the app-wide host through the spine's id-pinned requester (redesign P4.2),
 * so a stub without it takes the subject down at first render rather than
 * failing an assertion. One host per fixture means the requester IS the
 * client, which is what makes the self-return honest here.
 */
interface StubHostClient {
  readonly request: typeof hostRequestMock;
  /**
   * The SECOND dispatch signature, and it has to exist here even though every
   * assertion in this file reads `hostRequestMock`. A call carrying a version
   * floor does not go through `request` at all - `use-host-query.ts` routes it
   * to this method instead - so a stub that omits it drops the frame silently:
   * the mutation rejects with "not a function", `onError` turns that into a
   * toast, and the call simply never appears. That reads exactly like a
   * request the subject decided not to send, which is how the mixed-feed
   * `clearAll` case failed while the production floor was correct.
   */
  readonly requestWithSignalRequiringHostMethodVersion: (
    method: string,
    params: unknown,
    signal: AbortSignal | undefined,
    requirement: {
      readonly method: string;
      readonly version: { readonly major: number; readonly minor: number };
    },
  ) => Promise<unknown>;
  readonly getActiveHostId: () => string | null;
  readonly createRequesterForHostId: (hostId: string | null) => StubHostClient;
}

interface RequestedFloor {
  readonly method: string;
  readonly version: { readonly major: number; readonly minor: number };
}

/**
 * Floors this fixture's host was asked for, so a dropped one is visible rather
 * than merely absent.
 *
 * Typed through the factory's RETURN annotation rather than an `as` assertion
 * on the literal. `oxlint --fix` strips a redundant-looking assertion here, and
 * stripping it silently infers `calls: never[]` - which makes every push a type
 * error and reads as the recorder being wrong rather than the fixer. A return
 * annotation is not something the fixer has anything to remove.
 */
interface FloorsRequested {
  calls: Array<RequestedFloor>;
}

const floorsRequested = vi.hoisted((): FloorsRequested => ({ calls: [] }));

const hostBindingState = vi.hoisted(() => ({
  current: null as {
    readonly hostClient: StubHostClient;
    readonly directory?: {
      readonly findById: (hostId: string) => typeof mockLocalHostEntry | null;
      readonly selectById: (hostId: string) => void;
      readonly getLocalEntry: () => typeof mockLocalHostEntry | null;
      readonly onChange: (listener: () => void) => { dispose: () => void };
    };
  } | null,
}));

const activeHostIdRef = vi.hoisted(() => ({
  value: null as string | null,
}));

const redialRemoteSessionsFor = vi.hoisted(() => vi.fn());
vi.mock(
  "@traycer-clients/shared/host-transport/remote/active-remote-sessions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/active-remote-sessions")
    >()),
    redialRemoteSessionsFor,
  }),
);

const notificationFeedMode = vi.hoisted<{ value: "local" | "cloud" }>(() => ({
  value: "local",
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
    useNotificationFeedMode: () => notificationFeedMode.value,
    useNotificationFeedModeSettling: () => false,
  };
});

/**
 * Controllable ready-session evidence, the same seam
 * `use-host-reachability.composition.test.tsx` uses. `originRefusal` asks the
 * shared `isConfirmedTransportRefusal` gate, whose ready-session override must
 * keep an approval actionable when this client holds a live session to a
 * cloud-`offline` origin. Partial (spread-actual) so every other export stays
 * real.
 */
const readySessionHosts = vi.hoisted(() => ({ value: new Set<string>() }));

vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/index")
      >();
    return {
      ...actual,
      hasReadyRemoteSession: (hostId: string) =>
        readySessionHosts.value.has(hostId),
    };
  },
);

vi.mock("@/lib/host-error-toast", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/host-error-toast")>();
  return {
    ...actual,
    toastFromHostError: vi.fn(actual.toastFromHostError),
  };
});

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

const TASK_TITLE = "Checkout notification title and hover behavior";
const DAY_MS = 86_400_000;

interface TargetCapture {
  epicId: string | null;
  tabId: string | null;
  focusArtifactId: string | null;
  focusThreadId: string | null;
}

function PopoverShell(props: { readonly onNavigate: () => void }): ReactNode {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  return (
    <NotificationsPopover
      variant="center"
      onNavigate={props.onNavigate}
      headingRef={headingRef}
      shellRef={shellRef}
      shellStyle={{}}
      onFilterMenuOpenChange={() => undefined}
    />
  );
}

function buildRouterWithCapture(target: TargetCapture, onNavigate: () => void) {
  // Keep the center mounted across in-app navigation the way the real app
  // shell does: routeNotification may change the route while the center is
  // still open; the shell itself must stay mounted until onNavigate closes it.
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <PopoverShell onNavigate={onNavigate} />
        <Outlet />
      </>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "epics/$epicId/$tabId",
    validateSearch: (search: Record<string, unknown>) => ({
      focusedAt:
        typeof search.focusedAt === "number" ? search.focusedAt : undefined,
      focusArtifactId:
        typeof search.focusArtifactId === "string"
          ? search.focusArtifactId
          : undefined,
      focusThreadId:
        typeof search.focusThreadId === "string"
          ? search.focusThreadId
          : undefined,
    }),
    component: function EpicCaptureRouteComponent() {
      const location = useRouterState({ select: (state) => state.location });
      const parts = location.pathname.split("/");
      const epicId = parts[2];
      const tabId = parts[3];
      target.epicId = epicId.length > 0 ? epicId : null;
      target.tabId = tabId.length > 0 ? tabId : null;
      target.focusArtifactId =
        typeof location.search.focusArtifactId === "string"
          ? location.search.focusArtifactId
          : null;
      target.focusThreadId =
        typeof location.search.focusThreadId === "string"
          ? location.search.focusThreadId
          : null;
      return <div data-testid="epic-route">epic:{epicId}</div>;
    },
  });
  const routeTree = rootRoute.addChildren([indexRoute, epicRoute]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return { router };
}

/** The Notifications drawer's own shell - `variant="inbox"` alongside `PopoverShell`'s
 * `"center"`, rather than a shared parameter: `PopoverShell` and
 * `buildRouterWithCapture` have 50+ call sites across this file, and every one
 * of them is a `center` case - threading a required variant through all of
 * them for two suites' worth of `inbox` cases is a bigger, riskier diff than
 * the near-duplicate below. */
function InboxPopoverShell(props: {
  readonly onNavigate: () => void;
}): ReactNode {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  return (
    <NotificationsPopover
      variant="inbox"
      onNavigate={props.onNavigate}
      headingRef={headingRef}
      shellRef={shellRef}
      shellStyle={{}}
      onFilterMenuOpenChange={() => undefined}
    />
  );
}

/** {@link buildRouterWithCapture}, mounting {@link InboxPopoverShell}. */
function buildInboxRouterWithCapture(
  target: TargetCapture,
  onNavigate: () => void,
) {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <InboxPopoverShell onNavigate={onNavigate} />
        <Outlet />
      </>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "epics/$epicId/$tabId",
    validateSearch: (search: Record<string, unknown>) => ({
      focusedAt:
        typeof search.focusedAt === "number" ? search.focusedAt : undefined,
      focusArtifactId:
        typeof search.focusArtifactId === "string"
          ? search.focusArtifactId
          : undefined,
      focusThreadId:
        typeof search.focusThreadId === "string"
          ? search.focusThreadId
          : undefined,
    }),
    component: function EpicCaptureRouteComponent() {
      const location = useRouterState({ select: (state) => state.location });
      const parts = location.pathname.split("/");
      const epicId = parts[2];
      const tabId = parts[3];
      target.epicId = epicId.length > 0 ? epicId : null;
      target.tabId = tabId.length > 0 ? tabId : null;
      target.focusArtifactId =
        typeof location.search.focusArtifactId === "string"
          ? location.search.focusArtifactId
          : null;
      target.focusThreadId =
        typeof location.search.focusThreadId === "string"
          ? location.search.focusThreadId
          : null;
      return <div data-testid="epic-route">epic:{epicId}</div>;
    },
  });
  const routeTree = rootRoute.addChildren([indexRoute, epicRoute]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return { router };
}

function freshCapture(): TargetCapture {
  return {
    epicId: null,
    tabId: null,
    focusArtifactId: null,
    focusThreadId: null,
  };
}

function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function renderRouter(router: AnyRouter): void {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function hostAgentEntry(input: {
  readonly id: string;
  readonly kind: "agent.stopped" | "agent.stalled";
  readonly severity: "failure" | "done";
  readonly outcome: "completed" | "stopped" | "errored" | null;
  readonly updatedAt: number | null;
  readonly readAt: number | null;
}): HostNotificationEntry {
  const updatedAt = input.updatedAt ?? (input.id === "failed" ? 20 : 10);
  if (input.kind === "agent.stopped") {
    return {
      id: input.id,
      updatedAt,
      readAt: input.readAt,
      kind: "agent.stopped",
      sourceRef: input.id,
      severity: input.severity,
      outcome: input.outcome ?? "completed",
      epicId: "epic-1",
      chatId: "chat-1",
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        agentName: "Agent",
        taskTitle: TASK_TITLE,
        outcome: input.outcome ?? "completed",
      },
    };
  }
  return {
    id: input.id,
    updatedAt,
    readAt: input.readAt,
    kind: "agent.stalled",
    sourceRef: input.id,
    severity: input.severity,
    outcome: "errored",
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "agent_stalled",
      epicId: "epic-1",
      chatId: "chat-1",
      agentId: "chat-1",
      agentName: "Agent",
      taskTitle: TASK_TITLE,
      reason: "provider_buffering",
      title: "Provider is buffering",
      outcome: "errored",
    },
  };
}

function hostPrompt(
  id: string,
  updatedAt: number,
  readAt: number | null,
): Extract<HostNotificationEntry, { kind: "approval.requested" }> {
  return {
    id,
    updatedAt,
    readAt,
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

function hostInterviewPrompt(
  id: string,
  updatedAt: number,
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
    resolvedAt: null,
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "interview",
      epicId: "epic-1",
      chatId: "chat-1",
      chatTitle: "Ship the release",
      taskTitle: TASK_TITLE,
      interviewBlockId: `block-${id}`,
    },
  };
}

function hostFailure(
  id: string,
  updatedAt: number,
  readAt: number | null,
): HostNotificationEntry {
  return hostAgentEntry({
    id,
    kind: "agent.stopped",
    severity: "failure",
    outcome: "errored",
    updatedAt,
    readAt,
  });
}

function hostDone(
  id: string,
  updatedAt: number,
  readAt: number | null,
): HostNotificationEntry {
  return hostAgentEntry({
    id,
    kind: "agent.stopped",
    severity: "done",
    outcome: "completed",
    updatedAt,
    readAt,
  });
}

function cloudDone(
  entryId: string,
  readAt: number | null,
): HostNotificationsCloudFeedRow {
  return {
    entryId,
    originHostId: mockLocalHostEntry.hostId,
    coalesceKey: "agent.stopped:chat-cloud",
    entry: {
      id: entryId,
      updatedAt: 200,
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
        agentName: "Cloud agent",
        taskTitle: "Cloud task",
        outcome: "completed",
      },
    },
    presentation: { epicTitle: "Cloud task", chatTitle: "Cloud agent" },
  };
}

/**
 * A REAL projected remote origin entry (the directory service's own mapper),
 * cloud-`offline` with the given `lastSeenAt` deciding the relay-fuse
 * recovery-dial window at projection time.
 */
function offlineRemoteOrigin(
  hostId: string,
  lastSeenAt: string,
): RemoteHostDirectoryEntry {
  return hostListItemToDirectoryEntry(
    {
      hostId,
      displayName: `label-${hostId}`,
      platform: "Ubuntu",
      kind: "personal",
      publicKey: `pk-${hostId}`,
      createdAt: "2026-07-01T12:00:00.000Z",
      status: {
        connectivity: "offline",
        viewerReachability: "unknown",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "1.4.2",
        lastSeenAt,
      },
      updatePolicy: "manual",
    },
    "wss://relay.example.test/attach",
  );
}

/** A `lastSeenAt` far past the relay-fuse cap - no recovery-dial window. */
const STALE_ORIGIN_LAST_SEEN = "2026-07-03T11:59:50.000Z";

/** A team's waiting review count: ended only by the cloud, never by a client. */
function cloudReviewPending(
  entryId: string,
): HostNotificationsCloudFeedRowV113 {
  return {
    entryId,
    originHostId: "00000000-0000-0000-0000-000000000000",
    coalesceKey: "a2a-review-queue:env-1",
    entry: {
      id: entryId,
      updatedAt: 3,
      readAt: null,
      kind: "a2a.review.pending",
      sourceRef: null,
      severity: "needs_action",
      outcome: "completed",
      epicId: null,
      chatId: null,
      payload: {
        kind: "a2a_review_pending",
        environmentId: "env-1",
        pendingCount: 2,
        revision: 3,
      },
    },
    presentation: { epicTitle: null, chatTitle: null },
  };
}

function cloudApproval(
  entryId: string,
  originHostId: string,
): HostNotificationsCloudFeedRow {
  return {
    entryId,
    originHostId,
    coalesceKey: `approval.requested:${entryId}`,
    entry: hostPrompt(entryId, 300, null),
    presentation: {
      epicTitle: "Cloud epic",
      chatTitle: "Deploy checkout fix",
    },
  };
}

/** Routes origin lookups at the given remote entry, local lookups as usual. */
function bindOriginDirectory(origin: RemoteHostDirectoryEntry): void {
  directoryRef.value = {
    findById: (hostId) => {
      if (hostId === origin.hostId) return origin;
      return hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null;
    },
  };
}

function applyHostSnapshot(
  entries: ReadonlyArray<HostNotificationEntryV23>,
  summary: { readonly unreadCount: number; readonly attentionCount: number },
): void {
  useHostNotificationsStore.getState().applySnapshot({
    attention: {
      entries: entries.filter(
        (entry) =>
          entry.readAt === null &&
          (entry.severity === "needs_action" || entry.severity === "failure"),
      ),
      nextCursor: null,
    },
    recent: { entries, nextCursor: null },
    summary,
  });
}

function hostWorkspaceRecovery(
  id: string,
  owner:
    | { readonly ownerKind: "chat"; readonly chatId: string }
    | { readonly ownerKind: "terminal-agent"; readonly agentId: string },
): HostNotificationEntryV23 {
  const chatId = owner.ownerKind === "chat" ? owner.chatId : null;
  return {
    id,
    updatedAt: 10,
    readAt: 10,
    kind: "host.operation.finished",
    sourceRef: id,
    severity: "info",
    outcome: "completed",
    epicId: "epic-1",
    chatId,
    payload: {
      kind: "workspace_recovery",
      operation: "workspace.recovery",
      title: "Missing folder removed",
      message: "A folder that no longer exists was detached.",
      ownerKind: owner.ownerKind,
      ownerId: owner.ownerKind === "chat" ? owner.chatId : owner.agentId,
      epicId: "epic-1",
      chatId,
      removed: [{ workspacePath: "/work/gone", runDirectory: "/work/run" }],
    },
  };
}

function notificationIds(rows: ReadonlyArray<HTMLElement>) {
  return rows.map((row) => row.dataset.notificationId);
}

function resetPopoverFilters(): void {
  useNotificationsPopoverStore.setState({
    open: false,
    unreadOnly: false,
    severities: ALL_NOTIFICATION_SEVERITIES,
    categories: ALL_NOTIFICATION_CATEGORIES,
    originUnavailable: false,
    originUnavailableHostLabel: null,
  });
}

function bindHostClient(): void {
  const hostClient: StubHostClient = {
    request: hostRequestMock,
    requestWithSignalRequiringHostMethodVersion: (
      method,
      params,
      _signal,
      requirement,
    ) => {
      floorsRequested.calls.push(requirement);
      return hostRequestMock(method, params);
    },
    getActiveHostId: () => mockLocalHostEntry.hostId,
    createRequesterForHostId: () => hostClient,
  };
  hostBindingState.current = {
    hostClient,
    directory: {
      findById: (hostId: string) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      selectById: () => {},
      // Locality reads the local entry through useReactiveLocalHostEntry;
      // keep this mock honest for the desktop shell under test.
      getLocalEntry: () => mockLocalHostEntry,
      onChange: () => ({ dispose: () => {} }),
    },
  };
}

/** Faithful DISCONNECT: runtime binding retained (`client !== null`) while
 * the notification host ID is null on both the reactive signal and
 * `client.getActiveHostId()`, and the exact summary goes unknown. Call after
 * `applyHostSnapshot` so `byId` rows stay rendered. */
function simulateHostDisconnect(): void {
  activeHostIdRef.value = null;
  // The requester answers `null` too - a disconnect is the client addressing
  // no host, which is exactly what an unresolved id-pinned requester reports.
  const hostClient: StubHostClient = {
    request: hostRequestMock,
    requestWithSignalRequiringHostMethodVersion: (
      method,
      params,
      _signal,
      requirement,
    ) => {
      floorsRequested.calls.push(requirement);
      return hostRequestMock(method, params);
    },
    getActiveHostId: () => null,
    createRequesterForHostId: () => hostClient,
  };
  hostBindingState.current = { hostClient };
  useHostNotificationsStore.getState().markSummaryUnknown();
}

function markAllReadButton(): HTMLButtonElement {
  const button = screen.getByTestId("notifications-mark-all-read");
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error("expected mark-all button");
  }
  return button;
}

function seedUnreadAppLocal(id: string): void {
  useAppLocalNotificationsStore.getState().activateIdentity("user-popover");
  useAppLocalNotificationsStore.getState().upsert({
    id,
    updatedAt: 50,
    readAt: null,
    kind: "stream.transport.error",
    sourceRef: id,
    payload: null,
    message: "Worktree failed",
    detail: null,
  });
}

function defaultHostRequest(method: string): Promise<unknown> {
  if (
    method === "host.notifications.cloudFeed.markRead" ||
    method === "host.notifications.cloudFeed.markAllRead"
  ) {
    return Promise.resolve({ status: "applied", version: 2 });
  }
  if (method === "host.notifications.markRead") {
    return Promise.resolve({ ok: true });
  }
  if (method === "host.notifications.markAllRead") {
    return Promise.resolve({ ok: true });
  }
  return Promise.resolve({});
}

function activateButtonFor(row: HTMLElement): HTMLButtonElement {
  // Role query scoped to the row (testing guideline): the navigable body is
  // the row's first button in document order; the trailing mark-read tick is
  // its later sibling, never nested inside it.
  const button = within(row).getAllByRole("button")[0];
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error("activate button not found");
  }
  return button;
}

function startOfLocalDay(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function markAllReadCallParams(): { readonly beforeUpdatedAt: number } {
  return hostBeforeUpdatedAtCallParams("host.notifications.markAllRead");
}

function clearAllCallParams(): { readonly beforeUpdatedAt: number } {
  return hostBeforeUpdatedAtCallParams("host.notifications.clearAll");
}

function hostBeforeUpdatedAtCallParams(
  method: "host.notifications.markAllRead" | "host.notifications.clearAll",
): { readonly beforeUpdatedAt: number } {
  const call = hostRequestMock.mock.calls.find((entry) => entry[0] === method);
  const params: unknown = call === undefined ? undefined : call[1];
  if (!isRecord(params)) {
    throw new Error(`expected ${method} params`);
  }
  const beforeUpdatedAt = params["beforeUpdatedAt"];
  if (typeof beforeUpdatedAt !== "number") {
    throw new Error(`expected ${method} params`);
  }
  return { beforeUpdatedAt };
}

describe("NotificationsPopover", () => {
  beforeEach(() => {
    // The cloud-feed writes this popover dispatches re-read the live verdict;
    // a `cloud` feed mode stands for a session that holds one.
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-popover", userName: "U", email: "u@example.com" },
        { userId: "user-popover", username: "U" },
        [],
      );
    __resetTabNavigationControllerForTesting();
    hostRequestMock.mockReset();
    hostRequestMock.mockImplementation(defaultHostRequest);
    // Reset BESIDE the request mock, deliberately. The floor assertion below
    // reads these two as ONE instrument, and a recorder that outlives the mock
    // it is joined to is exactly how that assertion first came to be
    // satisfiable by a previous case's record.
    floorsRequested.calls.length = 0;
    hostBindingState.current = null;
    vi.mocked(toastFromHostError).mockClear();
    vi.mocked(toast.error).mockClear();
    __resetHostNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    useCloudNotificationsStore.setState({ accountId: "user-popover" });
    notificationFeedMode.value = "local";
    resetPopoverFilters();
    activeHostIdRef.value = mockLocalHostEntry.hostId;
    directoryRef.value = {
      findById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    };
    useEpicCanvasStore.setState({
      tabsById: {},
      openTabOrder: [],
      activeTabId: null,
      mostRecentTabIdByEpicId: {},
    });
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: { entries: [], nextCursor: null },
      summary: { unreadCount: 0, attentionCount: 0 },
    });
  });

  afterEach(() => {
    cleanup();
    setSystemModalsAvailable(false);
    useAuthStore.getState().setSignedOut();
    __resetTabNavigationControllerForTesting();
    hostBindingState.current = null;
    __resetHostNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    notificationFeedMode.value = "local";
    readySessionHosts.value.clear();
    redialRemoteSessionsFor.mockReset();
  });

  it("shows loading instead of caught up before the first cloud snapshot", async () => {
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().setConnectionState("connecting");
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);

    renderRouter(router);

    const status = await screen.findByTestId("notifications-feed-status");
    expect(status.textContent).toContain("Loading notifications");
    expect(status.textContent).toContain("Fetching your notification history.");
    expect(status.getAttribute("data-tone")).toBe("neutral");
    expect(status.className).not.toContain("bg-warning/10");
    expect(
      screen.getByTestId("notifications-feed-status-spinner"),
    ).toBeDefined();
    expect(screen.queryByText("You're all caught up")).toBeNull();
  });

  it("shows unavailable instead of caught up when cloud bootstrap fails", async () => {
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().setConnectionState("unavailable");
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);

    renderRouter(router);

    const status = await screen.findByTestId("notifications-feed-status");
    expect(status.textContent).toContain("Cloud notifications unavailable");
    expect(status.textContent).toContain("We’ll keep trying to reconnect.");
    expect(status.getAttribute("data-tone")).toBe("degraded");
    expect(status.className).toContain("bg-warning/10");
    expect(
      screen.queryByTestId("notifications-feed-status-spinner"),
    ).toBeNull();
    expect(screen.queryByText("You're all caught up")).toBeNull();
  });

  it("shows reconnecting instead of caught up when an empty cloud snapshot becomes stale", async () => {
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 1,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);

    renderRouter(router);

    const status = await screen.findByTestId("notifications-feed-status");
    expect(status.textContent).toContain("Reconnecting to cloud notifications");
    expect(status.textContent).toContain(
      "Showing notifications already on this device until it’s back.",
    );
    expect(status.getAttribute("data-tone")).toBe("degraded");
    expect(status.className).toContain("bg-warning/10");
    expect(
      screen.getByTestId("notifications-feed-status-spinner"),
    ).toBeDefined();
    expect(screen.queryByText("You're all caught up")).toBeNull();
  });

  it("shows reconnecting, not unavailable, over the rows a reconnect kept", async () => {
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-cloud", null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 1,
    });
    useCloudNotificationsStore.getState().retainRowsForNewSession();
    useCloudNotificationsStore.getState().setConnectionState("connecting");
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);

    renderRouter(router);

    expect(await screen.findByTestId("notification-entry")).toBeDefined();
    const status = screen.getByTestId("notifications-feed-status");
    expect(status.textContent).toContain("Reconnecting to cloud notifications");
    expect(status.textContent).not.toContain("unavailable");
  });

  it("shows loading, not reconnecting, while a new session connects over an empty list", async () => {
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 1,
    });
    useCloudNotificationsStore.getState().retainRowsForNewSession();
    useCloudNotificationsStore.getState().setConnectionState("connecting");
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);

    renderRouter(router);

    const status = await screen.findByTestId("notifications-feed-status");
    expect(status.textContent).toContain("Loading notifications");
  });

  it("shows unavailable while the relay is reconnecting with nothing to show", async () => {
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);

    renderRouter(router);

    const status = await screen.findByTestId("notifications-feed-status");
    expect(status.textContent).toContain("Cloud notifications unavailable");
    expect(screen.queryByTestId("notification-entry")).toBeNull();
  });

  it("keeps the last cloud snapshot visible while showing reconnecting", async () => {
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-cloud", null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 1,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);

    renderRouter(router);

    expect(await screen.findByTestId("notification-entry")).toBeDefined();
    const status = screen.getByTestId("notifications-feed-status");
    expect(status.textContent).toContain("Reconnecting to cloud notifications");
    expect(status.getAttribute("data-tone")).toBe("degraded");
    expect(status.className).toContain("bg-warning/10");
  });

  it("shows caught up only after an authoritative empty cloud snapshot", async () => {
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 1,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);

    renderRouter(router);

    const empty = await screen.findByTestId("notifications-empty");
    expect(empty.textContent).toContain("You're all caught up");
    expect(screen.queryByTestId("notifications-feed-status")).toBeNull();
  });

  it("keeps a carried invitation, mention and reply once across local clear and reconnect", async () => {
    notificationFeedMode.value = "cloud";
    bindHostClient();
    const initialSettings = useSettingsStore.getState().notificationNotify;
    useSettingsStore.setState({
      notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, info: true },
    });
    const invite = collabInviteRow({
      entryId: "carried",
      epicId: "epic-1",
      readAt: null,
    });
    const reply = commentEntry({
      id: "reply",
      epicId: "epic-1",
      artifactId: "art",
      threadId: "thread",
      updatedAt: 40,
    });
    const mention: HostNotificationsCloudFeedRowV113 = {
      ...reply,
      entryId: "mention",
      coalesceKey: "collab:comment:threadCreated:thread",
      entry: {
        id: "collab:comment:threadCreated:thread",
        updatedAt: 30,
        readAt: null,
        sourceRef: null,
        epicId: "epic-1",
        chatId: null,
        severity: "info",
        outcome: "completed",
        kind: "collab.thread.created",
        payload: {
          kind: "collab_thread_created",
          actorName: "Bob",
          epicId: "epic-1",
          artifactId: "art",
          threadId: "thread",
          artifactType: "ticket",
        },
      },
    };
    let local = [hostDone("local", 10, null)];
    let cloudRows: HostNotificationsCloudFeedRowV113[] = [invite];
    let version = 1;
    const receiveCloud = (): void => {
      const unread = cloudRows.filter((row) => row.entry.readAt === null);
      useCloudNotificationsStore.getState().applySnapshot({
        rows: cloudRows,
        version,
        summary: {
          totalCount: cloudRows.length,
          unreadCount: unread.length,
          attentionCount: unread.filter(
            (row) => row.entry.severity === "needs_action",
          ).length,
        },
      });
    };
    const receiveHost = (): void => {
      applyHostSnapshot(local, {
        unreadCount: local.length,
        attentionCount: 0,
      });
    };
    hostRequestMock.mockImplementation(async (method, params) => {
      if (
        method === "host.notifications.cloudFeed.markRead" &&
        isRecord(params)
      ) {
        cloudRows = cloudRows.map((row) =>
          row.entryId === params.entryId
            ? { ...row, entry: { ...row.entry, readAt: 50 } }
            : row,
        );
        version += 1;
        return { status: "applied", version };
      }
      if (
        method === "host.notifications.clearAll" &&
        isRecord(params) &&
        params.home === "local"
      ) {
        const cutoff = params.beforeUpdatedAt;
        if (typeof cutoff === "number")
          local = local.filter((row) => row.updatedAt > cutoff);
        return { ok: true };
      }
      return defaultHostRequest(method);
    });
    try {
      receiveHost();
      receiveCloud();
      const queryClient = createTestQueryClient();
      const { result } = renderHook(
        () => ({
          actions: useMergedNotificationsActions(),
          rows: useMergedNotificationRows(),
          count: useMergedNotificationUnreadCount(),
          bell: useNotificationBellState(),
        }),
        {
          wrapper: ({ children }) => (
            <QueryClientProvider client={queryClient}>
              {children}
            </QueryClientProvider>
          ),
        },
      );
      expect(result.current.count).toBe(2);
      cloudRows = [reply, mention, invite];
      version += 1;
      act(receiveCloud);
      expect(result.current.count).toBe(4);
      expect(result.current.bell).toEqual({ kind: "attention", count: 1 });
      const captured: TargetCapture = {
        epicId: null,
        tabId: null,
        focusArtifactId: null,
        focusThreadId: null,
      };
      const { router } = buildRouterWithCapture(captured, () => undefined);
      renderRouter(router);
      const carried = (await screen.findAllByTestId("notification-entry")).find(
        (row) => row.dataset.notificationId === "cloud:carried",
      );
      if (!carried) throw new Error("missing carried invitation");
      fireEvent.click(activateButtonFor(carried));
      await waitFor(() =>
        expect(hostRequestMock).toHaveBeenCalledWith(
          "host.notifications.cloudFeed.markRead",
          { entryId: "carried" },
        ),
      );
      expect(result.current.count).toBe(3);
      expect(result.current.bell).toEqual({ kind: "quietDot" });
      // A replacement cloud session has the painted rows but no observed
      // version yet. Only the available host partition can be cleared.
      act(() =>
        useCloudNotificationsStore.getState().retainRowsForNewSession(),
      );
      act(() => result.current.actions.clearAll());
      await waitFor(() => {
        expect(hostRequestMock).toHaveBeenCalledWith(
          "host.notifications.clearAll",
          { home: "local", ...clearAllCallParams() },
        );
        expect(
          useHostNotificationsStore.getState().byId["local"],
        ).toBeUndefined();
      });
      expect(
        hostRequestMock.mock.calls.some(
          ([method]) => method === "host.notifications.cloudFeed.clearAll",
        ),
      ).toBe(false);
      act(() => {
        receiveHost();
        receiveCloud();
      });
      expect(result.current.rows.map((row) => [row.feedId, row.title])).toEqual(
        [
          [cloudNotificationFeedId("reply"), "Roadmap"],
          [cloudNotificationFeedId("mention"), "Roadmap"],
          [cloudNotificationFeedId("carried"), "Roadmap"],
        ],
      );
      expect(result.current.count).toBe(2);
      expect(result.current.bell).toEqual({ kind: "quietDot" });
    } finally {
      useSettingsStore.setState({ notificationNotify: initialSettings });
    }
  });

  it("routes a cloud row through its activation button to the owning chat", async () => {
    notificationFeedMode.value = "cloud";
    bindHostClient();
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-cloud", null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 1,
    });
    const onNavigate = vi.fn();
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, onNavigate);
    renderRouter(router);

    const row = await screen.findByTestId("notification-entry");
    expect(row.dataset.notificationId).toBe("cloud:entry-cloud");
    const activationButton = activateButtonFor(row);
    expect(activationButton.disabled).toBe(false);
    fireEvent.click(activationButton);

    await waitFor(() => {
      expect(captured.epicId).toBe("epic-cloud");
      expect(onNavigate).toHaveBeenCalledTimes(1);
    });
    expect(hostRequestMock).toHaveBeenCalledWith(
      "host.notifications.cloudFeed.markRead",
      { entryId: "entry-cloud" },
    );
  });

  it("keeps an approval actionable when its cloud-offline origin has a READY live session in this client", async () => {
    // The registry says `offline` (stale lastSeenAt - not even a fuse
    // window), but THIS client holds a ready E2E session to the origin:
    // firsthand proof the route works, which `isConfirmedTransportRefusal`
    // lets outrank the cloud verdict everywhere else (`useHostReachability`,
    // `dialableHostEndpoint` - the exact gate activation dials through).
    // Reading the raw verdict here instead removed the activation button
    // from a route that works.
    notificationFeedMode.value = "cloud";
    bindHostClient();
    const origin = offlineRemoteOrigin(
      "remote-origin-live",
      STALE_ORIGIN_LAST_SEEN,
    );
    bindOriginDirectory(origin);
    readySessionHosts.value.add(origin.hostId);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudApproval("entry-approval-live", origin.hostId)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      version: 1,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const row = await screen.findByTestId("notification-entry");
    expect(row.dataset.notificationOriginState).toBe("available");
    expect(
      within(row).queryByText("The originating host is unavailable."),
    ).toBeNull();
    // The primary control is the navigable body button, not a dead div.
    expect(
      within(row).getByRole("button", { name: /Deploy checkout fix/ }),
    ).toBe(activateButtonFor(row));
    expect(activateButtonFor(row).disabled).toBe(false);
  });

  it("still refuses the same cloud-offline origin when NO ready session exists", async () => {
    // The counterpart leg: absent firsthand session evidence (and past the
    // relay-fuse window), the confirmed `offline` refusal still disables the
    // action - guards against the override making every origin look alive.
    notificationFeedMode.value = "cloud";
    bindHostClient();
    const origin = offlineRemoteOrigin(
      "remote-origin-dead",
      STALE_ORIGIN_LAST_SEEN,
    );
    bindOriginDirectory(origin);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudApproval("entry-approval-dead", origin.hostId)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      version: 1,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const row = await screen.findByTestId("notification-entry");
    expect(row.dataset.notificationOriginState).toBe("unavailable");
    // A refused origin renders no navigable body button - the body is inert.
    expect(
      within(row).queryByRole("button", { name: /Deploy checkout fix/ }),
    ).toBeNull();
    expect(
      within(row).getByText("The originating host is unavailable."),
    ).not.toBeNull();
  });

  it("keeps a fuse-window offline origin actionable (the recovery dial the activation path would attempt)", async () => {
    // Inside the relay-fuse window `isConfirmedTransportRefusal` permits the
    // recovery dial, so `dialableHostEndpoint` routes the activation; a row
    // that greyed itself out from the raw verdict refused an action the
    // transport would have attempted (and which fails recoverably if the
    // host really is dead).
    notificationFeedMode.value = "cloud";
    bindHostClient();
    const recentLastSeen = new Date(Date.now() - 60_000).toISOString();
    const origin = offlineRemoteOrigin("remote-origin-fuse", recentLastSeen);
    bindOriginDirectory(origin);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudApproval("entry-approval-fuse", origin.hostId)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      version: 1,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const row = await screen.findByTestId("notification-entry");
    expect(row.dataset.notificationOriginState).toBe("available");
    expect(
      within(row).queryByText("The originating host is unavailable."),
    ).toBeNull();
    expect(
      within(row).getByRole("button", { name: /Deploy checkout fix/ }),
    ).toBe(activateButtonFor(row));
    expect(activateButtonFor(row).disabled).toBe(false);
  });

  it("shows and opens the exact renderer-local terminal failure in cloud mode", async () => {
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 1,
    });
    useAppLocalNotificationsStore.getState().activateIdentity("user-popover");
    const canvasStore = useEpicCanvasStore.getState();
    const tabId = canvasStore.openEpicTab("epic-terminal", "Terminal epic");
    canvasStore.openTileInTab(tabId, {
      id: "terminal-build",
      instanceId: "terminal-build-instance",
      type: "terminal",
      name: "Build terminal",
      titleSource: "manual",
      hostId: mockLocalHostEntry.hostId,
      cwd: "/repo",
    });
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined || canvas.activePaneId === null) {
      throw new Error("expected terminal canvas");
    }
    emitTerminalCrashedNotification({
      instanceId: "terminal-build-instance",
      hostId: mockLocalHostEntry.hostId,
      terminalName: "Build terminal",
      target: {
        kind: "terminal",
        epicId: "epic-terminal",
        terminalId: "terminal-build",
        tabId,
        paneId: canvas.activePaneId,
        tileInstanceId: "terminal-build-instance",
      },
      cause: "exit",
    });
    const onNavigate = vi.fn();
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, onNavigate);
    renderRouter(router);

    expect(
      await screen.findByText("Build terminal exited unexpectedly."),
    ).toBeDefined();
    const row = screen.getByTestId("notification-entry");
    expect(row.dataset.notificationId).toMatch(/^app-local:terminal\.crashed:/);
    expect(row.querySelector(".lucide-square-terminal")).not.toBeNull();
    expect(row.querySelector(".lucide-message-square-x")).toBeNull();
    fireEvent.click(activateButtonFor(row));

    await waitFor(() => {
      expect(captured).toMatchObject({ epicId: "epic-terminal", tabId });
      expect(onNavigate).toHaveBeenCalledTimes(1);
      expect(useAppLocalNotificationsStore.getState().unreadCount).toBe(0);
    });
  });

  it("clears renderer-local failures while the cloud feed is reconnecting", async () => {
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 1,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    seedUnreadAppLocal("terminal-reconnecting");
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const markAll = await screen.findByTestId<HTMLButtonElement>(
      "notifications-mark-all-read",
    );
    expect(markAll.disabled).toBe(false);
    // Live for the same reason mark-all is: the renderer-local lane is client
    // state, so clearing it needs no relay. This assertion read `true` while
    // clear-all was a cloud-only call under an all-lanes confirmation.
    expect(
      screen.getByTestId<HTMLButtonElement>("notifications-clear-all").disabled,
    ).toBe(false);
    fireEvent.click(markAll);

    await waitFor(() => {
      expect(useAppLocalNotificationsStore.getState().unreadCount).toBe(0);
    });
    expect(hostRequestMock).not.toHaveBeenCalledWith(
      "host.notifications.cloudFeed.markAllRead",
      expect.anything(),
    );
  });

  it("leaves Mark all read disabled when the host's only unread rows are retired kinds", async () => {
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 1,
    });
    const retired: ReadonlyArray<HostNotificationFeedEntry> = [
      {
        id: "held-sandbox-notice",
        updatedAt: 10,
        readAt: null,
        kind: "sandbox.notice",
        sourceRef: "held-sandbox-notice",
        severity: "info",
        outcome: "completed",
        epicId: null,
        chatId: null,
        payload: {
          kind: "sandbox_notice",
          sandboxId: "sbx-1",
          sandboxName: "build box",
          notice: { kind: "resting_destroyed" },
        },
      },
      {
        id: "held-apply-failed",
        updatedAt: 11,
        readAt: null,
        kind: "environment.apply.failed",
        sourceRef: "held-apply-failed",
        severity: "info",
        outcome: "errored",
        epicId: null,
        chatId: null,
        payload: {
          kind: "environment_apply_failed",
          environmentId: "env-1",
          hostId: "host-1",
          hostName: "dev-box",
          itemKey: "settings",
          reason: "settings_not_applied",
        },
      },
    ];
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: { entries: retired, nextCursor: null },
      summary: { unreadCount: 2, attentionCount: 0 },
    });
    const { router } = buildRouterWithCapture(
      { epicId: null, tabId: null, focusArtifactId: null, focusThreadId: null },
      () => undefined,
    );
    renderRouter(router);

    const markAll = await screen.findByTestId<HTMLButtonElement>(
      "notifications-mark-all-read",
    );
    expect(markAll.disabled).toBe(true);
  });

  it("does not render a trailing tick for an already-read cloud row", async () => {
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-cloud-read", 100)],
      summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
      version: 1,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const row = await screen.findByTestId("notification-entry");
    expect(row.dataset.notificationRead).toBe("true");
    expect(within(row).queryByRole("button", { name: "Mark read" })).toBeNull();
    expect(within(row).queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(within(row).queryByRole("button", { name: "Clear" })).toBeNull();
  });

  it("does not render a row-level Clear action for an unread cloud row", async () => {
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-cloud-unread", null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 1,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const row = await screen.findByTestId("notification-entry");
    expect(row.dataset.notificationRead).toBe("false");
    expect(within(row).queryByRole("button", { name: "Clear" })).toBeNull();
    expect(
      within(row).getByRole("button", { name: "Mark read" }),
    ).not.toBeNull();
  });

  it("requires confirmation before clearing the cloud feed", async () => {
    notificationFeedMode.value = "cloud";
    bindHostClient();
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-cloud", null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 1,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    fireEvent.click(await screen.findByTestId("notifications-clear-all"));
    expect(screen.getByTestId("confirm-destructive-dialog")).toBeDefined();
    expect(hostRequestMock).not.toHaveBeenCalledWith(
      "host.notifications.cloudFeed.clearAll",
      expect.anything(),
    );

    fireEvent.click(screen.getByTestId("confirm-cancel"));
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    expect(hostRequestMock).not.toHaveBeenCalledWith(
      "host.notifications.cloudFeed.clearAll",
      expect.anything(),
    );

    fireEvent.click(screen.getByTestId("notifications-clear-all"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.clearAll",
        { observedVersion: 1 },
      );
    });
  });

  it("asks the notification host to redial when a failed page is retried", async () => {
    bindHostClient();
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: {
        entries: [hostDone("entry-local", 100, null)],
        nextCursor: {
          kind: "chronological",
          updatedAt: 100,
          id: "entry-local",
        },
      },
      summary: { unreadCount: 1, attentionCount: 0 },
    });
    hostRequestMock.mockImplementation((method: string) =>
      method === "host.notifications.list"
        ? Promise.reject(new Error("host unreachable"))
        : defaultHostRequest(method),
    );
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    fireEvent.click(await screen.findByTestId("notifications-load-older"));
    fireEvent.click(
      await screen.findByTestId("notifications-load-older-retry"),
    );

    expect(redialRemoteSessionsFor).toHaveBeenCalledWith(
      mockLocalHostEntry.hostId,
      "user-retry",
    );
  });

  it("clears every lane the mixed feed renders, not just the cloud one", async () => {
    // The confirmation covers the whole feed, including rows outside the
    // current filter and page. All four mixed-feed lanes must be cleared.
    notificationFeedMode.value = "cloud";
    bindHostClient();
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-cloud", null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 4,
    });
    applyHostSnapshot([hostDone("entry-local", 100, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    seedUnreadAppLocal("terminal-mixed-clear");
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    fireEvent.click(await screen.findByTestId("notifications-clear-all"));
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.clearAll",
        { observedVersion: 4 },
      );
    });
    // The host plane is a separate origin store; `cloudFeed.clearAll` cannot
    // reach its `home: local` partition.
    await waitFor(() => {
      expect(
        hostBeforeUpdatedAtCallParams("host.notifications.clearAll")
          .beforeUpdatedAt,
      ).toBeTypeOf("number");
    });
    // The partitioned clear must also CLAIM its floor. In mixed mode the frame
    // carries `home: local`, and an `@1.0` peer would strip that and answer a
    // whole-origin delete - so the floor riding is part of this case's claim,
    // not incidental. Asserting it here is also what keeps the fixture's
    // recorder live rather than a stub nothing reads.
    // Every `clearAll` THIS case dispatched carried the floor - joined to this
    // case's dispatches rather than read off the recorder alone. The first
    // version filtered the recorder with no such join, and because the recorder
    // was a hoisted array with no per-case reset, the preceding cloud-confirm
    // case's record satisfied it: an assertion that could pass while this case
    // dispatched nothing FLOORED. (Dispatching nothing at all was never what
    // this catches - the `hostBeforeUpdatedAtCallParams` wait above throws on
    // zero clearAll calls before execution ever reaches here.)
    //
    // The join is by CARDINALITY, not identity - sound here rather than merely
    // convenient. The floored stub forwards to `hostRequestMock`, so EVERY
    // clearAll dispatch lands in `mock.calls` while only floored ones land in
    // the recorder. Building the expected array from the DISPATCHES therefore
    // asserts two things at once: that no clearAll went out unfloored, and that
    // each record is the whole floor. It does NOT claim a particular record
    // belongs to a particular call; if identity is ever needed, record
    // `{ method, params, requirement }` tuples from both stub methods instead.
    //
    // The record is matched COMPLETE, never on `minor` alone - `minor === 1`
    // is equally true of `@2.1`, which is a different major and not this floor.
    //
    // The count is deliberately not pinned, and the reason is measured rather
    // than suspected. An earlier version of this assertion was shaped around
    // having seen two dispatches; instrumenting the assertion to print what it
    // actually sees gave 2 whole-file pre-fix, 1 for the case in isolation, and
    // 1 whole-file post-fix. So this gesture dispatches ONCE, and the second
    // record belonged to the preceding cloud-confirmation case. The residue did
    // not only make the old assertion borrowable - it supplied the number that
    // argued for loosening it.
    const clearAllDispatches = hostRequestMock.mock.calls.filter(
      (entry) => entry[0] === "host.notifications.clearAll",
    );
    const clearAllFloors = floorsRequested.calls.filter(
      (call) => call.method === "host.notifications.clearAll",
    );
    // Belt-and-braces only: the wait above has already established that a
    // clearAll went out, so this cannot be the thing that catches a silent
    // case. It is kept so the comparison below can never be satisfied by two
    // empty arrays should that wait ever move or soften.
    expect(clearAllDispatches.length).toBeGreaterThan(0);
    expect(clearAllFloors).toEqual(
      clearAllDispatches.map(() => ({
        method: "host.notifications.clearAll",
        version: { major: 1, minor: 1 },
      })),
    );
    expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(0);
  });

  it("says which rows survive Clear all while the cloud feed is disconnected", async () => {
    // The button stays live here ON PURPOSE - the host, app-local and
    // collaboration lanes are all still clearable - but the cloud leg cannot
    // run, and an `unavailable` response is neither queued nor retried. The
    // unconditional copy promised that everything visible would be
    // permanently cleared while the cloud rows stayed on screen.
    notificationFeedMode.value = "cloud";
    bindHostClient();
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-cloud-stranded", null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 7,
    });
    // Newer than every cloud row (200), so the cloud copy cannot hold it and
    // the host lane lists it.
    applyHostSnapshot([hostDone("entry-local", 300, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    useCloudNotificationsStore.getState().setConnectionState("unavailable");
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    fireEvent.click(await screen.findByTestId("notifications-clear-all"));

    expect(
      screen.getByText(
        "This permanently clears every notification except the cloud ones, which stay in the list. Clear all again once the cloud feed is connected and has loaded to remove them. Cleared notifications can include filtered and older items.",
      ),
    ).toBeDefined();
  });

  it("says the cloud rows a reconnect kept survive Clear all until a snapshot arrives", async () => {
    // Without a snapshot the cloud leg has no version to name and sends
    // nothing, whatever the connection says, and nothing queues it for later.
    notificationFeedMode.value = "cloud";
    bindHostClient();
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-cloud-kept", null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 7,
    });
    useCloudNotificationsStore.getState().retainRowsForNewSession();
    useCloudNotificationsStore.getState().setConnectionState("connected");
    applyHostSnapshot([hostDone("entry-local", 100, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    fireEvent.click(await screen.findByTestId("notifications-clear-all"));

    expect(
      screen.getByText(
        "This permanently clears every notification except the cloud ones, which stay in the list. Clear all again once the cloud feed is connected and has loaded to remove them. Cleared notifications can include filtered and older items.",
      ),
    ).toBeDefined();
  });

  it("keeps the unqualified Clear all promise when the cloud feed is reachable", async () => {
    // The vacuity guard: copy that always warned would pass the case above
    // while telling every ordinary user their cloud rows will not be cleared.
    notificationFeedMode.value = "cloud";
    bindHostClient();
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-cloud-ok", null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 8,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    fireEvent.click(await screen.findByTestId("notifications-clear-all"));

    expect(
      screen.getByText(
        "This permanently clears notifications from the whole feed, including filtered and older notifications.",
      ),
    ).toBeDefined();
  });

  it("says a team's waiting review count stays through Clear all when it is on screen", async () => {
    notificationFeedMode.value = "cloud";
    bindHostClient();
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [
        cloudDone("entry-cloud-ok", null),
        cloudReviewPending("review-pending"),
      ],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 1 },
      version: 8,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    fireEvent.click(await screen.findByTestId("notifications-clear-all"));

    expect(
      screen.getByText(
        "This permanently clears notifications from the whole feed, including filtered and older notifications. Messages waiting for your team's review stay until they're reviewed.",
      ),
    ).toBeDefined();
  });

  describe("Clear all against a team's waiting review count", () => {
    async function renderCloudPopover(): Promise<void> {
      notificationFeedMode.value = "cloud";
      bindHostClient();
      const captured: TargetCapture = {
        epicId: null,
        tabId: null,
        focusArtifactId: null,
        focusThreadId: null,
      };
      const { router } = buildRouterWithCapture(captured, () => undefined);
      renderRouter(router);
      await screen.findByTestId("notifications-clear-all");
    }

    function clearAllDisabled(): boolean {
      return screen.getByTestId<HTMLButtonElement>("notifications-clear-all")
        .disabled;
    }

    it("is disabled when the notice is all that is on a cloud feed", async () => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudReviewPending("review-pending")],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 8,
      });

      await renderCloudPopover();

      expect(clearAllDisabled()).toBe(true);
    });

    it("is enabled when an ordinary row is on screen beside the notice", async () => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          cloudDone("entry-cloud-ok", null),
          cloudReviewPending("review-pending"),
        ],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 1 },
        version: 8,
      });

      await renderCloudPopover();

      expect(clearAllDisabled()).toBe(false);
    });

    it("dismisses a confirmation opened under another account, and clears nothing of the new account's feed", async () => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDone("entry-account-a", null)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 8,
      });
      await renderCloudPopover();
      fireEvent.click(screen.getByTestId("notifications-clear-all"));
      expect(screen.getByText("Clear all notifications?")).toBeDefined();

      act(() => {
        useAuthStore
          .getState()
          .setSignedIn(
            { userId: "user-b", userName: "B", email: "b@example.com" },
            { userId: "user-b", username: "B" },
            [],
          );
        useCloudNotificationsStore.getState().reset();
        useCloudNotificationsStore.setState({ accountId: "user-b" });
      });
      act(() => {
        useCloudNotificationsStore.getState().applySnapshot({
          rows: [cloudDone("entry-account-b", null)],
          summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
          version: 3,
        });
      });

      expect(screen.queryByText("Clear all notifications?")).toBeNull();
      expect(screen.queryByTestId("confirm-action")).toBeNull();
      expect(
        hostRequestMock.mock.calls.filter((call) =>
          String(call[0]).includes("clearAll"),
        ),
      ).toEqual([]);
      expect(Object.keys(useCloudNotificationsStore.getState().rows)).toEqual([
        cloudNotificationFeedId("entry-account-b"),
      ]);
    });
  });

  it("names retained host rows that Clear all cannot reach", async () => {
    // A cloud lane that delivers hides the host's rows, so the host lists
    // them here; the app-local row is what keeps Clear all live once the
    // host is gone.
    bindHostClient();
    applyHostSnapshot([hostDone("entry-retained-host", 100, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    seedUnreadAppLocal("local-beside-retained");
    simulateHostDisconnect();
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    fireEvent.click(await screen.findByTestId("notifications-clear-all"));

    expect(
      screen.getByText(
        "This permanently clears every notification except notifications " +
          "retained from an unavailable host. Those stay in the list. Cleared notifications can include filtered and older items.",
      ),
    ).toBeDefined();
  });

  it("names both the cloud rows and the retained host rows Clear all cannot reach while neither lane serves", async () => {
    notificationFeedMode.value = "cloud";
    bindHostClient();
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-cloud-stranded", null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 9,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    // Newer than every cloud row (200), so the host lane lists it.
    applyHostSnapshot([hostDone("entry-retained-host", 300, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    seedUnreadAppLocal("local-beside-retained");
    simulateHostDisconnect();
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    fireEvent.click(await screen.findByTestId("notifications-clear-all"));

    expect(
      screen.getByText(
        "This permanently clears every notification except the cloud ones " +
          "and notifications retained from an unavailable host. Those stay " +
          "in the list. Cleared notifications can include filtered and older items.",
      ),
    ).toBeDefined();
  });

  it("uses the same clear-notifications action for the local host feed", async () => {
    bindHostClient();
    applyHostSnapshot([hostDone("entry-local", 100, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const clearAll = await screen.findByRole("button", {
      name: "Clear all…",
    });
    expect((clearAll as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(clearAll);
    expect(screen.getByText("Clear all notifications?")).toBeDefined();
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(clearAllCallParams().beforeUpdatedAt).toBeTypeOf("number");
    });
  });

  it("renders a relative timestamp on every notification row", async () => {
    const twoMinutesAgo = Date.now() - 150_000;
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);

    bindHostClient();
    notificationFeedMode.value = "cloud";
    const invite = collabInviteRow({
      entryId: "ts-row",
      epicId: "epic-alpha",
      readAt: null,
    });
    publishCloudRows([
      { ...invite, entry: { ...invite.entry, updatedAt: twoMinutesAgo } },
    ]);

    renderRouter(router);

    const timestamp = await screen.findByTestId("notification-timestamp");
    expect(timestamp.textContent).toBe("2m ago");
  });

  it("uses the folder glyph for a failed workspace operation", async () => {
    applyHostSnapshot(
      [
        {
          id: "workspace.operation.failed:event-1",
          updatedAt: 100,
          readAt: null,
          kind: "workspace.operation.failed",
          sourceRef: "event-1",
          severity: "failure",
          outcome: "errored",
          epicId: "epic-1",
          chatId: "chat-1",
          payload: {
            kind: "workspace_operation_failed",
            epicId: "epic-1",
            chatId: "chat-1",
            chatTitle: "Agent",
            taskTitle: TASK_TITLE,
            operation: "provision",
            title: "Worktree creation failed",
            message: "Worktree creation failed.",
            outcome: "errored",
          },
        },
      ],
      { unreadCount: 1, attentionCount: 1 },
    );
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const rows = await screen.findAllByTestId("notification-entry");
    const creationFailureRow = rows.find(
      (row) =>
        row.dataset.notificationId ===
        "host:workspace.operation.failed:event-1",
    );
    expect(
      creationFailureRow?.querySelector(".lucide-folder-x"),
    ).not.toBeNull();
    expect(
      creationFailureRow?.querySelector(".lucide-message-square-x"),
    ).toBeNull();
  });

  it("renders Attention before Recent and omits Attention when empty", async () => {
    applyHostSnapshot(
      [hostPrompt("prompt", 100, null), hostDone("done", 90, null)],
      {
        unreadCount: 2,
        attentionCount: 1,
      },
    );
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const shell = await screen.findByTestId("notifications-popover");
    const text = shell.textContent || "";
    expect(text.indexOf("Needs attention")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("Recent activity")).toBeGreaterThan(
      text.indexOf("Needs attention"),
    );
    expect(
      notificationIds(screen.getAllByTestId("notification-entry")),
    ).toEqual(["host:prompt", "host:done"]);

    act(() => {
      applyHostSnapshot([hostDone("done", 90, null)], {
        unreadCount: 1,
        attentionCount: 0,
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("Needs attention")).toBeNull();
    });
    expect(screen.getByText("Recent activity")).not.toBeNull();
    expect(
      notificationIds(screen.getAllByTestId("notification-entry")),
    ).toEqual(["host:done"]);
  });

  it("uses flat non-card row classes with hover/focus-visible row tint", async () => {
    applyHostSnapshot([hostDone("done", 10, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const row = await screen.findByTestId("notification-entry");
    expect(row.className).not.toContain("rounded-2xl");
    expect(row.className).not.toMatch(/bg-accent\/55|bg-muted\/35/);
    expect(row.className.split(/\s+/)).toEqual(
      expect.arrayContaining([
        // Foreground-alpha, not `bg-muted/70`: these rows render on the
        // notifications popover, whose surface IS `--muted`'s value in every
        // preset dark theme, so a muted tint left the hover/focus states
        // invisible there.
        "hover:bg-foreground/6",
        "has-[:focus-visible]:bg-foreground/6",
        "py-2.5",
        "pl-6",
        "pr-4",
      ]),
    );
    // Unread rows prepend an absolute rail span; the glyph holder is the
    // permanent size-6 box, not necessarily the first child.
    const glyph = Array.from(row.querySelectorAll("span")).find((span) =>
      span.className.split(/\s+/).includes("size-6"),
    );
    expect(glyph?.className).toContain("size-6");
    expect(glyph?.className).not.toMatch(/bg-|rounded-2xl/);
  });

  it("renders non-navigable unread rows with one acknowledge control that disappears once read", async () => {
    useAppLocalNotificationsStore.getState().activateIdentity("user-a");
    useAppLocalNotificationsStore.getState().upsert({
      id: "local-1",
      updatedAt: 50,
      readAt: null,
      kind: "stream.transport.error",
      sourceRef: "local-1",
      payload: null,
      message: "Worktree failed",
      detail: null,
    });

    const onNavigate = vi.fn();
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, onNavigate);
    renderRouter(router);

    const row = await screen.findByTestId("notification-entry");
    expect(row.querySelector(".lucide-message-square-x")).not.toBeNull();
    expect(row.querySelector(".lucide-square-terminal")).toBeNull();
    const acknowledge = within(row).getByTestId("notification-acknowledge");
    expect(acknowledge.getAttribute("aria-label")).toBe("Mark read");
    expect(acknowledge.hasAttribute("disabled")).toBe(false);
    // The content column is a plain div, not a nested button. Unread rows
    // also render an absolute rail as the first child, so locate by flex-1.
    const contentColumn = Array.from(row.children).find(
      (child): child is HTMLElement =>
        child instanceof HTMLElement &&
        child.className.split(/\s+/).includes("flex-1"),
    );
    if (contentColumn === undefined) {
      throw new Error("missing content column");
    }
    expect(contentColumn.tagName.toLowerCase()).toBe("div");
    expect(within(row).getAllByRole("button")).toHaveLength(1);

    fireEvent.click(acknowledge);
    expect(onNavigate).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(
        useAppLocalNotificationsStore.getState().byId["local-1"].readAt,
      ).toBeTypeOf("number");
    });
    // Once read, the trailing acknowledge control is unmounted entirely
    // (no disabled dead CheckCheck button). Re-query the live row — a
    // lifecycle move out of Attention can remount the entry.
    await waitFor(() => {
      const live = screen
        .queryAllByTestId("notification-entry")
        .find((entry) => entry.dataset.notificationId === "app-local:local-1");
      if (live === undefined) {
        expect(screen.queryByTestId("notification-acknowledge")).toBeNull();
        return;
      }
      expect(within(live).queryByTestId("notification-acknowledge")).toBeNull();
      expect(within(live).queryAllByRole("button")).toHaveLength(0);
    });
  });

  it("does not render a trailing acknowledge control on already-read non-navigable rows", async () => {
    useAppLocalNotificationsStore.getState().activateIdentity("user-a");
    useAppLocalNotificationsStore.getState().upsert({
      id: "local-read",
      updatedAt: 50,
      readAt: 40,
      kind: "stream.transport.error",
      sourceRef: "local-read",
      payload: null,
      message: "Worktree failed",
      detail: null,
    });

    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const row = await screen.findByTestId("notification-entry");
    expect(row.dataset.notificationRead).toBe("true");
    expect(within(row).queryByTestId("notification-acknowledge")).toBeNull();
    expect(within(row).queryByTestId("notification-mark-read")).toBeNull();
    expect(within(row).queryAllByRole("button")).toHaveLength(0);
  });

  it("renders navigable unread rows with one primary button and sibling mark-read, never nested buttons", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    publishCloudRows([
      commentEntry({
        id: "route-1",
        updatedAt: 1,
        epicId: "epic-xyz",
        artifactId: "art-7",
        threadId: "thread-9",
      }),
    ]);

    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const row = await screen.findByTestId("notification-entry");
    const buttons = within(row).getAllByRole("button");
    expect(buttons).toHaveLength(2);
    expect(within(row).getByTestId("notification-mark-read")).not.toBeNull();
    for (const button of buttons) {
      expect(button.querySelector("button")).toBeNull();
    }

    fireEvent.click(within(row).getByTestId("notification-mark-read"));
    await waitFor(() => {
      expect(
        useCloudNotificationsStore.getState().rows["cloud:route-1"]?.entry
          .readAt,
      ).toBeTypeOf("number");
    });
    expect(within(row).queryByTestId("notification-mark-read")).toBeNull();
    expect(within(row).getAllByRole("button")).toHaveLength(1);
  });

  it("filters both Attention and Recent through the Kind menu while keeping Mark all read enabled", async () => {
    applyHostSnapshot(
      [
        hostPrompt("prompt", 100, null),
        hostDone("done-unread", 90, null),
        hostDone("done-read", 80, 10),
      ],
      { unreadCount: 2, attentionCount: 1 },
    );
    bindHostClient();
    notificationFeedMode.value = "cloud";
    publishCloudRows([
      commentEntry({
        id: "collab",
        updatedAt: 60,
        epicId: "epic-1",
        artifactId: "art-1",
        threadId: "thread-1",
      }),
    ]);

    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    await screen.findByText("Needs attention");
    const before = notificationIds(screen.getAllByTestId("notification-entry"));
    expect(before[0]).toBe("host:prompt");

    // Radix DropdownMenuTrigger opens on pointerdown, not click.
    fireEvent.pointerDown(screen.getByTestId("notifications-filter-trigger"), {
      button: 0,
    });
    expect(await screen.findByText("Kind")).not.toBeNull();
    expect(
      screen.getByTestId("notifications-filter-kind-needs_action").textContent,
    ).toBe("Needs action");
    expect(
      screen.getByTestId("notifications-filter-kind-failure").textContent,
    ).toBe("Failure");
    expect(
      screen.getByTestId("notifications-filter-kind-done").textContent,
    ).toBe("Done");
    expect(
      screen.getByTestId("notifications-filter-kind-info").textContent,
    ).toBe("Info");
    expect(screen.getByText("Categories")).not.toBeNull();
    expect(
      screen.getByTestId("notifications-filter-category-task").textContent,
    ).toBe("Task activity");
    expect(
      screen.getByTestId("notifications-filter-category-collaboration")
        .textContent,
    ).toBe("Collaboration");
    expect(
      screen.getByTestId("notifications-filter-category-system").textContent,
    ).toBe("System issues");

    fireEvent.click(
      await screen.findByTestId("notifications-filter-unread-only"),
    );

    await waitFor(() => {
      const ids = notificationIds(screen.getAllByTestId("notification-entry"));
      expect(ids).toEqual(["host:prompt", "host:done-unread", "cloud:collab"]);
    });

    fireEvent.click(
      await screen.findByTestId("notifications-filter-kind-done"),
    );

    await waitFor(() => {
      const ids = notificationIds(screen.getAllByTestId("notification-entry"));
      expect(ids).toEqual(["host:prompt", "cloud:collab"]);
    });
    expect(screen.getByText("Needs attention")).not.toBeNull();

    // Unchecking Needs action hides the prompt from Needs attention as well,
    // without disabling Mark all read (which still acts on the whole feed).
    fireEvent.click(
      await screen.findByTestId("notifications-filter-kind-needs_action"),
    );

    await waitFor(() => {
      const ids = notificationIds(screen.getAllByTestId("notification-entry"));
      expect(ids).toEqual(["cloud:collab"]);
    });
    expect(screen.queryByText("Needs attention")).toBeNull();
    expect(
      screen.getByTestId<HTMLButtonElement>("notifications-mark-all-read")
        .disabled,
    ).toBe(false);
  });

  it("restores Recent rows from the filtered-empty Reset filters control", async () => {
    applyHostSnapshot([hostDone("done-read", 80, 10)], {
      unreadCount: 0,
      attentionCount: 0,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    expect(await screen.findByTestId("notification-entry")).not.toBeNull();

    fireEvent.pointerDown(screen.getByTestId("notifications-filter-trigger"), {
      button: 0,
    });
    fireEvent.click(
      await screen.findByTestId("notifications-filter-unread-only"),
    );

    expect(
      await screen.findByTestId("notifications-filter-empty"),
    ).not.toBeNull();
    fireEvent.click(screen.getByTestId("notifications-filter-reset"));

    await waitFor(() => {
      expect(screen.queryByTestId("notifications-filter-empty")).toBeNull();
      expect(screen.getByTestId("notification-entry")).not.toBeNull();
    });
    expect(useNotificationsPopoverStore.getState().unreadOnly).toBe(false);
  });

  describe("temporal separators by calendar group", () => {
    // Pinned to local noon: in the first minute of a real local day
    // `now - 60_000` lands yesterday and the Today separator is dropped.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 9, 15, 12, 0, 0));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("inserts temporal separators only when the calendar group changes", async () => {
      const now = Date.now();
      const today = now - 60_000;
      const yesterday = startOfLocalDay(now) - DAY_MS / 2;
      const earlier = startOfLocalDay(now) - 3 * DAY_MS;

      applyHostSnapshot(
        [
          hostDone("today", today, null),
          hostDone("yesterday", yesterday, null),
          hostDone("earlier", earlier, null),
        ],
        { unreadCount: 3, attentionCount: 0 },
      );

      const captured: TargetCapture = {
        epicId: null,
        tabId: null,
        focusArtifactId: null,
        focusThreadId: null,
      };
      const { router } = buildRouterWithCapture(captured, () => undefined);
      renderRouter(router);

      // The list's first commit is drawn from the clock's earlier real-time
      // sample, where every row is Earlier; Today exists once it re-samples.
      await screen.findByText("Today", {
        selector: '[data-testid="notification-temporal-separator"]',
      });
      const separators = screen.getAllByTestId(
        "notification-temporal-separator",
      );
      expect(separators.map((node) => node.textContent)).toEqual([
        "Today",
        "Yesterday",
        "Earlier",
      ]);

      // Desktop-pass subordination: micro/muted below the section header.
      for (const separator of separators) {
        expect(separator.className.split(/\s+/)).toContain(
          "text-muted-foreground",
        );
        expect(separator.className).toContain("text-micro");
        expect(separator.className).toContain("sticky");
        expect(separator.className).toContain("top-6");
        expect(separator.className).toContain("bg-popover");
        expect(separator.className).not.toContain("uppercase");
        expect(separator.className).not.toContain("font-semibold");
        expect(separator.className).not.toContain("text-overline");
      }
      const recentHeader = screen.getByText("Recent activity");
      expect(recentHeader.className).toContain("text-ui-sm");
      expect(recentHeader.className).toContain("font-semibold");
      expect(recentHeader.className).toContain("sticky");
      expect(recentHeader.className).toContain("top-0");
      expect(recentHeader.className).toContain("bg-popover");
    });
  });

  it("renders failed host outcomes and stalled rows as failure severity", async () => {
    const entries = [
      hostAgentEntry({
        id: "completed",
        kind: "agent.stopped",
        severity: "done",
        outcome: "completed",
        updatedAt: 10,
        readAt: null,
      }),
      hostAgentEntry({
        id: "failed",
        kind: "agent.stopped",
        severity: "failure",
        outcome: "errored",
        updatedAt: 20,
        readAt: null,
      }),
      hostAgentEntry({
        id: "stalled",
        kind: "agent.stalled",
        severity: "failure",
        outcome: "errored",
        updatedAt: 15,
        readAt: null,
      }),
    ];
    applyHostSnapshot(entries, { unreadCount: 3, attentionCount: 2 });

    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const rows = await screen.findAllByTestId("notification-entry");
    const failed = rows.find(
      (row) => row.dataset.notificationId === "host:failed",
    );
    const completed = rows.find(
      (row) => row.dataset.notificationId === "host:completed",
    );
    const stalled = rows.find(
      (row) => row.dataset.notificationId === "host:stalled",
    );

    expect(failed?.dataset.notificationSeverity).toBe("failure");
    expect(failed?.textContent).toContain(TASK_TITLE);
    expect(failed?.querySelector(".lucide-message-square-x")).not.toBeNull();
    expect(failed?.querySelector(".lucide-square-terminal")).toBeNull();
    expect(completed?.dataset.notificationSeverity).toBe("done");
    expect(completed?.textContent).toContain(TASK_TITLE);
    expect(stalled?.dataset.notificationSeverity).toBe("failure");
    expect(stalled?.textContent).toContain(TASK_TITLE);

    if (completed === undefined) throw new Error("missing completed row");
    const notificationTitle =
      within(completed).getByTestId("notification-title");
    expect(notificationTitle.className).toContain("truncate");
    expect(notificationTitle.className).toContain("font-semibold");
  });

  it("shows the full empty state when every source is empty", async () => {
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const empty = await screen.findByTestId("notifications-empty");
    expect(empty.textContent).toContain("You're all caught up");
    expect(screen.queryByText("Needs attention")).toBeNull();
    expect(screen.queryByText("Recent activity")).toBeNull();
  });

  it("navigates to /epics/$epicId/$tabId with focusArtifactId and focusThreadId on click", async () => {
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const onNavigate = vi.fn();
    const { router } = buildRouterWithCapture(captured, onNavigate);

    bindHostClient();
    notificationFeedMode.value = "cloud";
    publishCloudRows([
      commentEntry({
        id: "route-1",
        updatedAt: 1,
        epicId: "epic-xyz",
        artifactId: "art-7",
        threadId: "thread-9",
      }),
    ]);

    renderRouter(router);

    const entry = await screen.findByTestId("notification-entry");
    const trigger = entry.querySelector("button");
    if (trigger === null) throw new Error("button not found");

    await act(async () => {
      fireEvent.click(trigger);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(captured.epicId).toBe("epic-xyz");
    expect(captured.tabId).toEqual(expect.any(String));
    expect(captured.focusArtifactId).toBe("art-7");
    expect(captured.focusThreadId).toBe("thread-9");
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(
      useCloudNotificationsStore.getState().rows["cloud:route-1"]?.entry.readAt,
    ).toBeTypeOf("number");
  });

  it("activates the same target from Enter on a keyboard-focused row", async () => {
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const onNavigate = vi.fn();
    const { router } = buildRouterWithCapture(captured, onNavigate);

    bindHostClient();
    notificationFeedMode.value = "cloud";
    publishCloudRows([
      commentEntry({
        id: "route-key",
        updatedAt: 1,
        epicId: "epic-key",
        artifactId: "art-8",
        threadId: "thread-3",
      }),
    ]);

    renderRouter(router);

    // The row itself is the arrow-key focus target, so Enter on it must do
    // what clicking its body button does - not nothing.
    const entry = await screen.findByTestId("notification-entry");
    entry.focus();
    expect(document.activeElement).toBe(entry);

    await act(async () => {
      fireEvent.keyDown(entry, { key: "Enter" });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(captured.epicId).toBe("epic-key");
    expect(captured.focusArtifactId).toBe("art-8");
    expect(captured.focusThreadId).toBe("thread-3");
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("navigates a TUI completion row to its terminal agent", async () => {
    applyHostSnapshot(
      [
        {
          id: "agent.stopped:tui-1",
          updatedAt: 10,
          readAt: null,
          kind: "agent.stopped",
          sourceRef: "tui-1",
          severity: "done",
          outcome: "completed",
          epicId: "epic-tui",
          chatId: "tui-1",
          payload: {
            kind: "epic",
            epicId: "epic-tui",
            tuiAgentId: "tui-1",
            agentName: "Terminal agent",
            taskTitle: "TUI task",
            outcome: "completed",
          },
        },
      ],
      { unreadCount: 1, attentionCount: 0 },
    );
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const onNavigate = vi.fn();
    const { router } = buildRouterWithCapture(captured, onNavigate);
    renderRouter(router);

    const entry = await screen.findByTestId("notification-entry");
    const trigger = within(entry).getByRole<HTMLButtonElement>("button", {
      name: /TUI task/,
    });

    await act(async () => {
      fireEvent.click(trigger);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(captured.epicId).toBe("epic-tui");
    expect(captured.focusArtifactId).toBe("tui-1");
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("renders a TUI agent failure with the terminal glyph", async () => {
    applyHostSnapshot(
      [
        {
          id: "agent.failed:tui-1",
          updatedAt: 10,
          readAt: null,
          kind: "agent.stopped",
          sourceRef: "tui-1",
          severity: "failure",
          outcome: "errored",
          epicId: "epic-tui",
          chatId: "tui-1",
          payload: {
            kind: "epic",
            epicId: "epic-tui",
            tuiAgentId: "tui-1",
            agentName: "Terminal agent",
            taskTitle: "TUI task",
            outcome: "errored",
          },
        },
      ],
      { unreadCount: 1, attentionCount: 1 },
    );
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const entry = await screen.findByTestId("notification-entry");
    expect(entry.querySelector(".lucide-square-terminal")).not.toBeNull();
    expect(entry.querySelector(".lucide-message-square-x")).toBeNull();
  });

  it("marks every notification as read when Mark all read is clicked", async () => {
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);

    bindHostClient();
    notificationFeedMode.value = "cloud";
    publishCloudRows([
      commentEntry({
        id: "all-1",
        updatedAt: 1,
        epicId: "epic-1",
        artifactId: "art-1",
        threadId: "thread-1",
      }),
      commentEntry({
        id: "all-2",
        updatedAt: 1,
        epicId: "epic-2",
        artifactId: "art-2",
        threadId: "thread-2",
      }),
    ]);

    renderRouter(router);

    fireEvent.click(await screen.findByTestId("notifications-mark-all-read"));

    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.markAllRead",
        { observedVersion: 1 },
      );
      const rows = Object.values(useCloudNotificationsStore.getState().rows);
      expect(rows).toHaveLength(2);
      for (const row of rows) expect(row?.entry.readAt).toBeTypeOf("number");
    });
  });

  it("opens Notification settings from the header gear without an overflow menu", async () => {
    // The app is up past the readiness gate, where Settings opens as the modal.
    setSystemModalsAvailable(true);
    useSettingsSectionStore.getState().setSection(null);
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    let navigated = false;
    const { router } = buildRouterWithCapture(captured, () => {
      navigated = true;
    });

    renderRouter(router);

    expect(screen.queryByTestId("notifications-overflow-menu")).toBeNull();
    const settings = await screen.findByTestId("notifications-open-settings");
    expect(settings.tagName.toLowerCase()).toBe("button");
    fireEvent.click(settings);

    expect(navigated).toBe(true);
    expect(useSettingsSectionStore.getState().section).toBe("alerts");
    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({
        settingsOverlay: true,
      });
    });
  });

  it("closes the center on dispatch even when markRead never resolves", async () => {
    bindHostClient();
    // markRead is a background write after onResult("success"); the center
    // must close on route dispatch and never wait for this mutation.
    hostRequestMock.mockImplementation((method: string) => {
      if (method === "host.notifications.markRead") {
        return new Promise(() => undefined);
      }
      return defaultHostRequest(method);
    });

    applyHostSnapshot(
      [hostDone("row-a", 20, null), hostDone("row-b", 10, null)],
      { unreadCount: 2, attentionCount: 0 },
    );

    const onNavigate = vi.fn();
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, onNavigate);
    renderRouter(router);

    const rows = await screen.findAllByTestId("notification-entry");
    const rowA = rows.find(
      (row) => row.dataset.notificationId === "host:row-a",
    );
    const rowB = rows.find(
      (row) => row.dataset.notificationId === "host:row-b",
    );
    if (rowA === undefined || rowB === undefined) {
      throw new Error("expected both host rows");
    }

    act(() => {
      fireEvent.click(activateButtonFor(rowA));
    });

    // Synchronous close on dispatch - no waitFor for a preflight gate.
    expect(onNavigate).toHaveBeenCalledTimes(1);
    // No pending/disabled row state (activation is synchronous).
    expect(rowA.dataset.notificationPending).toBeUndefined();
    expect(activateButtonFor(rowA).disabled).toBe(false);
    expect(activateButtonFor(rowB).disabled).toBe(false);
    // markRead is a background mutation - it fires after onResult, but the
    // never-resolving handler must not block close (already asserted above).
    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.markRead",
        expect.objectContaining({ ids: ["row-a"] }),
      );
    });
  });

  it("on activation success closes the center, marks read, and analytics stay category-only", async () => {
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    bindHostClient();
    notificationFeedMode.value = "cloud";
    publishCloudRows([
      commentEntry({
        id: "route-success",
        updatedAt: 1,
        epicId: "epic-xyz",
        artifactId: "art-7",
        threadId: "thread-9",
      }),
    ]);

    const onNavigate = vi.fn();
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, onNavigate);
    renderRouter(router);

    const entry = await screen.findByTestId("notification-entry");
    await act(async () => {
      fireEvent.click(activateButtonFor(entry));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(hostRequestMock).toHaveBeenCalledWith(
      "host.notifications.cloudFeed.markRead",
      { entryId: "route-success" },
    );
    expect(
      useCloudNotificationsStore.getState().rows[
        cloudNotificationFeedId("route-success")
      ]?.entry.readAt,
    ).toBeTypeOf("number");

    const activatedCalls = trackSpy.mock.calls.filter(
      (call) => call[0] === AnalyticsEvent.NotificationActivationCompleted,
    );
    const markedCalls = trackSpy.mock.calls.filter(
      (call) => call[0] === AnalyticsEvent.NotificationMarkedRead,
    );
    expect(activatedCalls).toHaveLength(1);
    expect(activatedCalls[0]?.[1]).toEqual({
      category: "collaboration",
      section: "recent",
      surface: "center",
      outcome: "success",
    });
    expect(markedCalls).toHaveLength(1);
    expect(markedCalls[0]?.[1]).toEqual({
      category: "collaboration",
      acknowledgment_source: "activation",
    });
    trackSpy.mockRestore();
  });

  it("on markRead failure leaves the row unread after the center already closed", async () => {
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    bindHostClient();
    hostRequestMock.mockImplementation((method: string) => {
      if (method === "host.notifications.markRead") {
        return Promise.reject(new Error("markRead failed"));
      }
      return defaultHostRequest(method);
    });

    applyHostSnapshot([hostDone("fail-row", 20, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });

    const onNavigate = vi.fn();
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, onNavigate);
    renderRouter(router);

    const row = await screen.findByTestId("notification-entry");
    act(() => {
      fireEvent.click(activateButtonFor(row));
    });

    // Dispatch succeeds and closes immediately; markRead is decoupled.
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(
      trackSpy.mock.calls.filter(
        (call) => call[0] === AnalyticsEvent.NotificationActivationCompleted,
      ),
    ).toHaveLength(1);
    expect(
      trackSpy.mock.calls.filter(
        (call) => call[0] === AnalyticsEvent.NotificationMarkedRead,
      ),
    ).toHaveLength(1);

    // markHostRead has no optimistic local flip - only onSuccess writes
    // markReadLocally. A rejected mutation leaves readAt untouched.
    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.markRead",
        expect.objectContaining({ ids: ["fail-row"] }),
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const failEntry = useHostNotificationsStore.getState().byId["fail-row"];
    expect(failEntry).toBeDefined();
    expect(failEntry.readAt).toBeNull();
    const live = screen
      .queryAllByTestId("notification-entry")
      .find((entry) => entry.dataset.notificationId === "host:fail-row");
    if (live !== undefined) {
      expect(live.dataset.notificationRead).toBe("false");
    }
    trackSpy.mockRestore();
  });

  it("emits explicit_action marked-read analytics from the acknowledge control", async () => {
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    useAppLocalNotificationsStore.getState().activateIdentity("user-a");
    useAppLocalNotificationsStore.getState().upsert({
      id: "ack-local",
      updatedAt: 50,
      readAt: null,
      kind: "stream.transport.error",
      sourceRef: "ack-local",
      payload: null,
      message: "Worktree failed",
      detail: null,
    });

    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    const row = await screen.findByTestId("notification-entry");
    fireEvent.click(within(row).getByTestId("notification-acknowledge"));

    const activatedCalls = trackSpy.mock.calls.filter(
      (call) => call[0] === AnalyticsEvent.NotificationActivationCompleted,
    );
    const markedCalls = trackSpy.mock.calls.filter(
      (call) => call[0] === AnalyticsEvent.NotificationMarkedRead,
    );
    expect(activatedCalls).toHaveLength(1);
    expect(activatedCalls[0]?.[1]).toEqual({
      category: "system",
      section: "attention",
      surface: "center",
      outcome: "success",
    });
    expect(markedCalls).toHaveLength(1);
    expect(markedCalls[0]?.[1]).toEqual({
      category: "system",
      acknowledgment_source: "explicit_action",
    });
    trackSpy.mockRestore();
  });

  it("tracks filter toggles with the new enabled state and mark-all-read bucket", async () => {
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    bindHostClient();
    applyHostSnapshot([hostDone("filter-row", 40, null)], {
      unreadCount: 4,
      attentionCount: 0,
    });

    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    await screen.findByTestId("notification-entry");

    fireEvent.pointerDown(screen.getByTestId("notifications-filter-trigger"), {
      button: 0,
    });
    fireEvent.click(
      await screen.findByTestId("notifications-filter-unread-only"),
    );
    fireEvent.click(
      await screen.findByTestId("notifications-filter-kind-done"),
    );
    fireEvent.click(
      await screen.findByTestId("notifications-filter-category-task"),
    );

    const filterCalls = trackSpy.mock.calls.filter(
      (call) => call[0] === AnalyticsEvent.NotificationFilterChanged,
    );
    expect(filterCalls).toEqual(
      expect.arrayContaining([
        [
          AnalyticsEvent.NotificationFilterChanged,
          { filter: "unread_only", enabled: true },
        ],
        [
          AnalyticsEvent.NotificationFilterChanged,
          { filter: "done", enabled: false },
        ],
        [
          AnalyticsEvent.NotificationFilterChanged,
          { filter: "task", enabled: false },
        ],
      ]),
    );

    // These filters hide the one loaded row; with them off, Mark all read
    // takes the whole feed again.
    expect(
      screen
        .getByTestId("notifications-mark-all-read")
        .hasAttribute("disabled"),
    ).toBe(true);
    act(() => {
      resetPopoverFilters();
    });
    useNotificationsPopoverStore.setState({ open: true });
    fireEvent.click(screen.getByTestId("notifications-mark-all-read"));
    const markAllCalls = trackSpy.mock.calls.filter(
      (call) => call[0] === AnalyticsEvent.NotificationsMarkedAllRead,
    );
    expect(markAllCalls).toHaveLength(1);
    expect(markAllCalls[0]?.[1]).toEqual({
      affected_count_bucket: "2-5",
    });
    trackSpy.mockRestore();
  });

  it("moves an activated approval to Recent without resolving it", async () => {
    bindHostClient();
    applyHostSnapshot([hostPrompt("prompt-keep", 100, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });

    const onNavigate = vi.fn();
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, onNavigate);
    renderRouter(router);

    expect(await screen.findByText("Needs attention")).not.toBeNull();
    const row = await screen.findByTestId("notification-entry");
    expect(row.dataset.notificationId).toBe("host:prompt-keep");
    expect(within(activateButtonFor(row)).getByText("Review")).not.toBeNull();
    expect(
      within(row).getByRole("button", { name: "Mark read" }),
    ).not.toBeNull();

    await act(async () => {
      fireEvent.click(activateButtonFor(row));
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(onNavigate).toHaveBeenCalledTimes(1);
    });

    // Success acknowledges the notification without resolving the prompt.
    await waitFor(() => {
      expect(screen.queryByText("Needs attention")).toBeNull();
    });
    const stillThere = screen
      .getAllByTestId("notification-entry")
      .find((entry) => entry.dataset.notificationId === "host:prompt-keep");
    expect(stillThere).not.toBeUndefined();
  });

  it("renders trailing tick actions only on unread rows", async () => {
    applyHostSnapshot(
      [
        hostPrompt("prompt-unread", 120, null),
        hostPrompt("prompt-read", 110, 50),
        hostFailure("fail-unread", 100, null),
        hostDone("recent-read", 90, 40),
      ],
      { unreadCount: 2, attentionCount: 2 },
    );
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    expect(await screen.findByText("Needs attention")).not.toBeNull();
    function findRow(feedId: string): HTMLElement {
      const row = screen
        .getAllByTestId("notification-entry")
        .find((entry) => entry.dataset.notificationId === feedId);
      if (row === undefined) throw new Error(`missing row ${feedId}`);
      return row;
    }

    const unreadPrompt = findRow("host:prompt-unread");
    const readPrompt = findRow("host:prompt-read");
    const failure = findRow("host:fail-unread");
    const recentRead = findRow("host:recent-read");

    // Read rows do not reuse the unread-state tick for another disposition.
    expect(readPrompt.dataset.notificationRead).toBe("true");
    expect(
      within(readPrompt).queryByRole("button", { name: "Mark read" }),
    ).toBeNull();

    expect(
      within(unreadPrompt).getByTestId("notification-mark-read"),
    ).not.toBeNull();

    expect(
      within(failure).getByTestId("notification-mark-read"),
    ).not.toBeNull();

    // Read Recent rows show no trailing control (regression guard).
    expect(recentRead.dataset.notificationRead).toBe("true");
    expect(
      within(recentRead).queryByTestId("notification-mark-read"),
    ).toBeNull();
    expect(
      within(recentRead).queryByTestId("notification-acknowledge"),
    ).toBeNull();
  });

  it("mark-read acknowledges a prompt without activating or resolving it", async () => {
    bindHostClient();
    applyHostSnapshot(
      [hostPrompt("prompt-dismiss", 100, null), hostDone("done", 90, null)],
      { unreadCount: 2, attentionCount: 1 },
    );

    const onNavigate = vi.fn();
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, onNavigate);
    renderRouter(router);

    expect(await screen.findByText("Needs attention")).not.toBeNull();
    const attentionRow = screen
      .getAllByTestId("notification-entry")
      .find((entry) => entry.dataset.notificationId === "host:prompt-dismiss");
    if (attentionRow === undefined) {
      throw new Error("expected blocking attention row");
    }

    fireEvent.click(within(attentionRow).getByTestId("notification-mark-read"));

    // Sibling control - never activates / navigates the row.
    expect(onNavigate).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.markRead",
        { kind: "ids", ids: ["prompt-dismiss"] },
      );
    });
    expect(
      trackSpy.mock.calls.filter(
        (call) => call[0] === AnalyticsEvent.NotificationMarkedRead,
      ),
    ).toEqual([
      [
        AnalyticsEvent.NotificationMarkedRead,
        {
          category: "task",
          acknowledgment_source: "explicit_action",
        },
      ],
    ]);

    await waitFor(() => {
      expect(screen.queryByText("Needs attention")).toBeNull();
    });
    const live = screen
      .getAllByTestId("notification-entry")
      .find((entry) => entry.dataset.notificationId === "host:prompt-dismiss");
    if (live === undefined) {
      throw new Error("expected acknowledged row in Recent");
    }
    expect(live.dataset.notificationRead).toBe("true");
    expect(
      within(live).getByTestId("notification-relocation-highlight"),
    ).not.toBeNull();
    const acknowledged =
      useHostNotificationsStore.getState().byId["prompt-dismiss"];
    expect(acknowledged.readAt).toBeTypeOf("number");
    expect(
      "resolvedAt" in acknowledged ? acknowledged.resolvedAt : null,
    ).toBeNull();
    trackSpy.mockRestore();
  });

  it("Mark all read acknowledges prompts without resolving them", async () => {
    bindHostClient();
    applyHostSnapshot(
      [
        hostPrompt("prompt-a", 200, null),
        hostPrompt("prompt-b", 150, 40),
        hostDone("done-unread", 100, null),
      ],
      { unreadCount: 2, attentionCount: 1 },
    );

    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    expect(await screen.findByText("Needs attention")).not.toBeNull();
    fireEvent.click(screen.getByTestId("notifications-mark-all-read"));

    await waitFor(() => {
      expect(markAllReadCallParams().beforeUpdatedAt).toBeTypeOf("number");
    });

    await waitFor(() => {
      expect(screen.queryByText("Needs attention")).toBeNull();
    });
    expect(
      screen
        .queryAllByTestId("notification-entry")
        .filter((entry) =>
          ["host:prompt-a", "host:prompt-b"].includes(
            entry.dataset.notificationId ?? "",
          ),
        )
        .every((entry) => entry.dataset.notificationRead === "true"),
    ).toBe(true);
    for (const id of ["prompt-a", "prompt-b"]) {
      const prompt = useHostNotificationsStore.getState().byId[id];
      expect("resolvedAt" in prompt ? prompt.resolvedAt : null).toBeNull();
    }
  });

  it("disables Mark all read when only a read unresolved prompt remains", async () => {
    applyHostSnapshot([hostPrompt("prompt-read", 110, 50)], {
      unreadCount: 0,
      attentionCount: 0,
    });

    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    expect(await screen.findByText("Recent activity")).not.toBeNull();
    expect(screen.queryByText("Needs attention")).toBeNull();
    expect(markAllReadButton().disabled).toBe(true);
  });

  it("enables Mark all read on disconnect when a local unread row remains actionable", async () => {
    applyHostSnapshot([hostPrompt("prompt-read", 110, 50)], {
      unreadCount: 0,
      attentionCount: 0,
    });
    seedUnreadAppLocal("local-during-disconnect");
    simulateHostDisconnect();

    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    await screen.findByText("Needs attention");
    expect(
      screen
        .getAllByTestId("notification-entry")
        .some(
          (entry) =>
            entry.dataset.notificationId ===
            "app-local:local-during-disconnect",
        ),
    ).toBe(true);
    expect(markAllReadButton().disabled).toBe(false);
  });

  it.each([
    { name: "an ordinary row", row: cloudDone("entry", null), disabled: false },
    {
      name: "only a review queue, which the cloud itself ends,",
      row: cloudReviewPending("entry"),
      disabled: true,
    },
  ])(
    "over a cloud reconnect with $name unread, Mark all read has disabled $disabled",
    async ({ row, disabled }) => {
      notificationFeedMode.value = "cloud";
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [row],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 9,
      });
      useCloudNotificationsStore.getState().setConnectionState("reconnecting");
      const captured: TargetCapture = {
        epicId: null,
        tabId: null,
        focusArtifactId: null,
        focusThreadId: null,
      };
      const { router } = buildRouterWithCapture(captured, () => undefined);
      renderRouter(router);

      await screen.findByTestId("notification-entry");
      expect(markAllReadButton().disabled).toBe(disabled);
    },
  );

  it("disables Mark all read when the host's only unread row is one the cloud-mode list leaves out", async () => {
    notificationFeedMode.value = "cloud";
    bindHostClient();
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-cloud-read", 210)],
      summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
      version: 9,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    // Retention's leftover in the host's opening projection. The copy's
    // version is reported, and the delta for it carries no host row, so the
    // list does not show it.
    applyHostSnapshot([hostDone("stale-host", 100, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    useHostNotificationsStore.setState({ copyReport: 9 });
    useHostNotificationsStore.getState().applyCopyDelta({
      rows: [],
      patches: [],
      hiddenIds: [],
      copyVersion: 9,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    await screen.findByTestId("notification-entry");
    expect(
      screen
        .getAllByTestId("notification-entry")
        .map((entry) => entry.dataset.notificationId),
    ).toEqual(["cloud:entry-cloud-read"]);
    expect(markAllReadButton().disabled).toBe(true);
  });

  it("enables Mark all read on a cloud reconnect when an older host's only unread rows lie past the loaded page", async () => {
    notificationFeedMode.value = "cloud";
    bindHostClient();
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-cloud-read", 210)],
      summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
      version: 9,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    // A host below `@1.9` serves its complete projection, paged: the loaded
    // row is read, and its summary counts 2 unread rows not loaded.
    applyHostSnapshot([hostDone("loaded-read", 100, 90)], {
      unreadCount: 2,
      attentionCount: 0,
    });
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    await screen.findAllByTestId("notification-entry");
    expect(
      screen
        .getAllByTestId("notification-entry")
        .map((entry) => entry.dataset.notificationRead),
    ).toEqual(["true", "true"]);
    expect(markAllReadButton().disabled).toBe(false);
  });

  it("Mark all read during disconnect skips host mutations, marks local rows, and raises no error toasts", async () => {
    applyHostSnapshot([hostPrompt("prompt-read", 110, 50)], {
      unreadCount: 0,
      attentionCount: 0,
    });
    seedUnreadAppLocal("local-mark-all-disconnect");
    simulateHostDisconnect();

    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);

    await screen.findByText("Needs attention");
    const markAll = markAllReadButton();
    expect(markAll.disabled).toBe(false);
    fireEvent.click(markAll);

    await waitFor(() => {
      expect(
        useAppLocalNotificationsStore.getState().byId[
          "local-mark-all-disconnect"
        ].readAt,
      ).toBeTypeOf("number");
    });

    expect(
      hostRequestMock.mock.calls.some(
        (call) => call[0] === "host.notifications.markAllRead",
      ),
    ).toBe(false);
    expect(toastFromHostError).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    // The read prompt remains unresolved; notification consumption never
    // mutates chat workflow state.
    const retained = useHostNotificationsStore.getState().byId["prompt-read"];
    expect("resolvedAt" in retained ? retained.resolvedAt : null).toBeNull();
  });

  // The Notifications drawer's own group of prompts waiting on the person, on
  // top of the ordinary Updates/Recent sections it otherwise shares with the
  // center.
  it("titles the shell 'Notifications' in both the inbox and center variants", async () => {
    const { router: inboxRouter } = buildInboxRouterWithCapture(
      freshCapture(),
      () => undefined,
    );
    renderRouter(inboxRouter);
    expect(
      await screen.findByRole("heading", { name: "Notifications" }),
    ).not.toBeNull();
    cleanup();

    const { router: centerRouter } = buildRouterWithCapture(
      freshCapture(),
      () => undefined,
    );
    renderRouter(centerRouter);
    expect(
      await screen.findByRole("heading", { name: "Notifications" }),
    ).not.toBeNull();
  });

  it("shows the Needs you group newest first, with a heading count matching its items", async () => {
    applyHostSnapshot(
      [
        hostPrompt("approval-old", 100, null),
        hostInterviewPrompt("interview-new", 200, null),
      ],
      { unreadCount: 2, attentionCount: 2 },
    );
    const { router } = buildInboxRouterWithCapture(
      freshCapture(),
      () => undefined,
    );
    renderRouter(router);

    const group = await screen.findByTestId("needs-you-group");
    expect(group.textContent).toContain("Needs you · 2");
    const items = within(group).getAllByTestId("needs-you-item");
    expect(items.map((item) => item.dataset.notificationId)).toEqual([
      "host:interview-new",
      "host:approval-old",
    ]);
    expect(items[0]?.dataset.needsYouReason).toBe("reply");
    expect(items[1]?.dataset.needsYouReason).toBe("approval");
  });

  it("keeps a needs-you row out of Updates and Recent, while an ordinary failure still shows under Updates", async () => {
    applyHostSnapshot(
      [hostPrompt("approval-1", 100, null), hostFailure("fail-1", 90, null)],
      { unreadCount: 2, attentionCount: 2 },
    );
    const { router } = buildInboxRouterWithCapture(
      freshCapture(),
      () => undefined,
    );
    renderRouter(router);

    await screen.findByTestId("needs-you-group");
    expect(screen.getByText("Updates")).not.toBeNull();
    expect(screen.queryByText("Needs attention")).toBeNull();
    expect(
      notificationIds(screen.getAllByTestId("notification-entry")),
    ).toEqual(["host:fail-1"]);
    const needsYouIds = within(screen.getByTestId("needs-you-group"))
      .getAllByTestId("needs-you-item")
      .map((item) => item.dataset.notificationId);
    expect(needsYouIds).toEqual(["host:approval-1"]);
  });

  it("activates a Needs you item the same way a feed row activates", async () => {
    bindHostClient();
    applyHostSnapshot([hostPrompt("approval-click", 100, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });
    const captured = freshCapture();
    const onNavigate = vi.fn();
    const { router } = buildInboxRouterWithCapture(captured, onNavigate);
    renderRouter(router);

    const item = await screen.findByTestId("needs-you-item");
    expect(item.dataset.notificationId).toBe("host:approval-click");

    await act(async () => {
      fireEvent.click(item);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(captured.epicId).toBe("epic-1");
    await waitFor(() => {
      expect(onNavigate).toHaveBeenCalledTimes(1);
    });
    expect(
      useHostNotificationsStore.getState().byId["approval-click"]?.readAt,
    ).toBeTypeOf("number");
  });

  it("shows no Needs you group once the prompt is resolved", async () => {
    applyHostSnapshot(
      [{ ...hostPrompt("resolved-1", 100, null), resolvedAt: 150 }],
      { unreadCount: 0, attentionCount: 0 },
    );
    const { router } = buildInboxRouterWithCapture(
      freshCapture(),
      () => undefined,
    );
    renderRouter(router);

    await screen.findByTestId("notifications-popover");
    expect(screen.queryByTestId("needs-you-group")).toBeNull();
  });

  it("never shows the Needs you group in center mode, even with an unresolved prompt", async () => {
    applyHostSnapshot([hostPrompt("unresolved-1", 100, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });
    const { router } = buildRouterWithCapture(freshCapture(), () => undefined);
    renderRouter(router);

    await screen.findByTestId("notification-entry");
    expect(screen.queryByTestId("needs-you-group")).toBeNull();
  });

  describe("a missing-folder recovery row", () => {
    async function activateOnlyRow(
      entries: ReadonlyArray<HostNotificationEntryV23>,
    ): Promise<{ captured: TargetCapture; onNavigate: () => void }> {
      applyHostSnapshot(entries, { unreadCount: 0, attentionCount: 0 });
      const captured = freshCapture();
      const onNavigate = vi.fn();
      const { router } = buildRouterWithCapture(captured, onNavigate);
      renderRouter(router);
      const row = await screen.findByTestId("notification-entry");
      fireEvent.click(activateButtonFor(row));
      // The capture route records epicId, tabId and focusArtifactId in one
      // render, so a recorded epicId means the cases read that render.
      await waitFor(() => {
        expect(onNavigate).toHaveBeenCalled();
        expect(captured.epicId).not.toBeNull();
      });
      return { captured, onNavigate };
    }

    it("opens the chat in its task when a chat's row is activated from Recent", async () => {
      const { captured, onNavigate } = await activateOnlyRow([
        hostWorkspaceRecovery("recovery-chat", {
          ownerKind: "chat",
          chatId: "chat-1",
        }),
      ]);

      expect(captured.epicId).toBe("epic-1");
      expect(captured.focusArtifactId).toBe("chat-1");
      expect(onNavigate).toHaveBeenCalledTimes(1);
    });

    it("opens the task, not an agent tile, when a terminal agent's row is activated", async () => {
      const { captured, onNavigate } = await activateOnlyRow([
        hostWorkspaceRecovery("recovery-agent", {
          ownerKind: "terminal-agent",
          agentId: "agent-1",
        }),
      ]);

      expect(captured.epicId).toBe("epic-1");
      expect(captured.focusArtifactId).toBeNull();
      expect(onNavigate).toHaveBeenCalledTimes(1);
    });

    it("stays ungrouped: two recoveries of one chat are two Recent rows", async () => {
      applyHostSnapshot(
        [
          hostWorkspaceRecovery("recovery-a", {
            ownerKind: "chat",
            chatId: "chat-1",
          }),
          hostWorkspaceRecovery("recovery-b", {
            ownerKind: "chat",
            chatId: "chat-1",
          }),
        ],
        { unreadCount: 0, attentionCount: 0 },
      );
      const { router } = buildRouterWithCapture(
        freshCapture(),
        () => undefined,
      );
      renderRouter(router);

      await screen.findAllByTestId("notification-entry");
      expect(
        notificationIds(screen.getAllByTestId("notification-entry")).sort(),
      ).toEqual(["host:recovery-a", "host:recovery-b"]);
      expect(screen.getByText("Recent activity")).not.toBeNull();
      expect(screen.queryByText("Needs attention")).toBeNull();
    });
  });
});

describe("listed unread Mark all read gates", () => {
  function renderPopover(): void {
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const { router } = buildRouterWithCapture(captured, () => undefined);
    renderRouter(router);
  }

  it("enables Mark all read for an unread invitation in the cloud feed", async () => {
    notificationFeedMode.value = "cloud";
    const store = useCloudNotificationsStore.getState();
    store.reset();
    store.applySnapshot({
      rows: [
        collabInviteRow({
          entryId: "invite-cloud",
          epicId: "epic-invited",
          readAt: null,
        }),
      ],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      version: 1,
    });
    store.setConnectionState("connected");
    renderPopover();
    const buttons = await screen.findAllByTestId<HTMLButtonElement>(
      "notifications-mark-all-read",
    );
    expect(buttons.every((button) => !button.disabled)).toBe(true);
  });

  it.each(["local", "cloud"] as const)(
    "enables Mark all read for only an unread app-local row in %s mode",
    async (mode) => {
      notificationFeedMode.value = mode;
      if (mode === "cloud") {
        useCloudNotificationsStore.getState().applySnapshot({
          rows: [],
          summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
          version: 1,
        });
      }
      seedUnreadAppLocal(`app-local-${mode}`);
      renderPopover();

      const buttons = await screen.findAllByTestId<HTMLButtonElement>(
        "notifications-mark-all-read",
      );
      expect(buttons.every((button) => !button.disabled)).toBe(true);
    },
  );
});

describe("Mark read and Clear under a filter", () => {
  function entryIdsSent(method: string): unknown[] {
    return hostRequestMock.mock.calls
      .filter((call) => call[0] === method)
      .map((call) => (isRecord(call[1]) ? call[1]["entryId"] : undefined));
  }

  function sent(method: string): boolean {
    return hostRequestMock.mock.calls.some((call) => call[0] === method);
  }

  function showCloudRows(
    rows: ReadonlyArray<HostNotificationsCloudFeedRow>,
    version: number,
  ): void {
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [...rows],
      summary: {
        totalCount: rows.length,
        unreadCount: rows.length,
        attentionCount: 0,
      },
      version,
    });
  }

  function onlySeverities(
    severities: ReadonlyArray<HostNotificationSeverity>,
  ): void {
    useNotificationsPopoverStore.setState({
      severities: new Set(severities),
    });
  }

  function renderFiltered(): void {
    const { router } = buildRouterWithCapture(freshCapture(), () => undefined);
    renderRouter(router);
  }

  function bulkButtonNamed(name: string): HTMLElement {
    return screen.getByRole("button", { name });
  }

  beforeEach(() => {
    cleanup();
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-popover", userName: "U", email: "u@example.com" },
        { userId: "user-popover", username: "U" },
        [],
      );
    hostRequestMock.mockReset();
    hostRequestMock.mockImplementation((method: string) =>
      method.startsWith("host.notifications.cloudFeed.")
        ? Promise.resolve({ status: "applied", version: 2 })
        : defaultHostRequest(method),
    );
    __resetHostNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    useCloudNotificationsStore.setState({ accountId: "user-popover" });
    notificationFeedMode.value = "cloud";
    resetPopoverFilters();
    activeHostIdRef.value = mockLocalHostEntry.hostId;
    bindHostClient();
  });

  afterEach(() => {
    cleanup();
    resetPopoverFilters();
    hostBindingState.current = null;
    useCloudNotificationsStore.getState().reset();
    useAuthStore.getState().setSignedOut();
  });

  it("marks only the shown rows read, by id, and names how many", async () => {
    showCloudRows(
      [
        cloudApproval("shown", mockLocalHostEntry.hostId),
        cloudDone("hidden", null),
      ],
      1,
    );
    onlySeverities(["needs_action"]);
    renderFiltered();

    fireEvent.click(await screen.findByRole("button", { name: "Mark 1 read" }));

    await waitFor(() => {
      expect(entryIdsSent("host.notifications.cloudFeed.markRead")).toEqual([
        "shown",
      ]);
    });
    expect(sent("host.notifications.cloudFeed.markAllRead")).toBe(false);
    expect(
      useCloudNotificationsStore.getState().rows[
        cloudNotificationFeedId("hidden")
      ]?.entry.readAt,
    ).toBeNull();
    act(() => {
      resetPopoverFilters();
    });
    expect(bulkButtonNamed("Mark all read")).toBeTruthy();
    expect(bulkButtonNamed("Clear all…")).toBeTruthy();
  });

  it("asks before clearing the shown rows, then clears those alone", async () => {
    showCloudRows(
      [
        cloudApproval("shown", mockLocalHostEntry.hostId),
        cloudDone("hidden", null),
      ],
      1,
    );
    seedUnreadAppLocal("hidden-local");
    onlySeverities(["needs_action"]);
    renderFiltered();

    fireEvent.click(await screen.findByRole("button", { name: "Clear 1…" }));
    expect(screen.getByRole("dialog").textContent).toContain(
      "Clear 1 notification?",
    );
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    expect(sent("host.notifications.cloudFeed.clear")).toBe(false);

    fireEvent.click(bulkButtonNamed("Clear 1…"));
    // Arrives under the question: it was not in the count.
    act(() => {
      showCloudRows(
        [
          cloudApproval("shown", mockLocalHostEntry.hostId),
          cloudApproval("late", mockLocalHostEntry.hostId),
          cloudDone("hidden", null),
        ],
        2,
      );
    });
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(entryIdsSent("host.notifications.cloudFeed.clear")).toEqual([
        "shown",
      ]);
    });
    expect(sent("host.notifications.cloudFeed.clearAll")).toBe(false);
    expect(sent("host.notifications.clearAll")).toBe(false);
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([
      "hidden-local",
    ]);
  });

  it("leaves a shown host row out of the Clear count and says it stays", async () => {
    notificationFeedMode.value = "local";
    applyHostSnapshot([hostFailure("host-row", 100, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });
    seedUnreadAppLocal("local-row");
    onlySeverities(["failure"]);
    renderFiltered();

    fireEvent.click(await screen.findByRole("button", { name: "Clear 1…" }));
    expect(screen.getByRole("dialog").textContent).toContain(
      "1 more shown can't be cleared this way, so it stays too.",
    );
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]);
    });
    expect(Object.keys(useHostNotificationsStore.getState().byId)).toContain(
      "host-row",
    );
    expect(sent("host.notifications.clearAll")).toBe(false);
  });

  it("disables both buttons, plainly named, when the filter shows nothing they reach", async () => {
    notificationFeedMode.value = "local";
    applyHostSnapshot([hostDone("read-row", 100, 90)], {
      unreadCount: 0,
      attentionCount: 0,
    });
    onlySeverities(["done"]);
    renderFiltered();

    await screen.findByTestId("notification-entry");
    for (const name of ["Mark all read", "Clear all…"])
      expect(bulkButtonNamed(name).hasAttribute("disabled")).toBe(true);
  });

  it("drops a row read elsewhere and takes no new one while the question is open, and turns off with none left", async () => {
    const row = (id: string): HostNotificationsCloudFeedRow =>
      cloudApproval(id, mockLocalHostEntry.hostId);
    const read = (id: string): void => {
      act(() => {
        useCloudNotificationsStore.getState().markReadLocally(id, 1_000);
      });
    };
    showCloudRows([row("first"), row("second")], 1);
    useNotificationsPopoverStore.setState({ unreadOnly: true });
    onlySeverities(["needs_action"]);
    renderFiltered();
    fireEvent.click(await screen.findByRole("button", { name: "Clear 2…" }));

    read("first");
    act(() => {
      showCloudRows([row("second"), row("late")], 2);
    });
    expect(screen.getByRole("dialog").textContent).toContain(
      "Clear 1 notification?",
    );
    read("second");
    const confirm = screen.getByTestId("confirm-action");
    expect(confirm.hasAttribute("disabled")).toBe(true);
    fireEvent.click(confirm);

    expect(sent("host.notifications.cloudFeed.clear")).toBe(false);
  });

  it("checks each row again before its send, says what was left, and keeps both buttons off until the run is answered", async () => {
    vi.mocked(toast.info).mockClear();
    const sends: Array<PromiseWithResolvers<unknown>> = [];
    hostRequestMock.mockImplementation((method: string) => {
      if (method !== "host.notifications.cloudFeed.clear")
        return defaultHostRequest(method);
      const send = Promise.withResolvers<unknown>();
      sends.push(send);
      return send.promise;
    });
    const ids = Array.from({ length: 9 }, (_unused, n) => `row-${n}`);
    showCloudRows(
      ids.map((id) => cloudApproval(id, mockLocalHostEntry.hostId)),
      1,
    );
    onlySeverities(["needs_action"]);
    const queryClient = createTestQueryClient();
    const open = (): void => {
      const { router } = buildRouterWithCapture(
        freshCapture(),
        () => undefined,
      );
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );
    };
    const bothOff = (): boolean =>
      ["notifications-mark-all-read", "notifications-clear-all"].every((id) =>
        screen.getByTestId(id).hasAttribute("disabled"),
      );
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Clear 9…" }));
    fireEvent.click(screen.getByTestId("confirm-action"));
    await waitFor(() => expect(sends).toHaveLength(4));
    expect(bothOff()).toBe(true);
    fireEvent.click(screen.getByTestId("notifications-clear-all"));
    expect(screen.queryByRole("dialog")).toBeNull();

    cleanup();
    open();
    await screen.findByTestId("notifications-clear-all");
    expect(bothOff()).toBe(true);

    const sentAlready = entryIdsSent("host.notifications.cloudFeed.clear");
    const queued = ids.find((id) => !sentAlready.includes(id));
    if (queued === undefined) throw new Error("expected a queued row");
    act(() => {
      useCloudNotificationsStore.getState().markReadLocally(queued, 1_000);
    });
    for (let n = 0; n < 8; n += 1) {
      await waitFor(() => expect(sends.length).toBeGreaterThan(n));
      await act(async () => {
        sends[n].resolve({ status: "applied", version: 2 + n });
        await sends[n].promise;
      });
    }

    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledExactlyOnceWith(
        "1 notification wasn't cleared.",
      ),
    );
    expect(entryIdsSent("host.notifications.cloudFeed.clear").sort()).toEqual(
      ids.filter((id) => id !== queued),
    );
  });
});
