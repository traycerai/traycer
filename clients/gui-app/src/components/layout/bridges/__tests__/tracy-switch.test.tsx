/**
 * Tracy's Beta switch, pressed on the real General settings page and read off
 * the real side strip, top strip and phone drawer, over a real router with the
 * real tab navigation controller and `TracyTabCloser`.
 */
import "@/components/layout/shell/__tests__/row-menu-list-host-stubs";
import "../../../../../__tests__/test-browser-apis";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type UseNavigateResult,
} from "@tanstack/react-router";
import { domMax, LazyMotion } from "motion/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { TracyTabCloser } from "@/components/layout/bridges/tracy-tab-closer";
import { MobileDrawerHistoryGateProvider } from "@/components/layout/shell/mobile-drawer-history-gate";
import { MobileNavDrawer } from "@/components/layout/shell/mobile-nav-drawer";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { TabStrip } from "@/components/layout/tabs/tab-strip";
import { requestTabClose } from "@/components/layout/tabs/use-tab-close-command";
import { GeneralSettingsPanel } from "@/components/settings/panels/general-settings-panel";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import {
  __resetTabNavigationControllerForTesting,
  activateTabIntent,
  openEpicTabIntent,
} from "@/lib/tab-navigation";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useTabsStore } from "@/stores/tabs/store";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";

const host = vi.hoisted((): { client: HostClient<HostRpcRegistry> | null } => ({
  client: null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => host.client,
  useHostBinding: () => null,
  useAuthService: () => ({
    prepareSignOut: () => () => Promise.resolve(true),
  }),
}));
vi.mock("@/hooks/notifications/use-host-notification-indicators-query", () => ({
  useHostNotificationIndicators: () => ({
    data: { epics: {}, chats: {} },
    copy: { kind: "released" },
    isPending: false,
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
  }),
}));
vi.mock(
  "@/hooks/epic/use-epic-task-pinned-states-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-task-pinned-states-query")
    >()),
    useEpicTaskPinnedStates: () => new Map<string, never>(),
  }),
);

vi.mock("@/hooks/host/use-new-bot-host", async () =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newBotHostModule(),
);

vi.mock("@/components/layout/tabs/side-strip/side-strip-foot", () => ({
  SideStripFoot: () => null,
  SideStripAccount: () => null,
}));

const USER = "user-test";
const TRACY = assistantTaskIdFor(USER);

installTabSyncCoordinator({ readyPromise: Promise.resolve() });

let queryClient: QueryClient;

// The phone drawer is a modal dialog, which hides the page behind it from role
// queries.
const SWITCH = { name: "Tracy", hidden: true };

async function mountApp() {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <TabNavigationRouteBridge />
        <TracyTabCloser />
        <GeneralSettingsPanel />
        <TabStrip />
        <SideTabStrip edge="left" ownsTitleBar={false} />
        <MobileNavDrawer />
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
    path: "/epics/$epicId/$tabId",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, epicRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const runnerHost = createFakeRunnerHost({});
  render(
    <QueryClientProvider client={queryClient}>
      <NotificationFeedModeContext.Provider value="local">
        <MobileDrawerHistoryGateProvider>
          <LazyMotion features={domMax}>
            <TooltipProvider>
              <RunnerHostProvider runnerHost={runnerHost}>
                <RouterProvider router={router} />
              </RunnerHostProvider>
            </TooltipProvider>
          </LazyMotion>
        </MobileDrawerHistoryGateProvider>
      </NotificationFeedModeContext.Provider>
    </QueryClientProvider>,
  );
  await screen.findByRole("switch", SWITCH);
  return router;
}

function openTask(navigate: UseNavigateResult<string>, epicId: string): void {
  act(() => {
    activateTabIntent(
      navigate,
      openEpicTabIntent({ epicId, focus: undefined }),
      undefined,
    );
  });
}

/** With a task open, the top strip is drawn whether or not Tracy's row is. */
async function mountAppWithTask(): Promise<void> {
  openTask((await mountApp()).navigate, "task-one");
  await screen.findByTestId("tab-strip");
}

