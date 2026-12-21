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
import { domMax, LazyMotion } from "motion/react";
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
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { NotificationsPopover } from "@/components/notifications/notifications-popover";
import {
  NEEDS_YOU_ROW_ESTIMATE_PX,
  NEEDS_YOU_WINDOW_THRESHOLD,
} from "@/lib/notifications/notification-feed-window-model";
import { collectFeedRowMetrics } from "@/hooks/notifications/use-notification-center-scroll-anchor";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import type { HostNotificationEntry } from "@traycer/protocol/host/notifications/contracts";
import { ALL_NOTIFICATION_CATEGORIES } from "@/lib/notifications/notification-category";
import { ALL_NOTIFICATION_SEVERITIES } from "@/lib/notifications/notification-severity";
import { __resetAppLocalNotificationsStoreForTests } from "@/stores/notifications/app-local-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { __resetNotificationsStoreForTests } from "@/stores/notifications/notifications-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { hostFeedId } from "@/stores/notifications/merged-notifications";

const SCROLLPORT_HEIGHT_PX = 480;
const SCROLLPORT_SCROLL_HEIGHT_PX = 20_000;
const SCROLLPORT_TEST_ID = "notifications-feed-scrollport";
const NEEDS_YOU_MOUNTED_LIMIT = 30;
const NOW = 1_700_000_000_000;
let currentScrollportHeightPx = SCROLLPORT_HEIGHT_PX;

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

interface BindingHolder {
  current: { readonly hostClient: StubHostClient } | null;
}

interface ActiveHostHolder {
  value: string | null;
}

interface DirectoryHolder {
  value: {
    findById: (hostId: string) => typeof mockLocalHostEntry | null;
  } | null;
}

const hostBindingState = vi.hoisted((): BindingHolder => ({ current: null }));
const activeHostIdRef = vi.hoisted((): ActiveHostHolder => ({ value: null }));
const directoryRef = vi.hoisted((): DirectoryHolder => ({ value: null }));

vi.mock("@/lib/host", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/host")>();
  return { ...actual, useHostBinding: () => hostBindingState.current };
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
    useHostDirectoryEntry: (hostId: string) =>
      hostId.length === 0 || directoryRef.value === null
        ? null
        : directoryRef.value.findById(hostId),
  };
});

function overrideDescriptor(
  target: object,
  property: string,
  descriptor: PropertyDescriptor,
): () => void {
  const original = Object.getOwnPropertyDescriptor(target, property);
  const next = { configurable: true, ...descriptor };
  Object.defineProperty(target, property, next);
  return () => {
    if (original === undefined) {
      Reflect.deleteProperty(target, property);
      return;
    }
    Object.defineProperty(target, property, original);
  };
}

function resolveScrollTopArg(
  args: ReadonlyArray<ScrollToOptions | number>,
): number | null {
  const first = args[0];
  if (typeof first === "object") {
    return typeof first.top === "number" ? first.top : null;
  }
  const second = args[1];
  return typeof second === "number" ? second : null;
}

function installScrollportEnvironment(): () => void {
  const proto = HTMLElement.prototype;
  const restores = [
    overrideDescriptor(proto, "offsetHeight", {
      get(this: HTMLElement): number {
        return this.dataset.testid === SCROLLPORT_TEST_ID
          ? currentScrollportHeightPx
          : 0;
      },
    }),
    overrideDescriptor(proto, "scrollHeight", {
      get(this: HTMLElement): number {
        return this.dataset.testid === SCROLLPORT_TEST_ID
          ? SCROLLPORT_SCROLL_HEIGHT_PX
          : 0;
      },
    }),
    overrideDescriptor(proto, "scrollTo", {
      writable: true,
      value(
        this: HTMLElement,
        ...args: ReadonlyArray<ScrollToOptions | number>
      ): void {
        const top = resolveScrollTopArg(args);
        if (top !== null && this.scrollTop !== top) {
          this.scrollTop = top;
          this.dispatchEvent(new Event("scroll"));
        }
      },
    }),
  ];
  return () => {
    for (let i = restores.length - 1; i >= 0; i -= 1) restores[i]();
  };
}

