/**
 * `SideStripNavRows`: the Notifications row (one count in a neutral badge,
 * collapsed badge, admission gate) and the All tasks row (shortcut, active
 * state), plus the Tasks label above the rows. Mounted through the real
 * `SideTabStrip` so `ColumnEdgeContext`, the popover store and the real
 * host-notifications pipeline are exactly what production wires, inside the
 * phone shell: these rows lead its open tabs, and the desktop task list draws
 * none of them.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  HostNotificationEntryV23,
  HostNotificationsSummaryV110,
} from "@traycer/protocol/host/notifications/contracts";
import {
  MobileExpandedStripFitsContext,
  MobileStripFormContext,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { MobileStripFormScope } from "@/components/layout/tabs/mobile-strip-form-scope";
import { setMobileApp, setPhoneLayoutOnly } from "@/lib/mobile-app";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { visibleSpinnerFrames } from "@/components/ui/__tests__/visible-spinner-frames";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  hostRpcRegistry,
  HostRuntimeProvider,
  type HostRpcRegistry,
} from "@/lib/host";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { DEFAULT_ARRANGEMENT } from "@/lib/layout/layout-arrangement";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import {
  resetSkillBell,
  seedSkillBell,
} from "@/components/notifications/__tests__/skill-bell-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import {
  useSideStripCollapsed,
  useSideTabStripStore,
} from "@/stores/layout/side-tab-strip-store";
import { useTitleBarDragStore } from "@/stores/layout/title-bar-drag-store";
import { __resetAppLocalNotificationsStoreForTests } from "@/stores/notifications/app-local-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
} from "@/stores/notifications/host-notifications-store";
import { __resetNotificationsStoreForTests } from "@/stores/notifications/notifications-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { DEFAULT_NOTIFICATION_NOTIFY } from "@/lib/notifications/notification-notify";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";

installTabSyncCoordinator({ readyPromise: Promise.resolve() });

function createRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://example.com",
    authnBaseUrl: "https://auth.example.com",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function makeMessengerFactory(): (args: {
  registry: HostRpcRegistry;
}) => IHostMessenger<HostRpcRegistry> {
  return (args) =>
    new MockHostMessenger<HostRpcRegistry>({
      registry: args.registry,
      requestId: () => "req-1",
      handlers: {
        "host.status": () =>
          Promise.resolve({
            ready: true,
            hostVersion: "1.2.3",
            protocolVersion: { major: 1, minor: 0 },
            busy: false,
            busySessionCount: 0,
            updateProgress: null,
            busyBreakdown: null,
            updateOperation: null,
            updateTransaction: null,
            storeFormats: null,
            install: null,
            processMemory: null,
            crossHostMessaging: null,
            sessions: null,
            updatesExternallyManaged: null,
            previousExit: null,
            recordsHub: false,
          }),
      },
    });
}

function renderHarness(tree: ReactNode): void {
  const runnerHost = createRunnerHost();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={makeMessengerFactory()}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: [] })
            }
            fallback={<div data-testid="runtime-fallback">…</div>}
          >
            <TooltipProvider>{tree}</TooltipProvider>
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
}

function resetSharedState(): void {
  useSettingsStore.setState({
    notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
  });
  __resetTabNavigationControllerForTesting();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSideTabStripStore.setState({ widthPx: 240, collapsed: false });
  // Tabs only, the view the Layered cases are written about; the shipped
  // strip lists the agents too, and `activateActivityView` picks that one.
  useLayoutStore.setState({
    ...DEFAULT_LAYOUT_SNAPSHOT,
    arrangement: { ...DEFAULT_ARRANGEMENT, sideStripView: "layered" },
  });
  useLayoutStore.getState().setRegionValues("homeTab", { shown: "hidden" });
  useTitleBarDragStore.setState({ suppressors: new Set() });
  useNotificationsPopoverStore.getState().setOpen(false);
  __resetNotificationsStoreForTests();
  __resetHostNotificationsStoreForTests();
  __resetAppLocalNotificationsStoreForTests();
  resetSkillBell();
  useKeybindingStore.getState().resetAll();
  window.localStorage.clear();
}

function signIn(): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: "test-user",
      userName: "Ada Lovelace",
      email: "ada@example.com",
    },
    { userId: "test-user", username: "Ada Lovelace" },
    [],
  );
}

function approvalEntry(
  id: string,
  updatedAt: number,
): HostNotificationEntryV23 {
  return {
    id,
    updatedAt,
    readAt: null,
    kind: "approval.requested",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: `epic-${id}`,
    chatId: "chat-1",
    payload: {
      kind: "approval",
      epicId: `epic-${id}`,
      chatId: "chat-1",
      chatTitle: "Deploy checkout fix",
      taskTitle: "Deploy checkout fix",
      approvalId: id,
    },
  };
}

function roleChangedEntry(id: string): HostNotificationFeedEntry {
  return {
    id,
    updatedAt: 10,
    readAt: null,
    kind: "team.role.changed",
    sourceRef: id,
    severity: "info",
    outcome: "completed",
    epicId: null,
    chatId: null,
    payload: {
      kind: "team_role_changed",
      environmentId: "env-1",
      teamName: "Acme",
      from: "editor",
      to: "admin",
    },
  };
}

/** Seeds the host feed with `count` unresolved approvals, each in a task of
 * its own, driving both the unread and the needs-you counts at once (a fresh
 * prompt is unread by construction). */
