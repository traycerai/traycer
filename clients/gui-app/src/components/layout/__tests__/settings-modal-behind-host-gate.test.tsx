/**
 * Settings on a window wider than a phone, behind the REAL readiness gate with
 * the real modal host mounted inside it, as the root route mounts them. While
 * the default host is still loading the gate lets Settings' routed page
 * through and holds everything else; the modal opens only once the gate lets
 * an ordinary route through, so the page is neither lost to a conversion over
 * a page the gate hides nor stranded when the host becomes ready.
 */
vi.mock("@/hooks/host/use-host-discovery-concluded", () => ({
  useHostDiscoveryConcluded: () => false,
  useHostDiscoveryFailed: () => false,
}));
vi.mock("@/hooks/runner/use-runner-traycer-host-status-query", () => ({
  useRunnerTraycerHostStatusQuery: () => ({
    data: undefined,
    isFetchedAfterMount: false,
    isSuccess: false,
  }),
}));
vi.mock(
  "@/hooks/host/use-composer-surface-host-pin",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-composer-surface-host-pin")
    >()),
    useComposerSurfaceHostKey: () => "landing:window-test",
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: undefined }),
}));
vi.mock("@/components/layout/header/app-header", () => ({
  AppHeader: () => <header />,
}));
vi.mock("@/components/settings/settings-modal-content", () => ({
  SettingsModalContent: () => <div data-testid="settings-body-probe" />,
}));
vi.mock("@/components/epics/history-modal-content", () => ({
  HistoryModalContent: () => <div data-testid="history-body-probe" />,
}));

import { useRouteHistorySearchState } from "@/hooks/home/use-history-search-state";
import {
  DEFAULT_HISTORY_SEARCH,
  historySearchParamsSchema,
  parseHistorySearch,
} from "@/lib/history-search";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { useEffect, useState, type ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useRouterState,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { SystemTabModalHost } from "@/components/layout/dialogs/system-tab-modal-host";
import { HostReadyGate } from "@/components/layout/host-ready-gate";
import {
  HostReadinessControllerContext,
  type DefaultHostReadinessPresentation,
  type HostReadinessController,
  type SurfaceReadiness,
} from "@/components/layout/host-readiness-controller-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { withStartupNavigationIntent } from "@/lib/host/startup-navigation-intent";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
} from "@/lib/tab-navigation";
import { epicPathname } from "@/lib/routes";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { setSystemModalsAvailable } from "@/stores/tabs/system-tab-modal-bridge";
import { tabItemId } from "@/stores/tabs/layout";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  DESKTOP_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";
import { loadSettingsCode } from "@/components/settings/__tests__/settings-code-fixture";

const PRESENTATION: DefaultHostReadinessPresentation = {
  targetKind: "local",
  localBootIntent: true,
  localHostState: "unknown",
  stage: "loading",
  progress: null,
  lastProgress: null,
  provisioningError: null,
  ensureFailure: null,
  provisioning: false,
  removed: false,
  hostBusy: false,
  canManageHost: false,
  retryProvisioning: () => undefined,
  forceProvisioning: () => undefined,
  reinstall: () => undefined,
  configureShell: () => undefined,
  refreshDirectory: () => undefined,
  openSettings: () => undefined,
  compatibility: {
    status: "compatible",
    degraded: false,
    unreachable: false,
    hostStatus: null,
  },
};

function controllerFor(ready: boolean): HostReadinessController {
  const readiness: SurfaceReadiness = ready
    ? { kind: "ready" }
    : { kind: "loading-host" };
  return {
    readinessFor: () => readiness,
    defaultHostPresentation: PRESENTATION,
    hasBeenDefaultHostReady: ready,
    startPageAwaitingHost: false,
  };
}

const readinessControl: {
  setReady: (ready: boolean) => void;
  setHydrated: (hydrated: boolean) => void;
} = {
  setReady: () => undefined,
  setHydrated: () => undefined,
};

/** Whether the window's tabs start out hydrated; a case that holds it sets this. */
const startup: { hydrated: boolean } = { hydrated: true };

function ReadinessProvider(props: { readonly children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [hydrated, setHydrated] = useState(startup.hydrated);
  useEffect(() => {
    readinessControl.setReady = setReady;
    readinessControl.setHydrated = setHydrated;
  }, []);
  return (
    <WindowsBridgeContext
      value={{ bridge: null, hasHydrated: hydrated, restoredChat: null }}
    >
      <HostReadinessControllerContext.Provider value={controllerFor(ready)}>
        {props.children}
      </HostReadinessControllerContext.Provider>
    </WindowsBridgeContext>
  );
}

/** Whether the History surface mounts before the modal host, as the app's root does. */
const siblings: { historySurfaceFirst: boolean } = {
  historySurfaceFirst: false,
};

/** The History route's search hook, mounted beside the modal host. */
function HistorySurfaceBeforeHost() {
  const search = useRouterState({
    select: (state) => parseHistorySearch(state.location.search),
    structuralSharing: true,
  });
  useRouteHistorySearchState(search);
  return null;
}

function buildRouter(initialPath: string) {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: () => (
      <>
        <TabNavigationRouteBridge />
        <HostReadyGate>
          {siblings.historySurfaceFirst ? <HistorySurfaceBeforeHost /> : null}
          <SystemTabModalHost />
          <Outlet />
        </HostReadyGate>
      </>
    ),
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => <div data-testid="epic-route" />,
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/host",
    component: () => <div data-testid="settings-page" />,
  });
  const historyRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics",
    validateSearch: (raw) => historySearchParamsSchema.parse(raw),
    component: () => <div data-testid="history-route" />,
  });
  const landingRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <div data-testid="landing-route" />,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([
      epicRoute,
      settingsRoute,
      historyRoute,
      landingRoute,
    ]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

function mount(initialPath: string) {
  const router = buildRouter(initialPath);
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <TooltipProvider>
          <ReadinessProvider>
            <RouterProvider router={router} />
          </ReadinessProvider>
        </TooltipProvider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  return router;
}

/** An epic tab in the strip: the page beneath a Settings that becomes the modal. */
function seedEpicTab(): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "A");
  const ref = { kind: "epic" as const, id: tabId };
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: tabItemId(ref), ref }],
    activeItemId: tabItemId(ref),
    stripOrder: [ref],
    systemTabs: { history: null, settings: null },
  });
  return epicPathname({ epicId: "epic-a", tabId });
}

