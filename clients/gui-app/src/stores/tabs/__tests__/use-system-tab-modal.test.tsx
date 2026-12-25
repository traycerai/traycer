import { Profiler, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearModalApi,
  publishModalApi,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  Outlet,
  RouterProvider,
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import {
  useSystemTabModalActions,
  useSystemTabModalController,
  useSystemTabModalRefreshGuard,
  type SystemTabModalApi,
} from "@/stores/tabs/use-system-tab-modal";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import { useTabsStore } from "@/stores/tabs/store";
import { openHeldHistoryTab } from "@/stores/tabs/__tests__/system-tab-test-support";
import { tabItemId } from "@/stores/tabs/layout";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import { Route as LayoutRoute } from "@/routes/settings.layout";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
  activateTabIntent,
  historyTabIntent,
} from "@/lib/tab-navigation";
import {
  navigateToLayoutRegion,
  navigateToSettingsSection,
} from "@/lib/settings-navigation";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import {
  DEFAULT_HISTORY_SEARCH,
  historySearchParamsSchema,
} from "@/lib/history-search";
import {
  acknowledgeSettingsOpenIntent,
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntent,
  type SettingsOpenIntent,
} from "@/stores/tabs/settings-open-intent-store";

// What an opening starts loading is asserted here; the code itself is not this
// suite's, and would still be arriving after its last case.
const loadingStarted = vi.hoisted((): { calls: string[] } => ({ calls: [] }));
vi.mock("@/components/settings/settings-lazy", async (importOriginal) => {
  const record = (what: string) => (section: string | null) => {
    loadingStarted.calls.push(`${what} ${section ?? "list"}`);
  };
  return {
    ...(await importOriginal<
      typeof import("@/components/settings/settings-lazy")
    >()),
    preloadSettingsModal: record("modal"),
    preloadSettingsSurface: record("surface"),
    preloadSettingsPage: record("page"),
  };
});

function GuardedRoot() {
  useSystemTabModalRefreshGuard();
  return <Outlet />;
}