interface ObserverInstanceRecord {
  readonly targets: Set<Element>;
  readonly observeCalls: Element[];
  readonly unobserveCalls: Element[];
  readonly notify: () => void;
}

function installResizeObserverProbe(): {
  readonly instances: readonly ObserverInstanceRecord[];
  readonly observeCalls: Element[];
  readonly unobserveCalls: Element[];
  readonly isObserved: (target: Element) => boolean;
  readonly activeCount: () => number;
  readonly restore: () => void;
} {
  const original = globalThis.ResizeObserver;
  const instances: ObserverInstanceRecord[] = [];
  const observeCalls: Element[] = [];
  const unobserveCalls: Element[] = [];

  class ProbeResizeObserver implements ResizeObserver {
    private readonly record: ObserverInstanceRecord;
    constructor(callback: ResizeObserverCallback) {
      this.record = {
        targets: new Set<Element>(),
        observeCalls: [],
        unobserveCalls: [],
        notify: () => callback([], this),
      };
      instances.push(this.record);
    }
    observe(target: Element): void {
      observeCalls.push(target);
      this.record.observeCalls.push(target);
      this.record.targets.add(target);
    }
    unobserve(target: Element): void {
      unobserveCalls.push(target);
      this.record.unobserveCalls.push(target);
      this.record.targets.delete(target);
    }
    disconnect(): void {
      this.record.targets.clear();
    }
  }

  globalThis.ResizeObserver = ProbeResizeObserver;
  return {
    instances,
    observeCalls,
    unobserveCalls,
    isObserved: (target) => instances.some((inst) => inst.targets.has(target)),
    activeCount: () =>
      instances.reduce((sum, inst) => sum + inst.targets.size, 0),
    restore: () => {
      globalThis.ResizeObserver = original;
    },
  };
}

function createDomRect(top: number, height: number): DOMRect {
  return {
    x: 0,
    y: top,
    left: 0,
    top,
    right: 320,
    bottom: top + height,
    width: 320,
    height,
    toJSON: () => ({}),
  };
}

function installScrollAnchorRects(
  positionByFeedId: ReadonlyMap<string, number>,
): () => void {
  const proto = HTMLElement.prototype;
  return overrideDescriptor(proto, "getBoundingClientRect", {
    value(this: HTMLElement): DOMRect {
      if (this.dataset.testid === SCROLLPORT_TEST_ID) {
        return createDomRect(0, SCROLLPORT_HEIGHT_PX);
      }
      const scroller = this.closest<HTMLElement>(
        `[data-testid='${SCROLLPORT_TEST_ID}']`,
      );
      if (scroller === null) return createDomRect(0, 0);
      if (
        this.tagName === "UL" ||
        (this.parentElement?.dataset.testid === "needs-you-group" &&
          this.previousElementSibling !== null)
      ) {
        return createDomRect(-scroller.scrollTop, 0);
      }
      const feedId = this.dataset.notificationId;
      const index =
        feedId === undefined ? undefined : positionByFeedId.get(feedId);
      if (index !== undefined) {
        return createDomRect(
          index * NEEDS_YOU_ROW_ESTIMATE_PX - scroller.scrollTop,
          NEEDS_YOU_ROW_ESTIMATE_PX,
        );
      }
      return createDomRect(0, 0);
    },
  });
}

function PopoverShell(props: {
  readonly variant: "center" | "inbox";
  readonly onNavigate: () => void;
}): ReactNode {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  return (
    <NotificationsPopover
      variant={props.variant}
      onNavigate={props.onNavigate}
      headingRef={headingRef}
      shellRef={shellRef}
      shellStyle={{}}
      onFilterMenuOpenChange={() => undefined}
    />
  );
}