function seedApprovals(count: number): void {
  seedFeed(count, count);
}

/** Seeds `needsYou` unresolved approvals, a task each, under a summary of `unread` unread. */
function seedFeed(needsYou: number, unread: number): void {
  const entries = Array.from({ length: needsYou }, (_unused, index) =>
    approvalEntry(`approval-${index}`, 10 + index),
  );
  act(() => {
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries, nextCursor: null },
      recent: { entries, nextCursor: null },
      summary: { unreadCount: unread, attentionCount: needsYou },
    });
  });
}

/** Vertical, expanded, Activity: the one arrangement `useLiveAgentsInStrip` admits. */
function activateActivityView(): void {
  act(() => {
    useLayoutStore.setState({
      arrangement: {
        ...DEFAULT_ARRANGEMENT,
        tabStripPlacement: "left",
        sideStripView: "activity",
      },
    });
  });
}

function openEpicTabs(names: ReadonlyArray<string>): void {
  const refs = names.map((name): TabRef => {
    const id = `e-${name.toLowerCase().replaceAll(" ", "-")}`;
    useEpicCanvasStore.getState().seedEpic(id, { tabId: id, name }, []);
    return { kind: "epic", id };
  });
  const firstRef = refs.at(0);
  useTabsStore.setState({
    version: 2,
    items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
    activeItemId: firstRef === undefined ? null : tabItemId(firstRef),
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
}

/**
 * The phone shell at a width that fits the expanded strip, as
 * `MobileStripFormScope` answers it there: the stored choice picks the
 * expanded strip or the rail, and the toggle switches between them.
 */
function PhoneShellWithRoom(props: {
  readonly children: ReactNode;
}): ReactNode {
  const collapsed = useSideStripCollapsed();
  return (
    <MobileStripFormContext.Provider value={collapsed ? "rail" : "expanded"}>
      <MobileExpandedStripFitsContext.Provider value>
        {props.children}
      </MobileExpandedStripFitsContext.Provider>
    </MobileStripFormContext.Provider>
  );
}

function renderStrip(edge: "left" | "right"): void {
  renderHarness(
    <WindowsBridgeContext.Provider value={{ bridge: null, hasHydrated: true }}>
      <PhoneShellWithRoom>
        <SideTabStrip edge={edge} ownsTitleBar={false} />
      </PhoneShellWithRoom>
    </WindowsBridgeContext.Provider>,
  );
}

describe("SideStripNavRows", () => {
  beforeEach(() => {
    resetSharedState();
    signIn();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    resetSharedState();
  });

  describe("in the phone shell's expanded strip", () => {
    it("hides the Inbox row when auth does not admit the local plane, keeping All tasks", async () => {
      useAuthStore.getState().setSignedOut();
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      expect(screen.queryByTestId("side-strip-inbox")).toBeNull();
      expect(screen.getByTestId("side-strip-all-tasks")).toBeTruthy();
    });

    it("keeps the drawer anchor after the Inbox trigger in DOM order (regression pin)", async () => {
      // Radix reports a PopoverAnchor only when it changes; placed before the
      // trigger, the anchor measured the trigger's own detached remount
      // instead of the strip's box (see side-strip-nav-rows.tsx).
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      const trigger = screen.getByTestId("side-strip-inbox");
      const anchor = screen.getByTestId("inbox-drawer-anchor");
      expect(
        trigger.compareDocumentPosition(anchor) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
    });

    it("gives the inbox drawer the viewport height fallback while keeping PopoverContent max-h", async () => {
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      act(() => {
        useNotificationsPopoverStore.getState().setOpen(true);
      });
      const drawer = await screen.findByTestId("side-strip-inbox-drawer");
      expect(drawer.className).toContain(
        "h-(--radix-popover-trigger-height,100dvh)",
      );
      expect(drawer.className).toContain(
        "max-h-(--radix-popover-content-available-height)",
      );
    });

    it("Layered view: unread with nothing to count is a dot, and the neutral pill is the Needs you task count", async () => {
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      expect(screen.queryByTestId("side-strip-inbox-count")).toBeNull();
      expect(screen.queryByTestId("side-strip-inbox-quiet-dot")).toBeNull();

      seedFeed(0, 3);
      expect(screen.getByTestId("side-strip-inbox-quiet-dot")).toBeTruthy();
      expect(screen.queryByTestId("side-strip-inbox-count")).toBeNull();

      // The pill says Needs you, so it never carries the unread total.
      seedFeed(2, 5);
      const needsYou = screen.getByTestId("side-strip-inbox-count");
      expect(needsYou.textContent).toBe("2");
      expect(needsYou.dataset.needsYou).toBe("true");
      expect(needsYou.dataset.variant).toBe("muted");
      expect(screen.queryByTestId("side-strip-inbox-quiet-dot")).toBeNull();
    });

    it("Layered view: with no task waiting, failures keep a count, in the same neutral badge, over the unread total", async () => {
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      // Two failures to attend to, five unread, nothing waiting on the person.
      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries: [], nextCursor: null },
          recent: { entries: [], nextCursor: null },
          summary: { unreadCount: 5, attentionCount: 2 },
        });
      });

      const pill = screen.getByTestId("side-strip-inbox-count");
      expect(pill.textContent).toBe("2");
      expect(pill.dataset.tone).toBe("attention");
      expect(pill.dataset.needsYou).toBe("false");
      expect(pill.dataset.variant).toBe("muted");
      expect(
        screen.getByTestId("side-strip-inbox").getAttribute("aria-label"),
      ).toBe("Notifications, 2 need attention");
    });

    it("Activity view: with no task waiting, the pill is the attention count in the same neutral badge, as in the Layered view", async () => {
      activateActivityView();
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries: [], nextCursor: null },
          recent: { entries: [], nextCursor: null },
          summary: { unreadCount: 5, attentionCount: 2 },
        });
      });

      const pill = screen.getByTestId("side-strip-inbox-count");
      expect(pill.textContent).toBe("2");
      expect(pill.dataset.tone).toBe("attention");
      expect(pill.dataset.variant).toBe("muted");
    });

    it("expanded: draws no unavailable indicator beside a count, and still names the state", async () => {
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");
      seedApprovals(2);
      // The summary goes stale; the waiting prompts it filed stay, and stay
      // counted unread.
      act(() => {
        useHostNotificationsStore.getState().markSummaryUnknown();
      });

      expect(screen.getByTestId("side-strip-inbox-count").textContent).toBe(
        "2",
      );
      expect(
        screen.queryByTestId("side-strip-inbox-unknown-indicator"),
      ).toBeNull();
      expect(
        screen.getByTestId("side-strip-inbox").getAttribute("aria-label"),
      ).toBe("Notifications, 2 need you, status unavailable");
    });

    it("says an unread prompt's task once, though its task and its row are both counted", async () => {
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      // One approval drives the task in the amber count and its unread row in
      // the failures' count.
      seedApprovals(1);

      const row = screen.getByRole("button", {
        name: "Notifications, 1 needs you",
      });
      const pill = within(row).getByTestId("side-strip-inbox-count");
      expect(pill.textContent).toBe("1");
    });

    it("does not label an unread Needs action row when that kind is switched off", async () => {
      useSettingsStore.setState({
        notificationNotify: {
          ...DEFAULT_NOTIFICATION_NOTIFY,
          needs_action: false,
        },
      });
      const entry = approvalEntry("muted-approval", 10);
      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries: [entry], nextCursor: null },
          recent: { entries: [entry], nextCursor: null },
          summary: {
            unreadCount: 1,
            attentionCount: 1,
            bySeverity: {
              info: { unread: 0, attention: 0 },
              needs_action: { unread: 1, attention: 1 },
              failure: { unread: 0, attention: 0 },
              done: { unread: 0, attention: 0 },
            },
          } satisfies HostNotificationsSummaryV110,
        });
      });
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      expect(screen.queryByTestId("side-strip-inbox-count")).toBeNull();
      expect(screen.queryByTestId("side-strip-inbox-quiet-dot")).toBeNull();
      expect(
        screen.queryByTestId("side-strip-inbox-attention-badge"),
      ).toBeNull();
      expect(
        screen.getByTestId("side-strip-inbox").getAttribute("aria-label"),
      ).toBe("Notifications");
    });

    it("labels an enabled Info row as unread activity without using the unread total", async () => {
      useSettingsStore.setState({
        notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, info: true },
      });
      const entry = roleChangedEntry("info-role-change");
      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries: [], nextCursor: null },
          recent: { entries: [entry], nextCursor: null },
          summary: {
            unreadCount: 1,
            attentionCount: 0,
            bySeverity: {
              info: { unread: 1, attention: 0 },
              needs_action: { unread: 0, attention: 0 },
              failure: { unread: 0, attention: 0 },
              done: { unread: 0, attention: 0 },
            },
          } satisfies HostNotificationsSummaryV110,
        });
      });
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      expect(screen.queryByTestId("side-strip-inbox-count")).toBeNull();
      expect(screen.getByTestId("side-strip-inbox-quiet-dot")).toBeTruthy();
      expect(
        screen.getByTestId("side-strip-inbox").getAttribute("aria-label"),
      ).toBe("Notifications, unread activity");
    });

    it("hides the unavailable indicator once the host summary is known and clear", async () => {
      seedApprovals(0);
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      expect(
        screen.queryByTestId("side-strip-inbox-unknown-indicator"),
      ).toBeNull();
      expect(
        screen.getByTestId("side-strip-inbox").getAttribute("aria-label"),
      ).toBe("Notifications");
    });

    describe("over waiting skill rows and changed-without-approval lines", () => {
      beforeEach(() => {
        useSettingsStore.setState({
          notificationNotify: { ...DEFAULT_NOTIFICATION_NOTIFY, info: true },
        });
      });

      it.each([
        {
          mix: "waiting rows only",
          decisions: 1,
          notices: 0,
          failures: 0,
          label: "Notifications, unread activity",
          count: null,
          tone: null,
          quietDot: true,
        },
        {
          mix: "waiting rows and failures",
          decisions: 1,
          notices: 0,
          failures: 2,
          label: "Notifications, 2 need attention",
          count: "2",
          tone: "attention",
          quietDot: false,
        },
        {
          mix: "lines only",
          decisions: 0,
          notices: 2,
          failures: 0,
          label: "Notifications, unread activity",
          count: null,
          tone: null,
          quietDot: true,
        },
        {
          mix: "waiting rows, lines and a failure",
          decisions: 1,
          notices: 2,
          failures: 1,
          label: "Notifications, 1 needs attention",
          count: "1",
          tone: "attention",
          quietDot: false,
        },
        {
          mix: "none",
          decisions: 0,
          notices: 0,
          failures: 0,
          label: "Notifications",
          count: null,
          tone: null,
          quietDot: false,
        },
      ])(
        "$mix: says $label, with the count $count in $tone and a quiet dot $quietDot",
        async ({
          decisions,
          notices,
          failures,
          label,
          count,
          tone,
          quietDot,
        }) => {
          // A known summary: an unknown one adds "status unavailable" to the label.
          act(() => {
            useHostNotificationsStore.getState().applySnapshot({
              attention: { entries: [], nextCursor: null },
              recent: { entries: [], nextCursor: null },
              summary: { unreadCount: 0, attentionCount: failures },
            });
          });
          seedSkillBell("test-user", { decisions, notices });
          renderStrip("left");
          await screen.findByTestId("side-tab-strip");

          const row = screen.getByRole("button", { name: label });
          const pill = within(row).queryByTestId("side-strip-inbox-count");
          expect(pill?.textContent ?? null).toBe(count);
          expect(pill?.dataset.tone ?? null).toBe(tone);
          expect(
            within(row).queryByTestId("side-strip-inbox-quiet-dot") !== null,
          ).toBe(quietDot);
        },
      );

      it("counts only the tasks in amber when lines wait beside them", async () => {
        renderStrip("left");
        await screen.findByTestId("side-tab-strip");
        seedApprovals(3);
        act(() => {
          seedSkillBell("test-user", { decisions: 0, notices: 2 });
        });

        const row = screen.getByRole("button", {
          name: "Notifications, 3 need you",
        });
        const pill = within(row).getByTestId("side-strip-inbox-count");
        expect(pill.textContent).toBe("3");
        expect(pill.dataset.tone).toBe("needs-you");
      });
    });

    it("shows the All tasks shortcut only when a binding exists", async () => {
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      const chord = useKeybindingStore.getState().bindings["app.history.open"];
      if (chord === null) throw new Error("expected a default binding");
      expect(screen.getByTestId("side-strip-all-tasks").textContent).toBe(
        `All tasks${formatChordForDisplay(chord)}`,
      );
    });

    it("hides the All tasks shortcut text once its binding is cleared", async () => {
      useKeybindingStore.getState().clearBinding("app.history.open");
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      const row = screen.getByTestId("side-strip-all-tasks");
      expect(row.textContent).toBe("All tasks");
    });
  });

  describe("in the phone shell's rail", () => {
    it("collapsed: shows one amber corner badge sized by the Needs you task count", async () => {
      useSideTabStripStore.setState({ collapsed: true });
      seedApprovals(3);
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      expect(
        screen.getByTestId("side-strip-inbox-needs-you-badge").textContent,
      ).toBe("3");
      expect(screen.queryByTestId("side-strip-inbox-count")).toBeNull();
    });

    it("collapsed: with no task waiting, the corner badge is the red attention count", async () => {
      useSideTabStripStore.setState({ collapsed: true });
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries: [], nextCursor: null },
          recent: { entries: [], nextCursor: null },
          summary: { unreadCount: 5, attentionCount: 2 },
        });
      });

      expect(
        screen.getByTestId("side-strip-inbox-attention-badge").textContent,
      ).toBe("2");
      expect(
        screen.queryByTestId("side-strip-inbox-needs-you-badge"),
      ).toBeNull();
    });

    it("collapsed: unread with nothing to count is a dot in the corner", async () => {
      useSideTabStripStore.setState({ collapsed: true });
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      seedFeed(0, 3);

      expect(screen.getByTestId("side-strip-inbox-quiet-dot")).toBeTruthy();
      expect(
        screen.queryByTestId("side-strip-inbox-attention-badge"),
      ).toBeNull();
    });

    it("collapsed: waiting skill rows are a dot in the corner and no count, and beside failures the badge counts the failures alone", async () => {
      useSideTabStripStore.setState({ collapsed: true });
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");
      seedFeed(0, 0);

      act(() => {
        seedSkillBell("test-user", { decisions: 1, notices: 0 });
      });

      expect(screen.getByTestId("side-strip-inbox-quiet-dot")).toBeTruthy();
      expect(
        screen.queryByTestId("side-strip-inbox-attention-badge"),
      ).toBeNull();

      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries: [], nextCursor: null },
          recent: { entries: [], nextCursor: null },
          summary: { unreadCount: 0, attentionCount: 2 },
        });
      });

      expect(
        screen.getByTestId("side-strip-inbox-attention-badge").textContent,
      ).toBe("2");
    });

    it("collapsed: shows no badge with nothing waiting", async () => {
      useSideTabStripStore.setState({ collapsed: true });
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      expect(
        screen.queryByTestId("side-strip-inbox-needs-you-badge"),
      ).toBeNull();
    });
  });

  describe("in the phone shell's expanded strip and its rail", () => {
    it.each([
      { collapsed: false, label: "expanded" },
      { collapsed: true, label: "collapsed" },
    ])(
      "$label: shows the unavailable indicator while the bell state is unknown",
      async ({ collapsed }) => {
        useSideTabStripStore.setState({ collapsed });
        renderStrip("left");
        await screen.findByTestId("side-tab-strip");

        expect(
          screen.getByTestId("side-strip-inbox-unknown-indicator"),
        ).toBeTruthy();
        expect(
          screen.getByTestId("side-strip-inbox").getAttribute("aria-label"),
        ).toBe("Notifications, status unavailable");
      },
    );

    it("shows the Tasks label with the open task count only when expanded", async () => {
      openEpicTabs(["Alpha", "Beta"]);
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      expect(screen.getByTestId("side-strip-tasks-label").textContent).toBe(
        "Tasks2",
      );

      fireEvent.click(screen.getByTestId("side-tab-strip-collapse"));
      expect(screen.queryByTestId("side-strip-tasks-label")).toBeNull();
    });
  });
});