function buildRouter(initialPath: string) {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: GuardedRoot,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => <div data-testid="epic-route" />,
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/general",
    component: () => <div data-testid="settings-route" />,
  });
  const historyRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics",
    validateSearch: (raw) => historySearchParamsSchema.parse(raw),
    component: () => <div data-testid="history-route" />,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([epicRoute, settingsRoute, historyRoute]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

const modalProbe: { current: SystemTabModalApi | null } = { current: null };
function ModalProbe() {
  const api = useSystemTabModalController();
  useEffect(() => {
    modalProbe.current = api;
  });
  return null;
}

const actionProbeRenderSpy = vi.fn();
function ActionProbe() {
  useSystemTabModalActions();
  return null;
}

function buildModalRouter() {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: () => (
      <>
        <ModalProbe />
        <Outlet />
      </>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <div data-testid="home" />,
  });
  const historyRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics",
    validateSearch: (raw) => historySearchParamsSchema.parse(raw),
    component: () => <div data-testid="history" />,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute, historyRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

function buildActionRouter() {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <Profiler id="modal-actions" onRender={actionProbeRenderSpy}>
          <ActionProbe />
        </Profiler>
        <Outlet />
      </>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <div data-testid="home" />,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

describe("settings section is store-backed, not URL-backed", () => {
  beforeEach(() => {
    publishModalApi();
    __resetTabNavigationControllerForTesting();
    modalProbe.current = null;
    actionProbeRenderSpy.mockClear();
    useSettingsSectionStore.setState({ section: null });
    useTabsStore.setState({
      version: 2,
      items: [],
      activeItemId: null,
      stripOrder: [],
      systemTabs: { history: null, settings: null },
    });
    useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  });
  afterEach(() => {
    clearModalApi();
    cleanup();
    __resetTabNavigationControllerForTesting();
    useSettingsSectionStore.setState({ section: null });
    useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  });

  it("openSettings puts the section in the store + only the open flag in the URL; setSection never navigates", async () => {
    const router = buildModalRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());

    act(() => {
      modalProbe.current?.openSettings({
        section: "host",
        resetToGeneral: false,
        tab: null,
        draft: null,
        hostId: null,
      });
    });

    await waitFor(() => {
      expect(useSettingsSectionStore.getState().section).toBe("host");
    });
    expect(router.state.location.search).toMatchObject({
      settingsOverlay: true,
    });
    expect(router.state.location.search).not.toHaveProperty("overlaySection");
    expect(modalProbe.current?.active).toMatchObject({
      kind: "settings",
      section: "host",
    });

    const navigateSpy = vi.spyOn(router, "navigate");
    act(() => {
      modalProbe.current?.setSection("appearance");
    });
    await waitFor(() => {
      expect(useSettingsSectionStore.getState().section).toBe("appearance");
    });
    // Section nav is store-only: it must not re-render the root route.
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it("opens Providers on Environment after a host-scoped page was retained", async () => {
    const router = buildModalRouter();
    useSettingsScopeStore.getState().save("providers", {
      key: "viewer-a\0env-a\0providers",
      hostId: "host-a",
      provider: {
        providerId: "codex",
        segment: "env",
        environmentTab: "env",
      },
    });
    const initialOpen = useSettingsScopeStore.getState().opens.providers;
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());

    act(() => {
      modalProbe.current?.openSettings({
        section: "providers",
        resetToGeneral: false,
        tab: null,
        draft: null,
        hostId: null,
      });
    });

    await waitFor(() => {
      expect(useSettingsScopeStore.getState().entries.providers).toBeNull();
      expect(useSettingsScopeStore.getState().opens.providers).toBe(
        initialOpen + 1,
      );
    });
  });

  it("command-only modal actions do not subscribe to section changes", async () => {
    const router = buildActionRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(actionProbeRenderSpy).toHaveBeenCalled());
    const rendersBeforeSectionChange = actionProbeRenderSpy.mock.calls.length;

    act(() => {
      useSettingsSectionStore.getState().setSection("appearance");
    });

    expect(actionProbeRenderSpy).toHaveBeenCalledTimes(
      rendersBeforeSectionChange,
    );
  });
});

describe("useSystemTabModalRefreshGuard", () => {
  beforeEach(() => {
    __resetTabNavigationControllerForTesting();
    useTabsStore.setState({ systemTabs: { history: null, settings: null } });
  });
  afterEach(() => {
    cleanup();
    __resetTabNavigationControllerForTesting();
    useTabsStore.setState({ systemTabs: { history: null, settings: null } });
  });

  it("does not issue a second navigation when no system modal overlay is open", async () => {
    const router = buildRouter("/epics/epic-1/tab-1");
    const navigateSpy = vi.spyOn(router, "navigate");
    render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/epics/epic-1/tab-1");
    });

    await router.navigate({ to: "/settings/general" });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/general");
    });

    expect(navigateSpy).toHaveBeenCalledOnce();
  });

  it("keeps a cold-loaded Settings overlay as the modal even when a Settings tab is restored", async () => {
    useTabsStore.setState({
      systemTabs: {
        history: null,
        settings: {
          id: "settings",
          kind: "settings",
          name: "Settings",
          lastPath: "/settings/general",
        },
      },
    });
    const router = buildRouter("/epics/epic-1/tab-1?settingsOverlay=true");
    const navigateSpy = vi.spyOn(router, "navigate");
    render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/epics/epic-1/tab-1");
    });
    expect(router.state.location.search).toMatchObject({
      settingsOverlay: true,
    });
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it("does not close the Settings modal when the Settings page hands off to the page beneath with the overlay on", async () => {
    const router = buildRouter("/settings/general");
    render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/general");
    });
    const navigateSpy = vi.spyOn(router, "navigate");

    await router.navigate({
      to: "/epics/$epicId/$tabId",
      params: { epicId: "epic-1", tabId: "tab-1" },
      replace: true,
      search: {
        focusedAt: undefined,
        focusArtifactId: undefined,
        focusAgentPublicId: undefined,
        focusThreadId: undefined,
        migrationSource: undefined,
        focusPaneId: undefined,
        focusTileInstanceId: undefined,
        settingsOverlay: true,
      },
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/epics/epic-1/tab-1");
    });

    expect(router.state.location.search).toMatchObject({
      settingsOverlay: true,
    });
    expect(navigateSpy).toHaveBeenCalledTimes(1);
  });

  it("still closes the Settings modal when the page changes under it", async () => {
    const router = buildRouter("/epics/epic-1/tab-1?settingsOverlay=true");
    render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({
        settingsOverlay: true,
      });
    });

    await router.navigate({
      to: "/epics/$epicId/$tabId",
      params: { epicId: "epic-1", tabId: "tab-2" },
      search: {
        focusedAt: undefined,
        focusArtifactId: undefined,
        focusAgentPublicId: undefined,
        focusThreadId: undefined,
        migrationSource: undefined,
        focusPaneId: undefined,
        focusTileInstanceId: undefined,
        settingsOverlay: true,
      },
    });

    await waitFor(() => {
      expect(router.state.location.search).not.toHaveProperty(
        "settingsOverlay",
      );
    });
    expect(router.state.location.pathname).toBe("/epics/epic-1/tab-2");
  });
});