function buildRouter(component: () => ReactNode): AnyRouter {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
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

function padded(index: number): string {
  return index.toString().padStart(4, "0");
}

function hostEntry(
  shape: "prompt" | "failure" | "done",
  id: string,
  updatedAt: number,
  readAt: number | null,
): HostNotificationEntry {
  const base = {
    id,
    updatedAt,
    readAt,
    sourceRef: id,
    epicId: "epic-1",
    chatId: "chat-1",
  };
  if (shape === "prompt") {
    return {
      ...base,
      kind: "approval.requested",
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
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
  const outcome = shape === "failure" ? "errored" : "completed";
  return {
    ...base,
    kind: "agent.stopped",
    severity: shape,
    outcome,
    payload: {
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      agentName: "Agent",
      taskTitle: "Checkout notification title",
      outcome,
      ...(shape === "failure" ? { code: "RATE_LIMIT" } : {}),
    },
  };
}

function buildRange(
  count: number,
  make: (index: number) => HostNotificationEntry,
): HostNotificationEntry[] {
  return Array.from({ length: count }, (_unused, index) => make(index));
}

function applyHostSnapshot(
  entries: ReadonlyArray<HostNotificationEntry>,
): void {
  const attention = entries.filter(
    (entry) =>
      entry.readAt === null &&
      (entry.severity === "needs_action" || entry.severity === "failure"),
  );
  const unreadCount = entries.filter((entry) => entry.readAt === null).length;
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: attention, nextCursor: null },
    recent: { entries, nextCursor: null },
    summary: { unreadCount, attentionCount: attention.length },
  });
}

function bindHostClient(): void {
  const hostClient: StubHostClient = {
    request: hostRequestMock,
    requestWithSignal: (method, params, signal) =>
      signal.aborted
        ? Promise.reject(new Error("aborted"))
        : hostRequestMock(method, params),
    requestWithSignalRequiringHostMethodVersion: (
      method,
      params,
      signal,
      requirement,
    ) =>
      signal?.aborted === true || requirement.method.length === 0
        ? Promise.reject(new Error("aborted"))
        : hostRequestMock(method, params),
    getActiveHostId: () => mockLocalHostEntry.hostId,
    createRequesterForHostId: () => hostClient,
  };
  hostBindingState.current = { hostClient };
}

function scrollFeed(scrollport: HTMLElement, scrollTop: number): void {
  scrollport.scrollTop = scrollTop;
  fireEvent.scroll(scrollport);
}

function focusElement(element: HTMLElement): void {
  act(() => {
    element.focus();
  });
}

function updateHostSnapshot(
  entries: ReadonlyArray<HostNotificationEntry>,
): void {
  act(() => {
    applyHostSnapshot(entries);
  });
}

function queryByFeedId(root: ParentNode, feedId: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(
    `[data-notification-id="${CSS.escape(feedId)}"]`,
  );
}

function requireByFeedId(root: ParentNode, feedId: string): HTMLElement {
  const row = queryByFeedId(root, feedId);
  if (row === null) throw new Error(`missing mounted row ${feedId}`);
  return row;
}

function sectionByHeading(root: ParentNode, headingText: string): HTMLElement {
  const section = [...root.querySelectorAll("section")].find((node) => {
    const first = node.firstElementChild;
    return first !== null && first.textContent.trim() === headingText;
  });
  if (section === undefined) throw new Error(`missing section ${headingText}`);
  return section;
}

function focusedFeedId(): string | null {
  const active = document.activeElement;
  if (!(active instanceof Element)) return null;
  const row = active.closest<HTMLElement>("[data-notification-id]");
  const id = row?.dataset.notificationId;
  return id !== undefined && id.length > 0 ? id : null;
}

function resetNotificationStores(): void {
  __resetTabNavigationControllerForTesting();
  __resetHostNotificationsStoreForTests();
  __resetNotificationsStoreForTests();
  __resetAppLocalNotificationsStoreForTests();
  useNotificationsPopoverStore.setState({
    open: false,
    unreadOnly: false,
    severities: ALL_NOTIFICATION_SEVERITIES,
    categories: ALL_NOTIFICATION_CATEGORIES,
  });
}

const activeQueryClients: QueryClient[] = [];
let restoreScrollEnv: (() => void) | null = null;
let restoreObserver: (() => void) | null = null;
let restoreRects: (() => void) | null = null;
let restoreInnerHeight: (() => void) | null = null;

