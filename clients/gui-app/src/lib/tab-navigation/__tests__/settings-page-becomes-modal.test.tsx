/**
 * A phone's Settings or History page on a window that is not a phone's, once
 * the app is up: `useSystemPageBecomesModal` turns it into a modal over the page it
 * hides, and never opens one for a page the person has already left. Driven
 * through the real router, tab navigation controller and route bridge, with
 * the same hydration signal the desktop bridge gives the app.
 */
import { useEffect, useState } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
  type UseNavigateResult,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import {
  __resetTabNavigationControllerForTesting,
  activateTabIntent,
  historyTabIntent,
  __resetTabNavigationHydrationForTesting,
} from "@/lib/tab-navigation";
import {
  clearModalApi,
  publishModalApi,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import { epicPathname } from "@/lib/routes";
import { navigateToSettingsAnchor } from "@/lib/settings-navigation";
import {
  createPersistentMemoryHistory,
  getHistoryController,
} from "@/lib/persistent-history";
import {
  DEFAULT_HISTORY_SEARCH,
  historySearchParamsSchema,
} from "@/lib/history-search";
import {
  armHistoryModalScope,
  useHistoryModalScopeStore,
} from "@/lib/history-scope-handoff";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabItemId } from "@/stores/tabs/layout";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import {
  readRulesEditForTests,
  resetRulesEditForTests,
  useRulesEdit,
  type RulesEditHandle,
} from "@/components/settings/panels/permissions/rules-edit-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import {
  useSystemPageBecomesModal,
  useSystemTabModalController,
  type SystemTabModalApi,
} from "@/stores/tabs/use-system-tab-modal";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";

const hostControl: {
  rules: RulesEditHandle | null;
  setHydrated: (hydrated: boolean) => void;
  setHookMounted: (mounted: boolean) => void;
  modal: SystemTabModalApi | null;
} = {
  setHydrated: () => undefined,
  setHookMounted: () => undefined,
  modal: null,
  rules: null,
};

function HookHost() {
  useSystemPageBecomesModal();
  const modal = useSystemTabModalController();
  const rules = useRulesEdit();
  useEffect(() => {
    hostControl.modal = modal;
    hostControl.rules = rules;
  }, [modal, rules]);
  return null;
}

function Shell(props: {
  readonly hookMounted: boolean;
  readonly hydrated: boolean;
}) {
  const [hydrated, setHydrated] = useState(props.hydrated);
  const [hookMounted, setHookMounted] = useState(props.hookMounted);
  useEffect(() => {
    hostControl.setHydrated = setHydrated;
    hostControl.setHookMounted = setHookMounted;
  }, []);
  return (
    <WindowsBridgeContext
      value={{ bridge: null, hasHydrated: hydrated, restoredChat: null }}
    >
      <TabNavigationRouteBridge />
      {hookMounted ? <HookHost /> : null}
      <Outlet />
    </WindowsBridgeContext>
  );
}

function buildRouter(
  history: RouterHistory,
  state: { readonly hookMounted: boolean; readonly hydrated: boolean },
) {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: () => (
      <Shell hookMounted={state.hookMounted} hydrated={state.hydrated} />
    ),
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => <div data-testid="epic-route" />,
  });
  const historyRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics",
    validateSearch: (raw) => historySearchParamsSchema.parse(raw),
    component: () => <div data-testid="history-route" />,
  });
  const settingsRoutes = [
    "/settings",
    "/settings/host",
    "/settings/permissions",
  ].map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => <div data-testid="settings-route" />,
    }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren([
      epicRoute,
      historyRoute,
      ...settingsRoutes,
    ]),
    history,
  });
}

function seedHeldHistoryTab(): void {
  const activeItemId = useTabsStore.getState().activeItemId;
  useTabsStore.getState().openSystemTab({
    kind: "history",
    name: "History",
    lastPath: "/epics",
  });
  useTabsStore.setState((state) => ({
    ...state,
    activeItemId,
    systemTabs: {
      ...state.systemTabs,
      history: {
        id: "history",
        kind: "history",
        name: "History",
        lastPath: "/epics",
        openedAsTab: true,
      },
    },
  }));
}

/** An epic tab in the strip, and the route that shows it. */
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

function memoryHistory(entries: ReadonlyArray<string>): RouterHistory {
  return createMemoryHistory({
    initialEntries: [...entries],
    initialIndex: entries.length - 1,
  });
}