describe("openHistory viewport gate", () => {
  const originalInnerWidth = window.innerWidth;

  function setInnerWidth(value: number) {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value,
    });
  }

  function buildHistoryRouter() {
    const rootRoute = createRootRoute({
      validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
      component: () => (
        <>
          <ModalProbe />
          <Outlet />
        </>
      ),
    });
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <div data-testid="home" />,
    });
    const epicsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/epics",
      component: () => <div data-testid="epics-page" />,
    });
    return createRouter({
      routeTree: rootRoute.addChildren([indexRoute, epicsRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
  }

  beforeEach(() => {
    publishModalApi();
    modalProbe.current = null;
    useTabsStore.setState({ systemTabs: { history: null, settings: null } });
    useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  });
  afterEach(() => {
    clearModalApi();
    cleanup();
    setInnerWidth(originalInnerWidth);
    useTabsStore.setState({ systemTabs: { history: null, settings: null } });
    useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  });

  it("routes to the /epics full page on phones", async () => {
    setInnerWidth(375);
    const router = buildHistoryRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());

    act(() => {
      modalProbe.current?.openHistory();
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/epics");
    });
  });

  it("seeds the phone /epics navigation from the ambient store's remembered filters", async () => {
    setInnerWidth(375);
    useHistorySearchStore.setState({
      search: {
        ...DEFAULT_HISTORY_SEARCH,
        query: "api",
        ownershipScopes: ["mine"],
      },
    });
    const router = buildHistoryRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());

    act(() => {
      modalProbe.current?.openHistory();
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/epics");
    });
    expect(router.state.location.search).toMatchObject({
      historyQuery: "api",
      historyOwnership: ["mine"],
    });
  });

  it("opens the modal in place on desktop: no new entry, the History tab is not focused, and Close leaves the stack alone", async () => {
    setInnerWidth(1024);
    useTabsStore.getState().openSystemTab({
      kind: "history",
      name: "History",
      lastPath: "/epics",
    });
    const activeBefore = useTabsStore.getState().activeItemId;
    const router = buildHistoryRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());

    act(() => {
      modalProbe.current?.openHistory();
    });

    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({
        historyOverlay: true,
      });
    });
    expect(router.state.location.pathname).toBe("/");
    expect(useTabsStore.getState().activeItemId).toBe(activeBefore);
    expect(router.history.canGoBack()).toBe(false);

    act(() => {
      modalProbe.current?.close();
    });
    await waitFor(() => {
      expect(router.state.location.search).not.toHaveProperty("historyOverlay");
    });
    expect(router.state.location.pathname).toBe("/");
    expect(router.history.canGoBack()).toBe(false);
  });

  it("selects a held History tab when History is opened", async () => {
    setInnerWidth(1024);
    openHeldHistoryTab();
    const router = buildHistoryRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());

    act(() => modalProbe.current?.openHistory());

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/epics");
      expect(useTabsStore.getState().activeItemId).toBe(
        tabItemId({ kind: "history", id: "history" }),
      );
    });
    expect(router.state.location.search).not.toHaveProperty("historyOverlay");
    expect(useTabsStore.getState().systemTabs.history).toMatchObject({
      openedAsTab: true,
    });
  });

  it("routes to the /epics page on a wide window while the app is not up", async () => {
    setInnerWidth(1024);
    clearModalApi();
    const router = buildHistoryRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());

    act(() => {
      modalProbe.current?.openHistory();
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/epics");
    });
    expect(router.state.location.search).not.toHaveProperty("historyOverlay");
  });
});

