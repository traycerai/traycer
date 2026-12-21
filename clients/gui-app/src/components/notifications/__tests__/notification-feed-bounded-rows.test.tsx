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
  useRouterState,
} from "@tanstack/react-router";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createHostReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { NotificationsMobileSheet } from "@/components/notifications/notifications-mobile-sheet";
import { NotificationsPopover } from "@/components/notifications/notifications-popover";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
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
import { __resetAppLocalNotificationsStoreForTests } from "@/stores/notifications/app-local-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import {
  __resetNotificationsStoreForTests,
  openNotificationsStream,
  useNotificationsStore,
} from "@/stores/notifications/notifications-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { hostFeedId } from "@/stores/notifications/merged-notifications";

/**
 * jsdom's ResizeObserver is a no-op, and the feed window reads `offsetHeight`
 * once. 480px is the scrollport only; every other element stays 0 so rows
 * keep the 76px estimate. A viewport of 0 falls back to 2400px and can mount
 * both lists past the bound.
 */
const SCROLLPORT_HEIGHT_PX = 480;
const SCROLLPORT_TEST_ID = "notifications-feed-scrollport";
const MOUNTED_ENTRY_LIMIT = 60;
const ATTENTION_COUNT = 750;
const RECENT_COUNT = 750;
const FEED_TOTAL = ATTENTION_COUNT + RECENT_COUNT;
/**
 * jsdom reports `scrollHeight` as 0, and the virtualizer clamps
 * `scrollToIndex` to `scrollHeight - clientHeight`. A 0 max keeps every
 * unmounted row off screen. This is the content height, not the viewport.
 */
const ROW_ESTIMATE_PX = 76;
const SCROLLPORT_SCROLL_HEIGHT_PX =
  (ATTENTION_COUNT + RECENT_COUNT) * ROW_ESTIMATE_PX + 28;
const NEEDS_YOU_COUNT = 4;
const INBOX_ATTENTION_COUNT = 746;
const NOW = 1_700_000_000_000;
const PHONE_INNER_WIDTH = 390;
const HOST_PAGE_LIMIT = 50;
/** More rows than the window mounts, so a walk this long leaves the mounted set. */
const KEYBOARD_WALK_ROWS = 24;
/** More Attention rows than the window mounts, so the last one starts out of the document. */
const BOUNDARY_ATTENTION_ROWS = 20;
const BOUNDARY_RECENT_ROWS = 10;

const reconnectEngine = createHostReconnectEngine();

const hostRequestMock = vi.hoisted(() =>
  vi.fn<(method: string, params: unknown) => Promise<unknown>>(),
);