beforeEach(() => {
  window.localStorage.clear();
  setWindowWidth(DESKTOP_WIDTH);
  vi.spyOn(
    DesktopTabsPersistence,
    "consumeDesktopRestoredRoute",
  ).mockReturnValue(null);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  __resetTabNavigationControllerForTesting();
  hostControl.modal = null;
  hostControl.rules = null;
  resetRulesEditForTests();
  useSettingsSearchStore.setState({
    pendingReveal: null,
    handoffPending: false,
  });
  useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  armHistoryModalScope("all");
});

afterEach(() => {
  cleanup();
  clearModalApi();
  restoreWindowWidth();
  vi.restoreAllMocks();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  __resetTabNavigationControllerForTesting();
});

describe("useSystemPageBecomesModal", () => {
  it("leaves the phone's Settings page alone, then turns it into the modal once the window is widened", async () => {
    publishModalApi();
    setWindowWidth(PHONE_WIDTH);
    const epicPath = seedEpicTab();
    const router = buildRouter(memoryHistory([epicPath, "/settings/host"]), {
      hookMounted: true,
      hydrated: true,
    });
    render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/host");
    });
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");

    act(() => {
      setWindowWidth(DESKTOP_WIDTH);
      window.dispatchEvent(new Event("resize"));
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(epicPath);
      expect(router.state.location.search).toMatchObject({
        settingsOverlay: true,
      });
    });
    expect(useSettingsSectionStore.getState().section).toBe("host");
    expect(useTabsStore.getState().systemTabs.settings).toBeNull();
    // Nothing of Appearance was on the page, so nothing of it is on its way.
    expect(useAppearancePageStore.getState().handoffPending).toBe(false);
  });

  it("turns the phone's History page into the History modal once the window is widened, keeping the link's search", async () => {
    publishModalApi();
    setWindowWidth(PHONE_WIDTH);
    const epicPath = seedEpicTab();
    const router = buildRouter(
      memoryHistory([epicPath, "/epics?historyQuery=foo&historyScope=tasks"]),
      { hookMounted: true, hydrated: true },
    );
    render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/epics");
    });
    expect(router.state.location.search).not.toHaveProperty("historyOverlay");

    act(() => {
      setWindowWidth(DESKTOP_WIDTH);
      window.dispatchEvent(new Event("resize"));
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(epicPath);
      expect(router.state.location.search).toMatchObject({
        historyOverlay: true,
      });
    });
    expect(useHistorySearchStore.getState().search.query).toBe("foo");
    expect(useHistoryModalScopeStore.getState().scope).toBe("tasks");
    expect(useTabsStore.getState().systemTabs.history).toBeNull();
  });

  it("keeps a held History tab on a wide startup", async () => {
    publishModalApi();
    seedEpicTab();
    seedHeldHistoryTab();
    const router = buildRouter(memoryHistory(["/epics"]), {
      hookMounted: true,
      hydrated: true,
    });
    render(<RouterProvider router={router} />);

    await waitFor(() => expect(hostControl.modal).not.toBeNull());
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/epics");
      expect(useTabsStore.getState().systemTabs.history).toMatchObject({
        openedAsTab: true,
        lastPath: "/epics",
      });
    });
    expect(router.state.location.search).not.toHaveProperty("historyOverlay");
  });

  it("drops a flag-less History page on a wide startup", async () => {
    publishModalApi();
    const epicPath = seedEpicTab();
    useTabsStore.getState().openSystemTab({
      kind: "history",
      name: "History",
      lastPath: "/epics",
    });
    const router = buildRouter(memoryHistory([epicPath, "/epics"]), {
      hookMounted: true,
      hydrated: true,
    });
    render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(epicPath);
      expect(router.state.location.search).toMatchObject({
        historyOverlay: true,
      });
      expect(useTabsStore.getState().systemTabs.history).toBeNull();
    });
  });

  it("keeps a held Settings tab in the background on a wide startup", async () => {
    publishModalApi();
    const epicPath = seedEpicTab();
    const epicItemId = useTabsStore.getState().activeItemId;
    useTabsStore.getState().openSystemTab({
      kind: "settings",
      name: "Settings",
      lastPath: "/settings/host",
    });
    useTabsStore.setState((state) => ({
      ...state,
      activeItemId: epicItemId,
      systemTabs: {
        ...state.systemTabs,
        settings: {
          id: "settings",
          kind: "settings",
          name: "Settings",
          lastPath: "/settings/host",
          openedAsTab: true,
        },
      },
    }));
    const router = buildRouter(memoryHistory([epicPath]), {
      hookMounted: true,
      hydrated: true,
    });
    const activeItemId = useTabsStore.getState().activeItemId;
    render(<RouterProvider router={router} />);

    await waitFor(() => expect(hostControl.modal).not.toBeNull());
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(epicPath);
      expect(useTabsStore.getState().systemTabs.settings).toMatchObject({
        openedAsTab: true,
        lastPath: "/settings/host",
      });
      expect(useTabsStore.getState().activeItemId).toBe(activeItemId);
    });
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");
  });

  it("keeps the routed Settings page on a wide window until the modal's host is up, then converts it", async () => {
    // The readiness gate is closed: nothing has published a modal API, so the
    // routed page is the one form of Settings a blocked startup can show.
    const epicPath = seedEpicTab();
    const router = buildRouter(memoryHistory([epicPath, "/settings/host"]), {
      hookMounted: false,
      hydrated: true,
    });
    render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(useTabsStore.getState().systemTabs.settings?.lastPath).toBe(
        "/settings/host",
      );
    });
    expect(router.state.location.pathname).toBe("/settings/host");

    // The gate lifts: the host mounts, publishing the API and the hook.
    act(() => {
      publishModalApi();
      hostControl.setHookMounted(true);
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(epicPath);
      expect(router.state.location.search).toMatchObject({
        settingsOverlay: true,
      });
    });
    expect(useSettingsSectionStore.getState().section).toBe("host");
    expect(useTabsStore.getState().systemTabs.settings).toBeNull();
  });

  it("does not open a modal over the page the person went to while hydration was held", async () => {
    publishModalApi();
    const epicPath = seedEpicTab();
    // The window starts on the restored Settings page with hydration held.
    __resetTabNavigationHydrationForTesting();
    const router = buildRouter(memoryHistory(["/settings/host"]), {
      hookMounted: true,
      hydrated: false,
    });
    render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/host");
    });

    await act(async () => {
      await router.navigate({
        to: "/epics/$epicId/$tabId",
        params: {
          epicId: "epic-a",
          tabId: epicPath.split("/").at(-1) ?? "",
        },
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
    act(() => {
      hostControl.setHydrated(true);
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(epicPath);
    });
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");
    expect(useTabsStore.getState().systemTabs.settings).toBeNull();
  });

  it("returns from a widened phone detail to the page it was opened from, and Close leaves no Settings stop behind", async () => {
    publishModalApi();
    setWindowWidth(PHONE_WIDTH);
    const epicPath = seedEpicTab();
    const windowId = "settings-widen-history";
    window.localStorage.setItem(
      `traycer-gui-app:last-route:${windowId}`,
      JSON.stringify({
        entries: [epicPath, "/settings", "/settings/permissions"],
        index: 2,
      }),
    );
    const history = createPersistentMemoryHistory(null, windowId);
    const router = buildRouter(history, { hookMounted: true, hydrated: true });
    render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/permissions");
    });

    act(() => {
      setWindowWidth(DESKTOP_WIDTH);
      window.dispatchEvent(new Event("resize"));
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(epicPath);
      expect(router.state.location.search).toMatchObject({
        settingsOverlay: true,
      });
    });
    expect(useSettingsSectionStore.getState().section).toBe("permissions");

    act(() => {
      hostControl.modal?.close();
    });
    await waitFor(() => {
      expect(router.state.location.search).not.toHaveProperty(
        "settingsOverlay",
      );
    });
    const controller = getHistoryController(router.history);
    if (controller === null)
      throw new Error("expected a persistent controller");
    expect(router.state.location.pathname).toBe(epicPath);
    expect(controller.getEntries().slice(0, controller.getIndex() + 1)).toEqual(
      [epicPath],
    );
    expect(controller.canGoBack()).toBe(false);
  });

  describe("a step-back hand-over that is still pending", () => {
    /** `taskSearch` is the search the task entry behind the Settings pages carries. */
    async function widenFromPhoneDetail(taskSearch: string) {
      publishModalApi();
      setWindowWidth(PHONE_WIDTH);
      const epicPath = seedEpicTab();
      const windowId = "settings-widen-pending";
      window.localStorage.setItem(
        `traycer-gui-app:last-route:${windowId}`,
        JSON.stringify({
          entries: [
            `${epicPath}${taskSearch}`,
            "/settings",
            "/settings/permissions",
          ],
          index: 2,
        }),
      );
      const router = buildRouter(
        createPersistentMemoryHistory(null, windowId),
        {
          hookMounted: true,
          hydrated: true,
        },
      );
      render(<RouterProvider router={router} />);
      await waitFor(() => {
        expect(router.state.location.pathname).toBe("/settings/permissions");
      });
      await waitFor(() => expect(hostControl.rules).not.toBeNull());
      act(() => {
        hostControl.rules?.enqueueDraft({ section: "allow", text: "a rule" });
        useSettingsSearchStore.getState().requestReveal("permissions", "rule");
      });
      expect(readRulesEditForTests().edit.drafts).toHaveLength(1);
      act(() => {
        setWindowWidth(DESKTOP_WIDTH);
        window.dispatchEvent(new Event("resize"));
      });
      return { router, epicPath };
    }

    it.each([
      {
        opener: "openHistory",
        open: (_navigate: UseNavigateResult<string>): void => {
          hostControl.modal?.openHistory();
        },
      },
      {
        opener: "a History intent",
        open: (navigate: UseNavigateResult<string>): void => {
          activateTabIntent(navigate, historyTabIntent(), undefined);
        },
      },
    ])(
      "opens no Settings modal over the History modal the person opened ($opener) before the step lands",
      async ({ open }) => {
        const { router, epicPath } = await widenFromPhoneDetail("");

        act(() => {
          open(router.navigate);
        });
        await waitFor(() => {
          expect(router.state.location.pathname).toBe(epicPath);
        });
        await act(async () => {
          await router.latestLoadPromise;
        });

        expect(router.state.location.search).toMatchObject({
          historyOverlay: true,
        });
        expect(router.state.location.search).not.toHaveProperty(
          "settingsOverlay",
        );
        expectHandOverEnded();
      },
    );

    it("keeps a landing the person asked for before the step lands", async () => {
      const { router, epicPath } = await widenFromPhoneDetail("");

      act(() => {
        setSystemTabModalApi(hostControl.modal);
        navigateToSettingsAnchor("appearance", "newer-row");
      });
      await waitFor(() => {
        expect(router.state.location.pathname).toBe(epicPath);
      });
      await act(async () => {
        await router.latestLoadPromise;
      });

      expect(useSettingsSearchStore.getState().pendingReveal).toMatchObject({
        section: "appearance",
        anchor: "newer-row",
      });
    });

    it("opens Settings over an older History flag the step lands on, and keeps the Rules edit", async () => {
      const { router, epicPath } = await widenFromPhoneDetail(
        "?historyOverlay=true",
      );

      await waitFor(() => {
        expect(router.state.location.pathname).toBe(epicPath);
        expect(router.state.location.search).toMatchObject({
          settingsOverlay: true,
        });
      });
      await act(async () => {
        await router.latestLoadPromise;
      });

      expect(router.state.location.search).not.toHaveProperty("historyOverlay");
      expect(useSettingsSectionStore.getState().section).toBe("permissions");
      expect(readRulesEditForTests().edit.drafts).toHaveLength(1);
    });

    it("opens no modal once the window narrows to a phone before the step lands", async () => {
      const { router, epicPath } = await widenFromPhoneDetail("");

      act(() => {
        setWindowWidth(PHONE_WIDTH);
        window.dispatchEvent(new Event("resize"));
      });
      await waitFor(() => {
        expect(router.state.location.pathname).toBe(epicPath);
      });
      await act(async () => {
        await router.latestLoadPromise;
      });

      expect(router.state.location.search).not.toHaveProperty(
        "settingsOverlay",
      );
      expectHandOverEnded();
    });

    it("opens no modal once the app stops offering modals before the step lands", async () => {
      const { router, epicPath } = await widenFromPhoneDetail("");

      act(() => {
        clearModalApi();
      });
      await waitFor(() => {
        expect(router.state.location.pathname).toBe(epicPath);
      });
      await act(async () => {
        await router.latestLoadPromise;
      });

      expect(router.state.location.search).not.toHaveProperty(
        "settingsOverlay",
      );
      expectHandOverEnded();
    });

    it("opens nothing later when the host unmounts while it is pending", async () => {
      const { router, epicPath } = await widenFromPhoneDetail("");

      act(() => {
        hostControl.setHookMounted(false);
      });
      await waitFor(() => {
        expect(router.state.location.pathname).toBe(epicPath);
      });
      await act(async () => {
        await router.latestLoadPromise;
      });

      expect(router.state.location.search).not.toHaveProperty(
        "settingsOverlay",
      );
      expectHandOverEnded();
    });
  });
});

/** The page's search highlight and Rules edit went with it: nothing is pending. */
function expectHandOverEnded(): void {
  expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
  expect(useSettingsSearchStore.getState().handoffPending).toBe(false);
  expect(readRulesEditForTests().handoffPending).toBe(false);
  expect(readRulesEditForTests().edit.drafts).toEqual([]);
}