describe("openSettings carries tab and draft into the settings-open-intent store", () => {
  const originalInnerWidth = window.innerWidth;

  function setInnerWidth(value: number) {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value,
    });
  }

  function openHeldSettingsTab(lastPath: string): void {
    const activeItemId = useTabsStore.getState().activeItemId;
    useTabsStore.getState().openSystemTab({
      kind: "settings",
      name: "Settings",
      lastPath,
    });
    useTabsStore.setState((state) => ({
      ...state,
      activeItemId,
      systemTabs: {
        ...state.systemTabs,
        settings: {
          id: "settings",
          kind: "settings",
          name: "Settings",
          lastPath,
          openedAsTab: true,
        },
      },
    }));
  }

  const intentProbe: { current: SettingsOpenIntent | null } = { current: null };
  function IntentProbe() {
    const intent = useSettingsOpenIntent("permissions");
    useEffect(() => {
      intentProbe.current = intent;
    });
    return null;
  }

  const DRAFT = {
    section: "allow",
    text: "Force push for `git push --force`",
  } as const;

  function buildIntentRouter() {
    const rootRoute = createRootRoute({
      validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
      component: () => (
        <>
          <ModalProbe />
          <IntentProbe />
          <Outlet />
        </>
      ),
    });
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <div data-testid="home" />,
    });
    const settingsPermissionsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/permissions",
      component: () => <div data-testid="settings-permissions-route" />,
    });
    const settingsLayoutRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/layout",
      // This router runs the Layout route's redirect to Customization.
      beforeLoad: LayoutRoute.options.beforeLoad as (args: {
        preload: boolean;
      }) => void,
      component: () => <div data-testid="settings-layout-route" />,
    });
    const settingsAppearanceRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/appearance",
      component: () => <div data-testid="settings-appearance-route" />,
    });
    const historyRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/epics",
      component: () => <div data-testid="history-route" />,
    });
    return createRouter({
      routeTree: rootRoute.addChildren([
        indexRoute,
        settingsPermissionsRoute,
        settingsLayoutRoute,
        settingsAppearanceRoute,
        historyRoute,
      ]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
  }

  beforeEach(() => {
    publishModalApi();
    __resetTabNavigationControllerForTesting();
    modalProbe.current = null;
    intentProbe.current = null;
    resetSettingsOpenIntentForTests();
    useSettingsSectionStore.setState({ section: null });
    useTabsStore.setState({
      version: 2,
      items: [],
      activeItemId: null,
      stripOrder: [],
      systemTabs: { history: null, settings: null },
    });
  });
  afterEach(() => {
    clearModalApi();
    cleanup();
    setInnerWidth(originalInnerWidth);
    __resetTabNavigationControllerForTesting();
    resetSettingsOpenIntentForTests();
    useSettingsSectionStore.setState({ section: null });
  });

  it("desktop: delivers the tab and draft to a probe reading useSettingsOpenIntent, plus the modal/section state", async () => {
    setInnerWidth(1024);
    const router = buildIntentRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());

    act(() => {
      modalProbe.current?.openSettings({
        section: "permissions",
        tab: "rules",
        draft: DRAFT,
        resetToGeneral: false,
        hostId: null,
      });
    });

    await waitFor(() => {
      expect(intentProbe.current).toMatchObject({
        section: "permissions",
        tab: "rules",
        draft: DRAFT,
      });
    });
    expect(modalProbe.current?.active).toMatchObject({
      kind: "settings",
      section: "permissions",
    });
    expect(router.state.location.search).toMatchObject({
      settingsOverlay: true,
    });
  });

  it("mobile: navigates to /settings/permissions and delivers the same intent to the probe", async () => {
    setInnerWidth(375);
    const router = buildIntentRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());

    act(() => {
      modalProbe.current?.openSettings({
        section: "permissions",
        tab: "judge",
        draft: null,
        resetToGeneral: false,
        hostId: null,
      });
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/permissions");
    });
    await waitFor(() => {
      expect(intentProbe.current).toMatchObject({
        section: "permissions",
        tab: "judge",
        draft: null,
      });
    });
  });

  it("opens Settings over a held History tab without replacing its route", async () => {
    setInnerWidth(1024);
    openHeldHistoryTab();
    const router = buildIntentRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());
    await act(async () => {
      await router.navigate({ to: "/epics" });
    });

    act(() =>
      modalProbe.current?.openSettings({
        section: "permissions",
        tab: null,
        draft: null,
        resetToGeneral: false,
        hostId: null,
      }),
    );

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/epics");
      expect(router.state.location.search).toMatchObject({
        settingsOverlay: true,
      });
    });
    expect(useTabsStore.getState().systemTabs.history).toMatchObject({
      openedAsTab: true,
    });
  });

  it("desktop: opens the modal over the page and never navigates to /settings, though a Settings tab is already in the store", async () => {
    setInnerWidth(1024);
    useTabsStore.setState({
      systemTabs: {
        history: null,
        settings: {
          id: "settings",
          kind: "settings",
          name: "Settings",
          lastPath: "/settings/general",
        },
      },
    });
    const router = buildIntentRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());

    act(() => {
      modalProbe.current?.openSettings({
        section: "permissions",
        tab: null,
        draft: null,
        resetToGeneral: false,
        hostId: null,
      });
    });

    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({
        settingsOverlay: true,
      });
    });
    expect(router.state.location.pathname).toBe("/");
    expect(useSettingsSectionStore.getState().section).toBe("permissions");
  });

  it("selects a Settings tab opened as a tab", async () => {
    setInnerWidth(1024);
    openHeldSettingsTab("/settings/general");
    const router = buildIntentRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());

    act(() => {
      modalProbe.current?.openSettings({
        section: "permissions",
        tab: null,
        draft: null,
        resetToGeneral: false,
        hostId: null,
      });
    });

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/settings/permissions"),
    );
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");
    expect(useTabsStore.getState().systemTabs.settings).toMatchObject({
      openedAsTab: true,
      lastPath: "/settings/permissions",
    });
  });

  it("opens History over a held Settings tab without replacing its route", async () => {
    setInnerWidth(1024);
    openHeldSettingsTab("/settings/permissions");
    const router = buildIntentRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());
    await act(async () => {
      await router.navigate({ to: "/settings/permissions" });
    });

    act(() => modalProbe.current?.openHistory());

    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({
        historyOverlay: true,
      });
    });
    expect(router.state.location.pathname).toBe("/settings/permissions");
    expect(useTabsStore.getState().systemTabs.settings).toMatchObject({
      openedAsTab: true,
      lastPath: "/settings/permissions",
    });
  });

  it("desktop: an open modal is not pushed a second time, and a new section still lands in the store", async () => {
    setInnerWidth(1024);
    const router = buildIntentRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());
    const open = (section: "permissions" | "host") =>
      modalProbe.current?.openSettings({
        section,
        tab: null,
        draft: null,
        resetToGeneral: false,
        hostId: null,
      });
    act(() => open("permissions"));
    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({
        settingsOverlay: true,
      });
    });
    const navigateSpy = vi.spyOn(router, "navigate");

    act(() => open("host"));

    expect(useSettingsSectionStore.getState().section).toBe("host");
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  describe("a landing whose Settings never opens", () => {
    async function renderWithBridge(width: number) {
      setInnerWidth(width);
      const router = buildIntentRouter();
      render(<RouterProvider router={router} />);
      await waitFor(() => expect(modalProbe.current).not.toBeNull());
      act(() => {
        setSystemTabModalApi(modalProbe.current);
      });
      return router;
    }

    function pendingPlace() {
      return useSettingsSearchStore.getState().pendingReveal?.place ?? null;
    }

    afterEach(() => {
      useSettingsSearchStore.setState({
        pendingReveal: null,
        handoffPending: false,
      });
    });

    it("is dropped when another tab is opened before the held Settings tab's turn comes", async () => {
      openHeldSettingsTab("/settings/permissions");
      const router = await renderWithBridge(1024);
      __resetTabNavigationHydrationForTesting();
      act(() => {
        navigateToLayoutRegion("contextUsage");
      });
      expect(pendingPlace()).toEqual({
        kind: "region",
        regionId: "contextUsage",
      });

      act(() => {
        activateTabIntent(router.navigate, historyTabIntent(), undefined);
      });

      expect(pendingPlace()).toBeNull();
    });

    it("leaves a newer landing alone when the older one's turn is given up", async () => {
      openHeldSettingsTab("/settings/permissions");
      await renderWithBridge(1024);
      __resetTabNavigationHydrationForTesting();

      act(() => {
        navigateToLayoutRegion("contextUsage");
        navigateToLayoutRegion("minimap");
      });

      expect(pendingPlace()).toEqual({ kind: "region", regionId: "minimap" });
    });

    it.each([
      { shows: "the phone's page", width: 375 },
      { shows: "the modal", width: 1024 },
    ])(
      "is dropped when the person goes elsewhere before $shows is up",
      async ({ width }) => {
        const router = await renderWithBridge(width);

        await act(async () => {
          navigateToLayoutRegion("contextUsage");
          await router.navigate({ to: "/epics", search: {} });
        });

        expect(router.state.location.pathname).toBe("/epics");
        await waitFor(() => {
          expect(pendingPlace()).toBeNull();
        });
      },
    );

    it("is dropped when the modal comes up on another page asked for since", async () => {
      const router = await renderWithBridge(1024);

      await act(async () => {
        navigateToLayoutRegion("contextUsage");
        navigateToSettingsSection("permissions");
        await router.latestLoadPromise;
      });

      expect(router.state.location.search).toMatchObject({
        settingsOverlay: true,
      });
      await waitFor(() => {
        expect(pendingPlace()).toBeNull();
      });
    });

    it("is dropped when Back returns to another phone page before Layout is up", async () => {
      const router = await renderWithBridge(375);
      await act(async () => {
        await router.navigate({ to: "/settings/permissions" });
      });

      await act(async () => {
        navigateToLayoutRegion("contextUsage");
        router.history.back();
        await router.latestLoadPromise;
      });

      expect(router.state.location.pathname).toBe("/settings/permissions");
      await waitFor(() => {
        expect(pendingPlace()).toBeNull();
      });
    });

    it("does not land on a later visit when the person left the held Settings tab before Layout was up", async () => {
      openHeldSettingsTab("/settings/permissions");
      const router = await renderWithBridge(1024);
      await act(async () => {
        await router.navigate({ to: "/settings/permissions" });
      });
      await act(async () => {
        navigateToLayoutRegion("contextUsage");
        await router.navigate({ to: "/epics", search: {} });
      });
      expect(router.state.location.pathname).toBe("/epics");

      await act(async () => {
        navigateToSettingsSection("layout");
        await router.latestLoadPromise;
      });

      expect(router.state.location.pathname).toBe("/settings/appearance");
      expect(pendingPlace()).toBeNull();
    });

    it("waits on for the held Settings tab once it is up", async () => {
      openHeldSettingsTab("/settings/permissions");
      const router = await renderWithBridge(1024);

      await act(async () => {
        navigateToLayoutRegion("contextUsage");
        await router.latestLoadPromise;
      });

      expect(router.state.location.pathname).toBe("/settings/appearance");
      expect(pendingPlace()).toEqual({
        kind: "region",
        regionId: "contextUsage",
      });
    });

    it.each([
      { shows: "the phone's page", width: 375 },
      { shows: "the modal", width: 1024 },
    ])("waits on for $shows once it is up", async ({ width }) => {
      const router = await renderWithBridge(width);

      await act(async () => {
        navigateToLayoutRegion("contextUsage");
        await router.latestLoadPromise;
      });

      expect(pendingPlace()).toEqual({
        kind: "region",
        regionId: "contextUsage",
      });
    });
  });

  describe("starts loading Settings with the press, before anything draws it", () => {
    type Opening = Parameters<SystemTabModalApi["openSettings"]>[0];
    const BARE: Opening = {
      section: null,
      tab: null,
      draft: null,
      resetToGeneral: false,
      hostId: null,
    };

    async function started(
      run: (api: SystemTabModalApi) => void,
    ): Promise<readonly string[]> {
      render(<RouterProvider router={buildIntentRouter()} />);
      await waitFor(() => expect(modalProbe.current).not.toBeNull());
      let calls: readonly string[] = [];
      act(() => {
        if (modalProbe.current === null) throw new Error("no modal API");
        loadingStarted.calls = [];
        run(modalProbe.current);
        // Read before React has drawn anything of it.
        calls = [...loadingStarted.calls];
      });
      return calls;
    }

    it("the modal with the page asked for", async () => {
      setInnerWidth(1024);
      expect(
        await started((api) =>
          api.openSettings({ ...BARE, section: "permissions" }),
        ),
      ).toEqual(["modal permissions"]);
    });

    it("the modal with General when no page is asked for, whichever was open last", async () => {
      setInnerWidth(1024);
      useSettingsSectionStore.setState({ section: "permissions" });
      expect(await started((api) => api.openSettings(BARE))).toEqual([
        "modal general",
      ]);
    });

    it("the page picked in the open modal", async () => {
      setInnerWidth(1024);
      expect(await started((api) => api.setSection("appearance"))).toEqual([
        "page appearance",
      ]);
    });

    it("the tab's body with the page the held tab was left on", async () => {
      setInnerWidth(1024);
      openHeldSettingsTab("/settings/appearance");
      expect(await started((api) => api.openSettings(BARE))).toEqual([
        "surface appearance",
      ]);
    });

    it("the phone's list alone, or the page asked for with it", async () => {
      setInnerWidth(375);
      expect(
        await started((api) => {
          api.openSettings(BARE);
          api.openSettings({ ...BARE, section: "permissions" });
        }),
      ).toEqual(["surface list", "surface permissions"]);
    });
  });

  it("a later openSettings with tab/draft both null clears a pending intent", async () => {
    setInnerWidth(1024);
    const router = buildIntentRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());

    act(() => {
      modalProbe.current?.openSettings({
        section: "permissions",
        tab: "rules",
        draft: DRAFT,
        resetToGeneral: false,
        hostId: null,
      });
    });
    await waitFor(() => expect(intentProbe.current).not.toBeNull());

    act(() => {
      modalProbe.current?.openSettings({
        section: "permissions",
        tab: null,
        draft: null,
        resetToGeneral: false,
        hostId: null,
      });
    });

    await waitFor(() => expect(intentProbe.current).toBeNull());
  });

  it("acknowledgeSettingsOpenIntent with a stale id does not clear a newer intent", async () => {
    setInnerWidth(1024);
    const router = buildIntentRouter();
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(modalProbe.current).not.toBeNull());

    act(() => {
      modalProbe.current?.openSettings({
        section: "permissions",
        tab: "judge",
        draft: null,
        resetToGeneral: false,
        hostId: null,
      });
    });
    await waitFor(() => expect(intentProbe.current?.tab).toBe("judge"));
    const staleId = intentProbe.current?.id;
    if (staleId === undefined) throw new Error("expected a pending intent");

    act(() => {
      modalProbe.current?.openSettings({
        section: "permissions",
        tab: "rules",
        draft: DRAFT,
        resetToGeneral: false,
        hostId: null,
      });
    });
    await waitFor(() => expect(intentProbe.current?.tab).toBe("rules"));

    act(() => {
      acknowledgeSettingsOpenIntent(staleId);
    });

    expect(intentProbe.current).toMatchObject({ tab: "rules", draft: DRAFT });
  });
});