interface StubHostClient {
  readonly request: typeof hostRequestMock;
  readonly requestWithSignal: (
    method: string,
    params: unknown,
    signal: AbortSignal,
  ) => Promise<unknown>;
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

function readBoundedOffsetHeight(this: HTMLElement): number {
  if (this.dataset.testid === SCROLLPORT_TEST_ID) return SCROLLPORT_HEIGHT_PX;
  return 0;
}

function readBoundedScrollHeight(this: HTMLElement): number {
  if (this.dataset.testid === SCROLLPORT_TEST_ID) {
    return SCROLLPORT_SCROLL_HEIGHT_PX;
  }
  return 0;
}

function installPrototypeGetter(
  prototype: object,
  property: "offsetHeight" | "scrollHeight",
  get: (this: HTMLElement) => number,
): () => void {
  const original = Object.getOwnPropertyDescriptor(prototype, property);
  Object.defineProperty(prototype, property, {
    configurable: true,
    get,
  });
  return () => {
    if (original === undefined) {
      Reflect.deleteProperty(prototype, property);
      return;
    }
    Object.defineProperty(prototype, property, original);
  };
}

function installScrollportOffsetHeight(): () => void {
  const prototype = HTMLElement.prototype;
  const restoreOffset = installPrototypeGetter(
    prototype,
    "offsetHeight",
    readBoundedOffsetHeight,
  );
  const restoreScroll = installPrototypeGetter(
    prototype,
    "scrollHeight",
    readBoundedScrollHeight,
  );
  return () => {
    restoreScroll();
    restoreOffset();
  };
}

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

function buildRouterWithCapture(target: TargetCapture, onNavigate: () => void) {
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
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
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

function renderCenter(): void {
  renderRouter(
    buildRouter(() => <PopoverShell onNavigate={() => undefined} />),
  );
}

function renderInbox(): void {
  renderRouter(
    buildRouter(() => <InboxPopoverShell onNavigate={() => undefined} />),
  );
}

function renderMobileSheet(): void {
  useNotificationsPopoverStore.getState().setOpen(true);
  renderRouter(buildRouter(() => <NotificationsMobileSheet />));
}

function paddedIndex(index: number): string {
  return index.toString().padStart(4, "0");
}

function hostPrompt(
  id: string,
  updatedAt: number,
  readAt: number | null,
): HostNotificationEntry {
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
      taskTitle: "Checkout notification title",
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
      taskTitle: "Checkout notification title",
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
      taskTitle: "Checkout notification title",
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
  return { kind: "attention", tier: "blocking", updatedAt, id };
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

interface LongFeed {
  readonly entries: ReadonlyArray<HostNotificationEntry>;
  readonly orderedIds: ReadonlyArray<string>;
}

function centerFeed(attentionCount: number, recentCount: number): LongFeed {
  const entries: HostNotificationEntry[] = [];
  const orderedIds: string[] = [];
  for (let index = 0; index < attentionCount; index += 1) {
    const id = `fail-${paddedIndex(index)}`;
    entries.push(hostFailure(id, NOW - index, null));
    orderedIds.push(hostFeedId(id));
  }
  for (let index = 0; index < recentCount; index += 1) {
    const id = `done-${paddedIndex(index)}`;
    entries.push(hostDone(id, NOW - 100_000 - index, NOW));
    orderedIds.push(hostFeedId(id));
  }
  return { entries, orderedIds };
}

function longInboxFeed(): ReadonlyArray<HostNotificationEntry> {
  const entries: HostNotificationEntry[] = [];
  for (let index = 0; index < NEEDS_YOU_COUNT; index += 1) {
    entries.push(
      hostPrompt(`prompt-${paddedIndex(index)}`, NOW + 10_000 - index, null),
    );
  }
  for (let index = 0; index < INBOX_ATTENTION_COUNT; index += 1) {
    entries.push(hostFailure(`fail-${paddedIndex(index)}`, NOW - index, null));
  }
  for (let index = 0; index < RECENT_COUNT; index += 1) {
    entries.push(
      hostDone(`done-${paddedIndex(index)}`, NOW - 100_000 - index, NOW),
    );
  }
  return entries;
}

function seedLongCenter(input: {
  readonly recentCursor: HostNotificationsChronologicalCursor | null;
  readonly attentionCursor: HostNotificationsAttentionCursor | null;
}): LongFeed {
  return seedCenter(ATTENTION_COUNT, RECENT_COUNT, input);
}

function seedCenter(
  attentionCount: number,
  recentCount: number,
  cursors: {
    readonly recentCursor: HostNotificationsChronologicalCursor | null;
    readonly attentionCursor: HostNotificationsAttentionCursor | null;
  },
): LongFeed {
  const feed = centerFeed(attentionCount, recentCount);
  applyHostSnapshot({
    entries: feed.entries,
    summary: {
      unreadCount: attentionCount,
      attentionCount,
    },
    recentCursor: cursors.recentCursor,
    attentionCursor: cursors.attentionCursor,
  });
  return feed;
}

function threadEntry(
  id: string,
  epicId: string,
  artifactId: string,
  threadId: string,
): NotificationEntry {
  return {
    id,
    createdAt: 1,
    readAt: null,
    event: {
      kind: NOTIFICATION_EVENT_TYPES.COMMENT_ADDED,
      epicId,
      artifactId,
      artifactType: "ticket",
      threadId,
      actorName: "Alice",
    },
  };
}

function bindHostClient(): void {
  const hostClient: StubHostClient = {
    request: hostRequestMock,
    requestWithSignal: (method, params, signal) => {
      if (signal.aborted) return Promise.reject(new Error("aborted"));
      return hostRequestMock(method, params);
    },
    requestWithSignalRequiringHostMethodVersion: (
      method,
      params,
      signal,
      requirement,
    ) => {
      if (signal?.aborted === true || requirement.method.length === 0) {
        return Promise.reject(new Error("aborted"));
      }
      return hostRequestMock(method, params);
    },
    getActiveHostId: () => mockLocalHostEntry.hostId,
    createRequesterForHostId: () => hostClient,
  };
  hostBindingState.current = { hostClient };
}

function resetPopoverFilters(): void {
  useNotificationsPopoverStore.setState({
    open: false,
    unreadOnly: false,
    severities: ALL_NOTIFICATION_SEVERITIES,
    categories: ALL_NOTIFICATION_CATEGORIES,
  });
}

function entriesWithin(root: ParentNode): HTMLElement[] {
  return [
    ...root.querySelectorAll<HTMLElement>("[data-testid='notification-entry']"),
  ];
}

function expectMountedBound(root: ParentNode): HTMLElement[] {
  const rows = entriesWithin(root);
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.length).toBeLessThan(MOUNTED_ENTRY_LIMIT);
  return rows;
}

function rowWithId(rows: readonly HTMLElement[], feedId: string): HTMLElement {
  const row = rows.find((entry) => entry.dataset.notificationId === feedId);
  if (row === undefined) throw new Error(`missing mounted row ${feedId}`);
  return row;
}

function expectFullListPlacement(
  rows: readonly HTMLElement[],
  feedId: string,
  setSize: number,
): void {
  const row = rowWithId(rows, feedId);
  expect(row.getAttribute("aria-setsize")).toBe(String(setSize));
  expect(row.getAttribute("aria-posinset")).toBe("1");
  const prefix = feedId.slice(0, feedId.indexOf("-") + 1);
  const mountedInList = rows.filter((entry) => {
    const id = entry.dataset.notificationId;
    return id !== undefined && id.startsWith(prefix);
  }).length;
  expect(mountedInList).toBeGreaterThan(0);
  expect(mountedInList).toBeLessThan(setSize);
}

function popoverOf(root: HTMLElement): HTMLElement {
  if (root.dataset.testid === "notifications-popover") return root;
  const popover = root.querySelector<HTMLElement>(
    "[data-testid='notifications-popover']",
  );
  if (popover === null) throw new Error("missing notifications popover");
  return popover;
}

function expectScrollportMeasured(root: HTMLElement): HTMLElement {
  const scrollport = root.querySelector<HTMLElement>(
    `[data-testid='${SCROLLPORT_TEST_ID}']`,
  );
  if (scrollport === null) throw new Error("missing feed scrollport");
  expect(scrollport.offsetHeight).toBe(SCROLLPORT_HEIGHT_PX);
  expect(scrollport.scrollHeight).toBe(SCROLLPORT_SCROLL_HEIGHT_PX);
  expect(popoverOf(root).offsetHeight).toBe(0);
  return scrollport;
}

function focusedNotificationId(): string | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return null;
  const id = active.dataset.notificationId;
  if (id === undefined || id.length === 0) return null;
  return id;
}

function listRequestCount(): number {
  return hostRequestMock.mock.calls.filter(
    (call) => call[0] === "host.notifications.list",
  ).length;
}

function follows(earlier: Node, later: Node): boolean {
  return (
    (earlier.compareDocumentPosition(later) &
      Node.DOCUMENT_POSITION_FOLLOWING) !==
    0
  );
}

describe("bounded notification rows", () => {
  let restoreOffsetHeight: (() => void) | null = null;
  let restoreInnerWidth: (() => void) | null = null;

  beforeEach(() => {
    restoreOffsetHeight = installScrollportOffsetHeight();
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-popover", userName: "U", email: "u@example.com" },
        { userId: "user-popover", username: "U" },
        [],
      );
    __resetTabNavigationControllerForTesting();
    hostRequestMock.mockReset();
    hostRequestMock.mockImplementation(() => Promise.resolve({}));
    hostBindingState.current = null;
    __resetNotificationsStoreForTests();
    __resetHostNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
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
    if (restoreOffsetHeight !== null) {
      restoreOffsetHeight();
      restoreOffsetHeight = null;
    }
    if (restoreInnerWidth !== null) {
      restoreInnerWidth();
      restoreInnerWidth = null;
    }
    __resetTabNavigationControllerForTesting();
    useAuthStore.getState().setSignedOut();
    hostBindingState.current = null;
    __resetHostNotificationsStoreForTests();
    __resetNotificationsStoreForTests();
    __resetAppLocalNotificationsStoreForTests();
    resetPopoverFilters();
  });

  it("mounts a window of a 1,500-row center feed and reports the full totals", async () => {
    seedLongCenter({ recentCursor: null, attentionCursor: null });
    renderCenter();

    const popover = await screen.findByTestId("notifications-popover");
    expectScrollportMeasured(popover);
    const rows = expectMountedBound(popover);
    expect(
      within(popover).getByText("Needs attention", { exact: true }),
    ).not.toBeNull();
    expect(
      within(popover).getByText("Recent activity", { exact: true }),
    ).not.toBeNull();
    expectFullListPlacement(rows, hostFeedId("fail-0000"), ATTENTION_COUNT);
    expectFullListPlacement(rows, hostFeedId("done-0000"), RECENT_COUNT);
    expect(
      popover.querySelector(
        `[data-notification-id="${CSS.escape(hostFeedId("fail-0749"))}"]`,
      ),
    ).toBeNull();
    expect(
      popover.querySelector(
        `[data-notification-id="${CSS.escape(hostFeedId("done-0749"))}"]`,
      ),
    ).toBeNull();
    const attentionSize = Number(
      rowWithId(rows, hostFeedId("fail-0000")).getAttribute("aria-setsize"),
    );
    const recentSize = Number(
      rowWithId(rows, hostFeedId("done-0000")).getAttribute("aria-setsize"),
    );
    expect(attentionSize + recentSize).toBe(FEED_TOTAL);
  });

  it("mounts the same bound inside the real mobile sheet", async () => {
    const previousWidth = window.innerWidth;
    window.innerWidth = PHONE_INNER_WIDTH;
    restoreInnerWidth = () => {
      window.innerWidth = previousWidth;
    };
    seedLongCenter({ recentCursor: null, attentionCursor: null });
    renderMobileSheet();

    const sheet = await screen.findByTestId("notifications-mobile-sheet");
    expectScrollportMeasured(sheet);
    const rows = expectMountedBound(sheet);
    expect(
      within(sheet).getByText("Needs attention", { exact: true }),
    ).not.toBeNull();
    expect(
      within(sheet).getByText("Recent activity", { exact: true }),
    ).not.toBeNull();
    expectFullListPlacement(rows, hostFeedId("fail-0000"), ATTENTION_COUNT);
    expectFullListPlacement(rows, hostFeedId("done-0000"), RECENT_COUNT);
    expect(sheet.contains(screen.getByTestId("notifications-popover"))).toBe(
      true,
    );
  });

  it("reports Needs you and the section totals for all 1,500 inbox rows", async () => {
    const entries = longInboxFeed();
    applyHostSnapshot({
      entries,
      summary: {
        unreadCount: NEEDS_YOU_COUNT + INBOX_ATTENTION_COUNT,
        attentionCount: NEEDS_YOU_COUNT + INBOX_ATTENTION_COUNT,
      },
      recentCursor: null,
      attentionCursor: null,
    });
    renderInbox();

    const popover = await screen.findByTestId("notifications-popover");
    const rows = expectMountedBound(popover);
    expect(
      within(popover).getByText("Needs you · 4", { exact: true }),
    ).not.toBeNull();
    expect(
      within(popover).getByText("Updates", { exact: true }),
    ).not.toBeNull();
    expect(
      within(popover).getByText("Recent activity", { exact: true }),
    ).not.toBeNull();
    expect(within(popover).getAllByTestId("needs-you-item")).toHaveLength(
      NEEDS_YOU_COUNT,
    );
    expectFullListPlacement(
      rows,
      hostFeedId("fail-0000"),
      INBOX_ATTENTION_COUNT,
    );
    expectFullListPlacement(rows, hostFeedId("done-0000"), RECENT_COUNT);
    expect(entries).toHaveLength(FEED_TOTAL);
  });

  it("walks past the mounted rows at both ends of 1,500 rows from the shell, in order", async () => {
    const feed = seedLongCenter({
      recentCursor: null,
      attentionCursor: null,
    });
    renderCenter();

    const shell = await screen.findByTestId("notifications-popover");
    expectMountedBound(shell);
    const lastId = feed.orderedIds[FEED_TOTAL - 1];
    expect(
      shell.querySelector(`[data-notification-id="${CSS.escape(lastId)}"]`),
    ).toBeNull();

    // Further than the window ever mounts, so the walk reaches rows that
    // were not in the document when it began.
    const head = feed.orderedIds.slice(0, KEYBOARD_WALK_ROWS);
    for (const id of head) {
      fireEvent.keyDown(shell, { key: "ArrowDown", bubbles: false });
      expect(focusedNotificationId()).toBe(id);
    }
    expect(entriesWithin(shell).length).toBeLessThan(MOUNTED_ENTRY_LIMIT);

    fireEvent.keyDown(shell, { key: "End", bubbles: false });
    expect(focusedNotificationId()).toBe(lastId);
    const tail = feed.orderedIds.slice(-KEYBOARD_WALK_ROWS, -1).reverse();
    for (const id of tail) {
      fireEvent.keyDown(shell, { key: "ArrowUp", bubbles: false });
      expect(focusedNotificationId()).toBe(id);
    }
    expect(entriesWithin(shell).length).toBeLessThan(MOUNTED_ENTRY_LIMIT);

    fireEvent.keyDown(shell, { key: "End", bubbles: false });
    fireEvent.keyDown(shell, { key: "ArrowDown", bubbles: false });
    expect(focusedNotificationId()).toBe(feed.orderedIds[0]);
    fireEvent.keyDown(shell, { key: "ArrowUp", bubbles: false });
    expect(focusedNotificationId()).toBe(lastId);
    fireEvent.keyDown(shell, { key: "Home", bubbles: false });
    expect(focusedNotificationId()).toBe(feed.orderedIds[0]);
  });

  it("walks off the last Attention row, unmounted at the start, onto the first Recent row", async () => {
    const feed = seedCenter(BOUNDARY_ATTENTION_ROWS, BOUNDARY_RECENT_ROWS, {
      recentCursor: null,
      attentionCursor: null,
    });
    renderCenter();

    const shell = await screen.findByTestId("notifications-popover");
    const lastAttentionId = feed.orderedIds[BOUNDARY_ATTENTION_ROWS - 1];
    expect(
      shell.querySelector(
        `[data-notification-id="${CSS.escape(lastAttentionId)}"]`,
      ),
    ).toBeNull();

    for (const id of feed.orderedIds.slice(0, BOUNDARY_ATTENTION_ROWS)) {
      fireEvent.keyDown(shell, { key: "ArrowDown", bubbles: false });
      expect(focusedNotificationId()).toBe(id);
    }
    // The walk scrolled Recent's first row out of the document, so the next
    // step focuses a row that has to be mounted first.
    const firstRecentId = feed.orderedIds[BOUNDARY_ATTENTION_ROWS];
    expect(
      shell.querySelector(
        `[data-notification-id="${CSS.escape(firstRecentId)}"]`,
      ),
    ).toBeNull();
    for (const id of feed.orderedIds.slice(BOUNDARY_ATTENTION_ROWS)) {
      fireEvent.keyDown(shell, { key: "ArrowDown", bubbles: false });
      expect(focusedNotificationId()).toBe(id);
    }
  });

  it("keeps load-more on buttons, and scrolling the long feed does not fetch", async () => {
    bindHostClient();
    const attentionCursorValue = attentionCursor(
      NOW - (ATTENTION_COUNT - 1),
      "fail-0749",
    );
    const recentCursorValue = chronologicalCursor(
      NOW - 100_000 - (RECENT_COUNT - 1),
      "done-0749",
    );
    seedLongCenter({
      recentCursor: recentCursorValue,
      attentionCursor: attentionCursorValue,
    });
    const pendingPages: Array<
      (page: {
        readonly entries: ReadonlyArray<HostNotificationEntry>;
        readonly nextCursor: null;
      }) => void
    > = [];
    hostRequestMock.mockImplementation((method: string) => {
      if (method === "host.notifications.list") {
        return new Promise((resolve) => {
          pendingPages.push(resolve);
        });
      }
      return Promise.resolve({});
    });
    renderCenter();

    const popover = await screen.findByTestId("notifications-popover");
    expectMountedBound(popover);
    const attentionLabel = within(popover).getByText("Needs attention", {
      exact: true,
    });
    const attentionSection = attentionLabel.closest("section");
    if (attentionSection === null) throw new Error("missing attention section");
    const attentionList = attentionSection.querySelector("ul");
    if (attentionList === null) throw new Error("missing attention list");
    const loadAttention = within(popover).getByTestId(
      "notifications-load-more-attention",
    );
    expect(loadAttention.tagName).toBe("BUTTON");
    expect(loadAttention.textContent).toContain("Load more attention");
    expect(attentionSection.contains(loadAttention)).toBe(true);
    expect(follows(attentionList, loadAttention)).toBe(true);

    const scrollport = expectScrollportMeasured(popover);
    const loadOlder = within(popover).getByTestId("notifications-load-older");
    expect(loadOlder.tagName).toBe("BUTTON");
    expect(loadOlder.textContent).toContain("Load older activity");
    const footer = loadOlder.closest("footer");
    if (footer === null) throw new Error("missing older footer");
    expect(scrollport.contains(loadOlder)).toBe(false);
    expect(follows(scrollport, footer)).toBe(true);

    const callsBeforeScroll = listRequestCount();
    scrollport.scrollTop = 240;
    fireEvent.scroll(scrollport);
    expect(listRequestCount()).toBe(callsBeforeScroll);

    fireEvent.click(loadAttention);
    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith("host.notifications.list", {
        filter: "attention",
        limit: HOST_PAGE_LIMIT,
        cursor: attentionCursorValue,
      });
    });
    fireEvent.click(loadOlder);
    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith("host.notifications.list", {
        filter: "recent",
        limit: HOST_PAGE_LIMIT,
        cursor: recentCursorValue,
      });
    });
    await act(async () => {
      for (const resolvePage of pendingPages) {
        resolvePage({ entries: [], nextCursor: null });
      }
      await Promise.resolve();
    });
  });

  it("marks a tapped row read and navigates to its epic", async () => {
    const captured: TargetCapture = {
      epicId: null,
      tabId: null,
      focusArtifactId: null,
      focusThreadId: null,
    };
    const onNavigate = vi.fn();
    const router = buildRouterWithCapture(captured, onNavigate);

    openNotificationsStream(
      reconnectEngine,
      (callbacks) => {
        act(() => {
          seedEntries(callbacks, [
            threadEntry("route-1", "epic-xyz", "art-7", "thread-9"),
          ]);
        });
        return { applyUpdate: () => {}, close: () => {} };
      },
      null,
    );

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
      useNotificationsStore
        .getState()
        .entries.find((item) => item.id === "route-1")?.readAt,
    ).toBeTypeOf("number");
  });
});
