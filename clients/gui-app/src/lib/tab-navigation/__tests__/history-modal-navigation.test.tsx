/**
 * History on a window wider than a phone, once the app is up (the modal's host
 * has published its API and the gate is open), is only the modal, whichever
 * way the controller reaches it: a History intent, or an external `/epics`
 * location (a link, a restored route). Opening it adds no history entry, and a
 * link's search, filters and scope come with it. Driven through the real
 * router, the real tab navigation controller and its route bridge.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import {
  __resetTabNavigationControllerForTesting,
  activateTabIntent,
  historyTabIntent,
} from "@/lib/tab-navigation";
import {
  armHistoryModalScope,
  useHistoryModalScopeStore,
} from "@/lib/history-scope-handoff";
import {
  DEFAULT_HISTORY_SEARCH,
  historySearchParamsSchema,
} from "@/lib/history-search";
import { epicPathname } from "@/lib/routes";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { openHeldHistoryTab } from "@/stores/tabs/__tests__/system-tab-test-support";
import {
  clearModalApi,
  publishModalApi,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";

function buildRouter(initialEntries: ReadonlyArray<string>) {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => ({
      ...raw,
      ...systemTabOverlaySearchSchema.parse(raw),
    }),
    component: () => (
      <>
        <TabNavigationRouteBridge />
        <Outlet />
      </>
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
  return createRouter({
    routeTree: rootRoute.addChildren([epicRoute, historyRoute]),
    history: createMemoryHistory({
      initialEntries: [...initialEntries],
      initialIndex: initialEntries.length - 1,
    }),
  });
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

/** A History tab restored into the strip, behind the epic. */
function seedHistoryTab(): void {
  const ref = { kind: "history" as const, id: "history" };
  useTabsStore.setState((state) => ({
    ...state,
    items: [...state.items, { kind: "tab", id: tabItemId(ref), ref }],
    stripOrder: [...state.stripOrder, ref],
    systemTabs: {
      ...state.systemTabs,
      history: {
        id: "history",
        kind: "history",
        name: "History",
        lastPath: "/epics",
      },
    },
  }));
}

beforeEach(() => {
  window.localStorage.clear();
  publishModalApi();
  setWindowWidth(DESKTOP_WIDTH);
  vi.spyOn(
    DesktopTabsPersistence,
    "consumeDesktopRestoredRoute",
  ).mockReturnValue(null);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  armHistoryModalScope("all");
  __resetTabNavigationControllerForTesting();
});

afterEach(() => {
  cleanup();
  clearModalApi();
  restoreWindowWidth();
  vi.restoreAllMocks();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  armHistoryModalScope("all");
  __resetTabNavigationControllerForTesting();
});

describe("a History intent on a wide window", () => {
  it("opens the modal over the current page in place, and drops a restored History tab", async () => {
    const epicPath = seedEpicTab();
    seedHistoryTab();
    const router = buildRouter([epicPath]);
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(router.state.location.pathname).toBe(epicPath));

    act(() => {
      activateTabIntent(router.navigate, historyTabIntent(), undefined);
    });

    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({
        historyOverlay: true,
      });
    });
    expect(router.state.location.pathname).toBe(epicPath);
    expect(useTabsStore.getState().systemTabs.history).toBeNull();
    expect(router.history.canGoBack()).toBe(false);
  });

  it("selects a held History tab for a History intent", async () => {
    const epicPath = seedEpicTab();
    openHeldHistoryTab();
    const router = buildRouter([epicPath]);
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(router.state.location.pathname).toBe(epicPath));

    act(() => {
      activateTabIntent(router.navigate, historyTabIntent(), undefined);
    });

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

  it("starts on all scopes when the modal was last left on Messages", async () => {
    armHistoryModalScope("messages");
    const epicPath = seedEpicTab();
    const router = buildRouter([epicPath]);
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(router.state.location.pathname).toBe(epicPath));

    act(() => {
      activateTabIntent(router.navigate, historyTabIntent(), undefined);
    });

    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({
        historyOverlay: true,
      });
    });
    expect(useHistoryModalScopeStore.getState().scope).toBe("all");
  });

  it("still opens the History tab on a phone", async () => {
    setWindowWidth(PHONE_WIDTH);
    const epicPath = seedEpicTab();
    const router = buildRouter([epicPath]);
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(router.state.location.pathname).toBe(epicPath));

    act(() => {
      activateTabIntent(router.navigate, historyTabIntent(), undefined);
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/epics");
    });
    expect(useTabsStore.getState().systemTabs.history).not.toBeNull();
  });
});

describe("an /epics location on a wide window", () => {
  it("selects a held History tab for an external /epics location", async () => {
    seedEpicTab();
    openHeldHistoryTab();
    const router = buildRouter(["/epics?historyQuery=compiler"]);
    render(<RouterProvider router={router} />);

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

  it("is replaced on a cold boot by the page beneath with the modal, carrying the link's search and scope", async () => {
    const epicPath = seedEpicTab();
    const router = buildRouter(["/epics?historyQuery=foo&historyScope=tasks"]);
    render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(epicPath);
      expect(router.state.location.search).toMatchObject({
        historyOverlay: true,
      });
    });
    expect(useHistorySearchStore.getState().search.query).toBe("foo");
    expect(useHistoryModalScopeStore.getState().scope).toBe("tasks");
    expect(useTabsStore.getState().systemTabs.history).toBeNull();
    expect(router.history.canGoBack()).toBe(false);
  });

  it("is replaced after hydration in place, so one Back step does not land on /epics", async () => {
    const epicPath = seedEpicTab();
    const router = buildRouter([epicPath]);
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(router.state.location.pathname).toBe(epicPath));

    act(() => {
      router.history.push("/epics?historyQuery=foo&historyScope=tasks");
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(epicPath);
      expect(router.state.location.search).toMatchObject({
        historyOverlay: true,
      });
    });
    expect(useHistorySearchStore.getState().search.query).toBe("foo");
    expect(useHistoryModalScopeStore.getState().scope).toBe("tasks");

    act(() => {
      router.history.back();
    });
    await waitFor(() => {
      expect(router.state.location.search).not.toHaveProperty("historyOverlay");
    });
    expect(router.state.location.pathname).toBe(epicPath);
  });

  it("keeps the store's previous search for a plain link", async () => {
    useHistorySearchStore.setState({
      search: { ...DEFAULT_HISTORY_SEARCH, query: "previous" },
    });
    const epicPath = seedEpicTab();
    const router = buildRouter(["/epics"]);
    render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(epicPath);
      expect(router.state.location.search).toMatchObject({
        historyOverlay: true,
      });
    });
    expect(useHistorySearchStore.getState().search.query).toBe("previous");
    expect(useHistoryModalScopeStore.getState().scope).toBe("all");
  });
});