function openEpicIds(): ReadonlyArray<string> {
  return getHeaderTabs().flatMap((tab) =>
    tab.kind === "epic" ? [tab.epicId] : [],
  );
}

function pressSwitch(): void {
  fireEvent.click(screen.getByRole("switch", SWITCH));
}

/** Which of the three surfaces draw Tracy's row. */
function rowsDrawn() {
  return {
    side:
      within(screen.getByTestId("side-tab-strip")).queryByTestId(
        "tab-tracy",
      ) !== null,
    top:
      within(screen.getByTestId("tab-strip")).queryByTestId("tab-tracy") !==
      null,
    phone: screen.queryByTestId("mobile-nav-tracy") !== null,
  };
}

const NOWHERE = { side: false, top: false, phone: false };
const EVERYWHERE = { side: true, top: true, phone: true };

beforeEach(() => {
  window.localStorage.clear();
  queryClient = new QueryClient();
  // No computer serves, so the panel's and the strips' host reads stay off.
  host.client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: () => mockLocalHostEntry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "tracy-switch",
      handlers: {},
    }),
  }).createRequesterForHostId(null);
  __resetTabNavigationControllerForTesting();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useMobileNavStore.setState({ open: true });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER, userName: "Viewer", email: "viewer@example.invalid" },
      { userId: USER, username: "Viewer" },
      [],
    );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("Tracy's Beta switch", () => {
  it("draws no row anywhere on a fresh profile", async () => {
    await mountAppWithTask();

    expect(rowsDrawn()).toEqual(NOWHERE);
  });

  it("draws the row everywhere as it is pressed on, and takes it away as it is pressed off", async () => {
    await mountAppWithTask();

    pressSwitch();
    expect(rowsDrawn()).toEqual(EVERYWHERE);

    pressSwitch();
    expect(rowsDrawn()).toEqual(NOWHERE);
  });

  it("keeps a saved Hidden choice through being turned off and on", async () => {
    useSettingsStore.setState({ tracyEnabled: true });
    useLayoutStore.getState().setRegionValues("tracyTab", { shown: "hidden" });
    await mountAppWithTask();

    pressSwitch();
    pressSwitch();

    expect(useLayoutStore.getState().overrides.tracyTab).toEqual({
      shown: "hidden",
    });
    expect(rowsDrawn()).toEqual(NOWHERE);
  });

  it.each([
    { from: "pressed off here", turnOff: pressSwitch },
    {
      from: "turned off by another window",
      turnOff: () => {
        const key = "traycer-gui-app:settings";
        window.localStorage.setItem(
          key,
          JSON.stringify({ state: { tracyEnabled: false }, version: 1 }),
        );
        act(() => {
          window.dispatchEvent(new StorageEvent("storage", { key }));
        });
      },
    },
  ])(
    "closes Tracy's open tab when $from, returning to the tab before it",
    async ({ turnOff }) => {
      useSettingsStore.setState({ tracyEnabled: true });
      const router = await mountApp();
      openTask(router.navigate, "task-one");
      openTask(router.navigate, "task-two");
      openTask(router.navigate, TRACY);
      openTask(router.navigate, "task-one");
      openTask(router.navigate, TRACY);
      await waitFor(() =>
        expect(router.state.location.pathname).toContain(TRACY),
      );
      expect(openEpicIds()).toEqual(["task-one", "task-two", TRACY]);

      turnOff();

      await waitFor(() =>
        expect(router.state.location.pathname).toMatch(/^\/epics\/task-one\//),
      );
      expect(openEpicIds()).toEqual(["task-one", "task-two"]);
    },
  );

  it("leaves a tab of Tracy's opened while off, drawing the row until it closes", async () => {
    const router = await mountApp();

    openTask(router.navigate, TRACY);
    // A settings write while Tracy is off, which is not Tracy being turned off.
    act(() => {
      useSettingsStore.getState().setPointerCursors(false);
    });

    expect(openEpicIds()).toEqual([TRACY]);
    expect(rowsDrawn()).toEqual(EVERYWHERE);

    act(() => {
      getHeaderTabs().forEach(requestTabClose);
    });

    await waitFor(() => expect(rowsDrawn()).toEqual(NOWHERE));
  });
});