/**
 * The background utilities that set no colour: attachment, clip, origin,
 * repeat, size, position, image (gradients included) and blend mode, and an
 * arbitrary value typed as one of those.
 */
const NON_COLOUR_BACKGROUND =
  /^bg-(?:fixed|local|scroll|clip-|origin-|repeat|no-repeat|auto|cover|contain|size-|position-|top|bottom|center|left|right|none|linear-|radial-|conic-|gradient-|blend-|[[(](?:url\(|image:|length:|size:|position:))/;

/**
 * The resting colour fills a class list paints: its unmodified `bg-*` colour
 * utilities. A token with a `hover:` / `dark:` / `aria-*:` modifier is a
 * state's fill, not the button's, and starts with its modifier, never with
 * `bg-`; the `bg-*` utilities that paint no colour are dropped by name. jsdom
 * resolves no cascade, so the class list is the contract a stylesheet is
 * handed.
 */
function restingFillClasses(element: HTMLElement): ReadonlyArray<string> {
  return [...element.classList].filter(
    (token) => token.startsWith("bg-") && !NON_COLOUR_BACKGROUND.test(token),
  );
}

describe("SideStripNewTask (F7)", () => {
  beforeEach(() => {
    resetSharedState();
    signIn();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    resetSharedState();
  });

  describe("in the phone shell's expanded strip and its rail", () => {
    it.each([
      { collapsed: false, label: "expanded" },
      { collapsed: true, label: "collapsed" },
    ])(
      "$label: New Task is filled with the primary colour and with no other resting fill",
      async ({ collapsed }) => {
        useSideTabStripStore.setState({ collapsed });
        renderStrip("left");
        await screen.findByTestId("side-tab-strip");

        const newTask = screen.getByTestId("side-strip-new-task");
        // Exactly the primary: a second fill class would mean two answers to
        // the one question, and the cascade would pick between them.
        expect(restingFillClasses(newTask)).toEqual(["bg-primary"]);
        expect(newTask.classList.contains("text-primary-foreground")).toBe(
          true,
        );

        // The control: All tasks is a plain nav row beside it and is not
        // primary. Without it `bg-primary` could be what every nav row wears.
        const allTasks = screen.getByTestId("side-strip-all-tasks");
        expect(restingFillClasses(allTasks)).not.toContain("bg-primary");
        expect(allTasks.classList.contains("text-primary-foreground")).toBe(
          false,
        );
      },
    );
  });
});

describe("SideStripNewTask in the Activity view (always primary)", () => {
  beforeEach(() => {
    resetSharedState();
    signIn();
    activateActivityView();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    resetSharedState();
  });

  describe("under the real MobileStripFormScope", () => {
    function renderRealScopeStrip(widthPx: number): void {
      document.getElementById("root")?.remove();
      const root = document.createElement("div");
      root.id = "root";
      root.getBoundingClientRect = () => new DOMRect(0, 0, widthPx, 402);
      document.body.append(root);
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: widthPx,
      });
      renderHarness(
        <WindowsBridgeContext.Provider
          value={{ bridge: null, hasHydrated: true }}
        >
          <MobileStripFormScope>
            <SideTabStrip edge="left" ownsTitleBar={false} />
          </MobileStripFormScope>
        </WindowsBridgeContext.Provider>,
      );
    }

    it("expanded in the installed app: New Task stays the solid primary button with its label and shortcut", async () => {
      const originalInnerWidth = window.innerWidth;
      setMobileApp(true);
      setPhoneLayoutOnly(true);
      try {
        renderRealScopeStrip(1050);
        await screen.findByTestId("side-tab-strip");

        const newTask = screen.getByTestId("side-strip-new-task");
        expect(restingFillClasses(newTask)).toEqual(["bg-primary"]);
        expect(newTask.classList.contains("text-primary-foreground")).toBe(
          true,
        );
        expect(
          screen.getByTestId("side-strip-new-task-label").textContent,
        ).toBe("New Task");
        const chord = useKeybindingStore.getState().bindings["epic.new"];
        if (chord === null) throw new Error("expected a default binding");
        expect(newTask.textContent).toContain(formatChordForDisplay(chord));
      } finally {
        setMobileApp(false);
        setPhoneLayoutOnly(false);
        document.getElementById("root")?.remove();
        Object.defineProperty(window, "innerWidth", {
          configurable: true,
          writable: true,
          value: originalInnerWidth,
        });
      }
    });

    it("web rail: hides the reserved New Task shortcut from its tooltip", async () => {
      const originalInnerWidth = window.innerWidth;
      try {
        renderRealScopeStrip(730);
        await screen.findByTestId("side-tab-strip");

        const newTask = screen.getByTestId("side-strip-new-task");
        expect(tooltipTextNear(newTask)).toBe("New Task");
      } finally {
        document.getElementById("root")?.remove();
        Object.defineProperty(window, "innerWidth", {
          configurable: true,
          writable: true,
          value: originalInnerWidth,
        });
      }
    });
  });
});

/**
 * `AgentSpinningDots`' default ("dots") frames: the ten braille cells a
 * running agent shows everywhere. Written out, not imported, because the claim
 * is that the strip draws THESE and not some other preset.
 */
const RUNNING_DOTS_FRAMES: ReadonlyArray<string> = [
  "⠋",
  "⠙",
  "⠹",
  "⠸",
  "⠼",
  "⠴",
  "⠦",
  "⠧",
  "⠇",
  "⠏",
];

/**
 * Running work on the strip's own rows, read off the real
 * `SideTabStrip` with the host's activity plane seeded rather than the row's
 * props written by hand: the expanded row draws a running turn as the shared
 * spinning dots, and the collapsed tile draws it as the meter's turn pips and
 * carries no spinner. The dots' own motion and reduced-motion behaviour are
 * `tab-leading-icon.test.tsx`'s.
 */
describe("SideTabStrip rows: running work (F3, D5)", () => {
  beforeEach(() => {
    resetSharedState();
    __resetAgentActivityStoreForTests();
    signIn();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    resetSharedState();
    __resetAgentActivityStoreForTests();
  });

  /**
   * Alpha has one agent mid-turn (a row shows the spinner for one, and the
   * meter from two); nothing is seeded for any other task.
   */
  function seedRunningAlpha(): void {
    __setAgentActivityStateForTests(
      {
        "e-alpha": {
          working: ["agent-1"],
          turn: ["agent-1"],
        },
      },
      "local",
      "connected",
    );
  }

  describe("in the phone shell's expanded strip", () => {
    it("expanded: a running task's row draws AgentSpinningDots' default dots inside a named status, and an idle task's row draws none", async () => {
      openEpicTabs(["Alpha", "Beta"]);
      seedRunningAlpha();
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      const alpha = within(screen.getByTestId("tab-epic-e-alpha"));
      const glyph = alpha
        .getByTestId("side-tab-trailing")
        .querySelector('[data-status-glyph="running"]');
      if (!(glyph instanceof HTMLElement))
        throw new Error("expected the running task's row to draw a glyph");

      expect(glyph.querySelector("svg")).toBeNull();
      const shown = visibleSpinnerFrames(glyph);
      expect(shown).toHaveLength(1);
      expect(RUNNING_DOTS_FRAMES).toContain(shown[0]);
      expect(glyph.closest('[role="status"]')?.getAttribute("aria-label")).toBe(
        "Task activity in progress",
      );
      // The control: Beta has nothing running and draws no spinner, so the glyph
      // above follows its own task's activity rather than every row's.
      expect(
        screen
          .getByTestId("tab-epic-e-beta")
          .querySelector('[data-status-glyph="running"]'),
      ).toBeNull();
    });
  });

  describe("in the phone shell's expanded strip and its rail", () => {
    it("collapsed: a running task's tile shows its running agents as turn pips and draws no spinner, where the expanded row draws one", async () => {
      openEpicTabs(["Alpha"]);
      seedRunningAlpha();
      useSideTabStripStore.setState({ collapsed: true });
      renderStrip("left");
      await screen.findByTestId("side-tab-strip");

      const tile = screen.getByTestId("tab-epic-e-alpha");
      expect(tile.getAttribute("data-side-tab")).toBe("collapsed");
      // One turn pip per agent mid-turn: the tile says WHAT is running by
      // counting it, in the meter's own mark.
      expect(
        tile.querySelectorAll(
          '[data-testid="side-tab-meter"] [data-pip="turn"]',
        ),
      ).toHaveLength(1);
      expect(
        tile.querySelector('[data-status-glyph="running"], .font-mono'),
      ).toBe(null);

      // The control: the same seeded work on the same task DOES draw a spinner
      // once the strip is expanded, so its absence on the tile is the rail's
      // doing and not a task that was never running.
      act(() => {
        useSideTabStripStore.setState({ collapsed: false });
      });
      const row = screen.getByTestId("tab-epic-e-alpha");
      expect(row.getAttribute("data-side-tab")).toBe("expanded");
      expect(row.querySelector('[data-status-glyph="running"]')).not.toBeNull();
    });
  });
});