async function renderPopover(
  variant: "center" | "inbox",
  onNavigate: () => void,
): Promise<{
  readonly shell: HTMLElement;
  readonly scrollport: HTMLElement;
}> {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  activeQueryClients.push(qc);
  const router = buildRouter(() => (
    <PopoverShell variant={variant} onNavigate={onNavigate} />
  ));
  render(
    <LazyMotion features={domMax}>
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </LazyMotion>,
  );
  const shell = await screen.findByTestId("notifications-popover");
  return {
    shell,
    scrollport: within(shell).getByTestId(SCROLLPORT_TEST_ID),
  };
}

beforeEach(() => {
  currentScrollportHeightPx = SCROLLPORT_HEIGHT_PX;
  restoreScrollEnv = installScrollportEnvironment();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-popover", userName: "U", email: "u@example.com" },
      { userId: "user-popover", username: "U" },
      [],
    );
  hostRequestMock.mockReset();
  hostRequestMock.mockImplementation(() => Promise.resolve({}));
  hostBindingState.current = null;
  resetNotificationStores();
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
  applyHostSnapshot([]);
});

afterEach(() => {
  cleanup();
  while (activeQueryClients.length > 0) activeQueryClients.pop()?.clear();
  restoreInnerHeight?.();
  restoreInnerHeight = null;
  restoreRects?.();
  restoreRects = null;
  restoreObserver?.();
  restoreObserver = null;
  restoreScrollEnv?.();
  restoreScrollEnv = null;
  currentScrollportHeightPx = SCROLLPORT_HEIGHT_PX;
  useAuthStore.getState().setSignedOut();
  hostBindingState.current = null;
  directoryRef.value = null;
  activeHostIdRef.value = null;
  resetNotificationStores();
});