describe("the system modals open and close in place in the browser's history", () => {
  const originalInnerWidth = window.innerWidth;

  function buildBrowserRouter() {
    const rootRoute = createRootRoute({
      validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
      component: () => (
        <>
          <ModalProbe />
          <Outlet />
        </>
      ),
    });
    const startRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/start",
      component: () => <div data-testid="start" />,
    });
    const epicRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/epics/$epicId/$tabId",
      component: () => <div data-testid="epic" />,
    });
    window.history.replaceState({}, "", "/start");
    return createRouter({
      routeTree: rootRoute.addChildren([startRoute, epicRoute]),
      history: createBrowserHistory(),
    });
  }

  beforeEach(() => {
    publishModalApi();
    __resetTabNavigationControllerForTesting();
    modalProbe.current = null;
    useSettingsSectionStore.setState({ section: null });
  });
  afterEach(() => {
    clearModalApi();
    cleanup();
    __resetTabNavigationControllerForTesting();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: originalInnerWidth,
    });
  });

  it.each(["history", "settings"] as const)(
    "the %s modal leaves the history length and the entry behind it alone, so Back never repeats the page",
    async (kind) => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: 1024,
      });
      const router = buildBrowserRouter();
      render(<RouterProvider router={router} />);
      await waitFor(() => expect(modalProbe.current).not.toBeNull());
      await act(async () => {
        await router.navigate({
          to: "/epics/$epicId/$tabId",
          params: { epicId: "epic-1", tabId: "tab-1" },
          search: {
            focusedAt: undefined,
            focusArtifactId: undefined,
            focusAgentPublicId: undefined,
            focusThreadId: undefined,
            migrationSource: undefined,
            focusPaneId: undefined,
            focusTileInstanceId: undefined,
          },
        });
      });
      const lengthBefore = window.history.length;

      const overlayKey =
        kind === "history" ? "historyOverlay" : "settingsOverlay";
      act(() => {
        if (kind === "history") modalProbe.current?.openHistory();
        else
          modalProbe.current?.openSettings({
            section: "host",
            resetToGeneral: false,
            tab: null,
            draft: null,
            hostId: null,
          });
      });
      await waitFor(() => {
        expect(router.state.location.search).toMatchObject({
          [overlayKey]: true,
        });
      });
      act(() => {
        modalProbe.current?.close();
      });
      await waitFor(() => {
        expect(router.state.location.search).not.toHaveProperty(overlayKey);
      });

      expect(window.history.length).toBe(lengthBefore);
      expect(router.state.location.pathname).toBe("/epics/epic-1/tab-1");
      act(() => {
        router.history.back();
      });
      await waitFor(() => {
        expect(router.state.location.pathname).toBe("/start");
      });
    },
  );
});