beforeEach(() => {
  window.localStorage.clear();
  setWindowWidth(DESKTOP_WIDTH);
  useAuthStore.setState({ status: "signed-in" });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  __resetTabNavigationControllerForTesting();
});

afterEach(() => {
  cleanup();
  siblings.historySurfaceFirst = false;
  startup.hydrated = true;
  setSystemModalsAvailable(false);
  restoreWindowWidth();
  useAuthStore.setState({ status: "signed-out" });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  __resetTabNavigationControllerForTesting();
});

// What the cases read straight after an opening is loaded before them.
await loadSettingsCode();

describe("Settings behind the host readiness gate on a wide window", () => {
  it("keeps /settings/host as the routed page on a cold load while the default host is loading", async () => {
    seedEpicTab();
    const router = mount("/settings/host");

    await waitFor(() => {
      expect(useTabsStore.getState().systemTabs.settings?.lastPath).toBe(
        "/settings/host",
      );
    });
    await screen.findByTestId("settings-page");
    expect(router.state.location.pathname).toBe("/settings/host");
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");
    expect(screen.queryByTestId("host-ready-gate")).toBeNull();
  });

  it("keeps the Settings page the boot card's Open settings navigates to, with the gate still holding the app", async () => {
    const epicPath = seedEpicTab();
    const router = mount(epicPath);
    await screen.findByTestId("host-ready-gate");

    await act(async () => {
      await router.navigate({
        to: "/settings/host",
        state: (previous) => withStartupNavigationIntent(previous, "boot-card"),
      });
    });

    await screen.findByTestId("settings-page");
    expect(router.state.location.pathname).toBe("/settings/host");
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");
    expect(useTabsStore.getState().systemTabs.settings?.lastPath).toBe(
      "/settings/host",
    );
  });

  it("becomes the modal on Host over the page beneath once the host is ready", async () => {
    const epicPath = seedEpicTab();
    const router = mount("/settings/host");
    await screen.findByTestId("settings-page");
    await waitFor(() => {
      expect(useTabsStore.getState().systemTabs.settings).not.toBeNull();
    });

    act(() => {
      readinessControl.setReady(true);
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(epicPath);
      expect(router.state.location.search).toMatchObject({
        settingsOverlay: true,
      });
    });
    expect(useSettingsSectionStore.getState().section).toBe("host");
    expect(useTabsStore.getState().systemTabs.settings).toBeNull();
    expect(screen.queryByTestId("host-ready-gate")).toBeNull();
  });

  it.each([
    { overlay: "historyOverlay", body: "history-body-probe" },
    { overlay: "settingsOverlay", body: "settings-body-probe" },
  ] as const)(
    "draws no $overlay modal over the routed Settings page while the gate is closed",
    async ({ overlay, body }) => {
      seedEpicTab();
      const router = mount(`/settings/host?${overlay}=true`);

      await screen.findByTestId("settings-page");
      await waitFor(() => {
        expect(useTabsStore.getState().systemTabs.settings).not.toBeNull();
      });
      expect(router.state.location.pathname).toBe("/settings/host");
      expect(screen.queryByTestId(body)).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("turns the routed Settings page into its modal once the gate opens, whatever overlay the URL carried", async () => {
    seedEpicTab();
    mount("/settings/host?historyOverlay=true");
    await screen.findByTestId("settings-page");
    expect(screen.queryByTestId("history-body-probe")).toBeNull();

    act(() => {
      readinessControl.setReady(true);
    });

    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    });
  });

  it("draws no History dialog over Settings' routed page between the gate opening and the page becoming its modal", async () => {
    seedEpicTab();
    startup.hydrated = false;
    __resetTabNavigationHydrationForTesting();
    const router = mount("/settings/host?historyOverlay=true");
    await screen.findByTestId("settings-page");

    act(() => {
      readinessControl.setReady(true);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("host-ready-gate")).toBeNull();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.state.location.pathname).toBe("/settings/host");

    act(() => {
      readinessControl.setHydrated(true);
    });

    await screen.findByRole("dialog", { name: "Settings" });
    expect(screen.queryByRole("dialog", { name: "History" })).toBeNull();
  });

  it("keeps the remembered History search when the gate opens on a bare /epics and the History surface mounts before the modal host", async () => {
    siblings.historySurfaceFirst = true;
    seedEpicTab();
    const router = mount("/epics");
    await screen.findByTestId("host-ready-gate");
    act(() => {
      useHistorySearchStore.setState({
        search: {
          ...DEFAULT_HISTORY_SEARCH,
          query: "previous",
          labelNames: ["old"],
        },
      });
    });

    act(() => {
      readinessControl.setReady(true);
    });

    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({
        historyOverlay: true,
      });
    });
    expect(useHistorySearchStore.getState().search).toMatchObject({
      query: "previous",
      labelNames: ["old"],
    });
  });
});