describe('NotificationsPopover desktop bell (variant="center")', () => {
  it("never observes lists, rows, or closed titles and unobserves removed siblings", async () => {
    const ro = installResizeObserverProbe();
    restoreObserver = ro.restore;

    const initialEntries = [
      ...buildRange(80, (i) =>
        hostEntry("failure", `fail-${padded(i)}`, NOW - i, null),
      ),
      ...buildRange(40, (i) =>
        hostEntry("done", `done-${padded(i)}`, NOW - i, NOW),
      ),
    ];
    applyHostSnapshot(initialEntries);

    const { scrollport } = await renderPopover("center", vi.fn());
    expect(scrollport.offsetHeight).toBe(SCROLLPORT_HEIGHT_PX);

    for (const offset of [600, 1800, 3600, 600]) scrollFeed(scrollport, offset);

    const marginObservers = ro.instances.filter(
      (inst) =>
        inst.observeCalls.includes(scrollport) &&
        inst.observeCalls.some((target) => target !== scrollport),
    );
    expect(marginObservers.length).toBeGreaterThanOrEqual(1);
    const marginForbidden = marginObservers
      .flatMap((inst) => inst.observeCalls)
      .filter((el) => {
        const testId = el.getAttribute("data-testid");
        return (
          el.tagName === "UL" ||
          testId === "notification-entry" ||
          testId === "notification-title"
        );
      });
    expect(marginForbidden).toEqual([]);
    const closedTitlesObserved = ro.observeCalls.filter(
      (el) => el.getAttribute("data-testid") === "notification-title",
    );
    expect(closedTitlesObserved).toEqual([]);
    expect(ro.activeCount()).toBeLessThan(60);

    const baselineObserved = ro.activeCount();
    updateHostSnapshot([
      hostEntry("failure", "fail-new", NOW + 50_000, null),
      ...initialEntries,
    ]);
    const arrivalsBtn = await screen.findByTestId("notifications-new-arrivals");
    await waitFor(() => {
      expect(ro.isObserved(arrivalsBtn)).toBe(true);
    });

    fireEvent.click(arrivalsBtn);
    await waitFor(() => {
      expect(screen.queryByTestId("notifications-new-arrivals")).toBeNull();
      expect(ro.unobserveCalls).toContain(arrivalsBtn);
      expect(ro.isObserved(arrivalsBtn)).toBe(false);
      expect(ro.activeCount()).toBeLessThanOrEqual(baselineObserved);
    });
  });

  it("keeps departing Attention rows inert with highlight and ArrowDown onto live neighbor", async () => {
    bindHostClient();
    const onNavigate = vi.fn();
    applyHostSnapshot([
      hostEntry("prompt", "p-1", NOW, null),
      hostEntry("failure", "f-1", NOW - 1_000, null),
    ]);

    const { shell, scrollport } = await renderPopover("center", onNavigate);
    const attention = sectionByHeading(shell, "Needs attention");
    const promptRow = requireByFeedId(attention, hostFeedId("p-1"));
    const markReadBtn = within(promptRow).getByTestId("notification-mark-read");
    focusElement(markReadBtn);
    expect(document.activeElement).toBe(markReadBtn);
    fireEvent.click(markReadBtn);

    const markReadCalls = (): ReadonlyArray<readonly [string, unknown]> =>
      hostRequestMock.mock.calls.filter(
        (call) => call[0] === "host.notifications.markRead",
      );

    const departingRow = await waitFor(() => {
      expect(markReadCalls()).toHaveLength(1);
      const recent = sectionByHeading(shell, "Recent activity");
      const row = requireByFeedId(attention, hostFeedId("p-1"));
      expect(row.getAttribute("data-notification-departing")).toBe("");
      const liveCopy = requireByFeedId(recent, hostFeedId("p-1"));
      expect(
        within(liveCopy).getByTestId("notification-relocation-highlight"),
      ).not.toBeNull();
      return row;
    });
    expect(departingRow.className.split(" ")).toContain("pointer-events-none");
    expect(document.activeElement).toBe(departingRow);

    const liveCopy = requireByFeedId(
      sectionByHeading(shell, "Recent activity"),
      hostFeedId("p-1"),
    );
    const restoreMetricsRects = overrideDescriptor(
      HTMLElement.prototype,
      "getBoundingClientRect",
      {
        value(this: HTMLElement): DOMRect {
          if (this === scrollport) {
            return createDomRect(0, SCROLLPORT_HEIGHT_PX);
          }
          if (this === departingRow) return createDomRect(12, 76);
          if (this === liveCopy) return createDomRect(184, 76);
          return createDomRect(0, 0);
        },
      },
    );
    restoreRects = restoreMetricsRects;
    expect(collectFeedRowMetrics(scrollport).get(hostFeedId("p-1"))).toEqual({
      offsetTopPx: 184,
      heightPx: 76,
    });
    restoreMetricsRects();
    restoreRects = null;

    const nestedBtn = departingRow.querySelector("button");
    if (nestedBtn === null) throw new Error("missing nested button");
    expect(nestedBtn.tabIndex).toBe(-1);
    expect(nestedBtn.getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(departingRow);
    fireEvent.click(nestedBtn);
    fireEvent.keyDown(departingRow, { key: "Enter" });
    fireEvent.keyDown(departingRow, { key: " " });
    fireEvent.keyDown(nestedBtn, { key: "Enter" });
    expect(onNavigate).not.toHaveBeenCalled();
    expect(markReadCalls()).toHaveLength(1);

    fireEvent.keyDown(shell, { key: "ArrowDown" });
    expect(focusedFeedId()).toBe(hostFeedId("f-1"));
    const active = document.activeElement;
    expect(active?.hasAttribute("data-notification-departing")).toBe(false);
  });

  it("retains focused row across virtual scroll in center and steps to next logical row", async () => {
    applyHostSnapshot([
      ...buildRange(60, (i) =>
        hostEntry("failure", `fail-${padded(i)}`, NOW - i, null),
      ),
      ...buildRange(60, (i) =>
        hostEntry("done", `done-${padded(i)}`, NOW - i, NOW),
      ),
    ]);

    const { shell, scrollport } = await renderPopover("center", vi.fn());
    const targetBtn = requireByFeedId(
      shell,
      hostFeedId("fail-0001"),
    ).querySelector("button");
    if (targetBtn === null) throw new Error("missing row button");
    focusElement(targetBtn);
    expect(document.activeElement).toBe(targetBtn);

    scrollFeed(scrollport, 4000);
    expect(shell.contains(document.activeElement)).toBe(true);
    expect(focusedFeedId()).toBe(hostFeedId("fail-0001"));
    expect(queryByFeedId(shell, hostFeedId("fail-0000"))).toBeNull();
    expect(queryByFeedId(shell, hostFeedId("fail-0010"))).toBeNull();

    fireEvent.keyDown(shell, { key: "ArrowDown" });
    expect(focusedFeedId()).toBe(hostFeedId("fail-0002"));
  });
});

describe('NotificationsPopover narrow drawer (variant="inbox")', () => {
  it("switches NeedsYouGroup across 32 <-> 33 and sibling sections without resetting nonzero scroll", async () => {
    expect(NEEDS_YOU_WINDOW_THRESHOLD).toBe(32);
    const prompts32 = buildRange(NEEDS_YOU_WINDOW_THRESHOLD, (i) =>
      hostEntry("prompt", `prompt-${padded(i)}`, NOW + 10_000 - i, null),
    );
    const positionByFeedId = new Map(
      prompts32.map((entry, index) => [hostFeedId(entry.id), index] as const),
    );
    applyHostSnapshot(prompts32);
    restoreRects = installScrollAnchorRects(positionByFeedId);

    const { shell, scrollport } = await renderPopover("inbox", vi.fn());
    const group = within(shell).getByTestId("needs-you-group");
    expect(
      within(group).getByText("Needs you · 32", { exact: true }),
    ).not.toBeNull();
    expect(within(group).getAllByTestId("needs-you-item")).toHaveLength(32);
    expect(group.querySelectorAll('div[aria-hidden="true"]')).toHaveLength(0);

    const btn = requireByFeedId(group, hostFeedId("prompt-0002"));
    focusElement(btn);
    scrollFeed(scrollport, 1400);
    expect(scrollport.scrollTop).toBe(1400);
    expect(document.activeElement).toBe(btn);

    const prompts33 = [
      ...prompts32,
      hostEntry("prompt", "prompt-0032", NOW + 10_000 - 32, null),
    ];
    updateHostSnapshot(prompts33);
    expect(
      within(group).getByText("Needs you · 33", { exact: true }),
    ).not.toBeNull();
    expect(scrollport.scrollTop).toBe(1400);
    expect(document.activeElement).toBe(btn);
    expect(queryByFeedId(group, hostFeedId("prompt-0025"))).not.toBeNull();
    expect(queryByFeedId(group, hostFeedId("prompt-0008"))).toBeNull();
    expect(
      group.querySelectorAll('div[aria-hidden="true"]').length,
    ).toBeGreaterThan(0);

    updateHostSnapshot(prompts32);
    expect(
      within(group).getByText("Needs you · 32", { exact: true }),
    ).not.toBeNull();
    expect(scrollport.scrollTop).toBe(1400);
    expect(document.activeElement).toBe(btn);
    expect(queryByFeedId(group, hostFeedId("prompt-0008"))).not.toBeNull();
    expect(group.querySelectorAll('div[aria-hidden="true"]')).toHaveLength(0);

    scrollFeed(scrollport, 950);
    expect(scrollport.scrollTop).toBe(950);
    updateHostSnapshot(prompts33);
    expect(scrollport.scrollTop).toBe(950);
    expect(document.activeElement).toBe(btn);
    expect(queryByFeedId(group, hostFeedId("prompt-0017"))).not.toBeNull();
    expect(queryByFeedId(group, hostFeedId("prompt-0000"))).toBeNull();

    updateHostSnapshot([
      ...prompts33,
      hostEntry("failure", "fail-first", NOW + 1, null),
    ]);
    requireByFeedId(
      sectionByHeading(shell, "Updates"),
      hostFeedId("fail-first"),
    );
    expect(scrollport.scrollTop).toBe(950);
    expect(document.activeElement).toBe(btn);

    cleanup();
    const reopened = await renderPopover("inbox", vi.fn());
    expect(reopened.scrollport.scrollTop).toBe(0);
  });

  it("windows 160 prompts in Needs you, pins scrolled focus, and walks into Updates", async () => {
    applyHostSnapshot([
      ...buildRange(160, (i) =>
        hostEntry("prompt", `prompt-${padded(i)}`, NOW + 10_000 - i, null),
      ),
      ...buildRange(10, (i) =>
        hostEntry("failure", `fail-${padded(i)}`, NOW - i, null),
      ),
      ...buildRange(10, (i) =>
        hostEntry("done", `done-${padded(i)}`, NOW - 10_000 - i, NOW),
      ),
    ]);

    const { shell, scrollport } = await renderPopover("inbox", vi.fn());
    const group = within(shell).getByTestId("needs-you-group");
    expect(
      within(group).getByText("Needs you · 160", { exact: true }),
    ).not.toBeNull();
    expect(within(group).getAllByTestId("needs-you-item").length).toBeLessThan(
      NEEDS_YOU_MOUNTED_LIMIT,
    );

    scrollFeed(scrollport, 4000);
    expect(queryByFeedId(group, hostFeedId("prompt-0071"))).not.toBeNull();
    expect(within(group).getAllByTestId("needs-you-item").length).toBeLessThan(
      NEEDS_YOU_MOUNTED_LIMIT,
    );

    scrollFeed(scrollport, 8800);
    expect(queryByFeedId(group, hostFeedId("prompt-0159"))).not.toBeNull();
    expect(within(group).getAllByTestId("needs-you-item").length).toBeLessThan(
      NEEDS_YOU_MOUNTED_LIMIT,
    );

    scrollFeed(scrollport, 0);
    const pinnedBtn = requireByFeedId(group, hostFeedId("prompt-0002"));
    focusElement(pinnedBtn);
    expect(document.activeElement).toBe(pinnedBtn);

    scrollFeed(scrollport, 4000);
    expect(document.activeElement).toBe(pinnedBtn);
    expect(queryByFeedId(group, hostFeedId("prompt-0001"))).toBeNull();
    expect(queryByFeedId(group, hostFeedId("prompt-0010"))).toBeNull();

    fireEvent.keyDown(shell, { key: "ArrowDown" });
    expect(focusedFeedId()).toBe(hostFeedId("prompt-0003"));
    fireEvent.keyDown(shell, { key: "End" });
    expect(focusedFeedId()).toBe(hostFeedId("done-0009"));
    fireEvent.keyDown(shell, { key: "Home" });
    expect(focusedFeedId()).toBe(hostFeedId("prompt-0000"));

    scrollFeed(scrollport, 8800);
    focusElement(requireByFeedId(group, hostFeedId("prompt-0159")));
    fireEvent.keyDown(shell, { key: "ArrowDown" });
    expect(focusedFeedId()).toBe(hostFeedId("fail-0000"));
    const updates = sectionByHeading(shell, "Updates");
    expect(updates.contains(document.activeElement)).toBe(true);
  });

  it("re-captures visible anchor after top anchor unmounts and compensates scrollTop on top insertion", async () => {
    const prompts = buildRange(160, (i) =>
      hostEntry("prompt", `prompt-${padded(i)}`, NOW + 10_000 - i, null),
    );
    const positionByFeedId = new Map<string, number>();
    prompts.forEach((entry, index) => {
      positionByFeedId.set(hostFeedId(entry.id), index);
    });
    applyHostSnapshot(prompts);

    restoreRects = installScrollAnchorRects(positionByFeedId);
    const { shell, scrollport } = await renderPopover("inbox", vi.fn());

    scrollFeed(scrollport, 4000);
    expect(queryByFeedId(shell, hostFeedId("prompt-0000"))).toBeNull();
    const visibleBefore = requireByFeedId(shell, hostFeedId("prompt-0071"));
    const topBefore = visibleBefore.getBoundingClientRect().top;

    const syncEntries = (next: ReadonlyArray<HostNotificationEntry>): void => {
      positionByFeedId.clear();
      next.forEach((entry, index) => {
        positionByFeedId.set(hostFeedId(entry.id), index);
      });
      updateHostSnapshot(next);
    };
    const topOf = (id: string): number =>
      requireByFeedId(shell, hostFeedId(id)).getBoundingClientRect().top;

    const withOne = [
      hostEntry("prompt", "prompt-new-1", NOW + 50_000, null),
      ...prompts,
    ];
    syncEntries(withOne);
    expect(scrollport.scrollTop).toBe(4000 + NEEDS_YOU_ROW_ESTIMATE_PX);
    expect(topOf("prompt-0071")).toBe(topBefore);

    const withTwo = [
      hostEntry("prompt", "prompt-new-2", NOW + 60_000, null),
      ...withOne,
    ];
    syncEntries(withTwo);
    expect(scrollport.scrollTop).toBe(4000 + 2 * NEEDS_YOU_ROW_ESTIMATE_PX);
    expect(topOf("prompt-0071")).toBe(topBefore);

    const kept = withTwo.filter(
      (entry) => entry.id !== "prompt-0000" && entry.id !== "prompt-0071",
    );
    syncEntries(kept);
    expect(scrollport.scrollTop).toBe(4000 + NEEDS_YOU_ROW_ESTIMATE_PX);
    expect(topOf("prompt-0072")).toBe(topBefore);
  });

  it("caps initial drawer virtualizers by window.innerHeight before Popper sets trigger height", async () => {
    const heightDesc = { value: 600 };
    restoreInnerHeight = overrideDescriptor(window, "innerHeight", heightDesc);
    const ro = installResizeObserverProbe();
    restoreObserver = ro.restore;

    applyHostSnapshot([
      ...buildRange(160, (i) =>
        hostEntry("prompt", `prompt-${padded(i)}`, NOW + 10_000 - i, null),
      ),
      ...buildRange(80, (i) =>
        hostEntry("done", `done-${padded(i)}`, NOW - i, NOW),
      ),
    ]);

    currentScrollportHeightPx = 14_000;
    const { shell, scrollport } = await renderPopover("inbox", vi.fn());
    expect(scrollport.offsetHeight).toBe(14_000);
    expect(shell.className).toContain(
      "max-h-(--radix-popover-content-available-height,100dvh)",
    );

    const group = within(shell).getByTestId("needs-you-group");
    const countPrompts = (): number =>
      within(group).getAllByTestId("needs-you-item").length;
    const countEntries = (): number =>
      shell.querySelectorAll('[data-testid="notification-entry"]').length;

    expect(countPrompts()).toBeLessThan(NEEDS_YOU_MOUNTED_LIMIT);
    expect(countEntries()).toBeLessThan(NEEDS_YOU_MOUNTED_LIMIT);
    expect(ro.observeCalls.length).toBeLessThan(80);

    currentScrollportHeightPx = 548;
    act(() => {
      for (const inst of ro.instances) {
        if (inst.targets.has(scrollport)) inst.notify();
      }
    });
    expect(scrollport.offsetHeight).toBe(548);
    expect(countPrompts()).toBeLessThan(NEEDS_YOU_MOUNTED_LIMIT);
    expect(countEntries()).toBeLessThan(NEEDS_YOU_MOUNTED_LIMIT);
    fireEvent.keyDown(shell, { key: "End" });
    expect(focusedFeedId()).toBe(hostFeedId("done-0079"));
    fireEvent.keyDown(shell, { key: "Home" });
    expect(focusedFeedId()).toBe(hostFeedId("prompt-0000"));
  });

  it("hides Needs you prompts in the drawer when Needs action is unchecked", async () => {
    applyHostSnapshot([
      hostEntry("prompt", "prompt-1", NOW, null),
      hostEntry("done", "done-1", NOW - 100, null),
    ]);

    const { shell } = await renderPopover("inbox", vi.fn());
    expect(within(shell).getByTestId("needs-you-group")).not.toBeNull();

    act(() => {
      useNotificationsPopoverStore.getState().toggleSeverity("needs_action");
    });

    await waitFor(() => {
      expect(within(shell).queryByTestId("needs-you-group")).toBeNull();
    });
    expect(
      [
        ...shell.querySelectorAll<HTMLElement>(
          '[data-testid="notification-entry"]',
        ),
      ].map((el) => el.dataset.notificationId),
    ).toEqual([hostFeedId("done-1")]);
  });
});
