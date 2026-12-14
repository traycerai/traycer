/**
 * The phone's History page becoming the History modal on a widened window
 * shows the query the person sees: the committed one from the URL, or one they
 * typed that the search's short delay has not written to the URL yet. Driven
 * through the real route search hook, the real tab navigation controller and
 * the page-to-modal hook, in a direct conversion and in the step back through
 * persistent history.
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
  useRouterState,
  type RouterHistory,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import {
  useRouteHistorySearchState,
  type HistorySearchController,
} from "@/hooks/home/use-history-search-state";
import {
  DEFAULT_HISTORY_SEARCH,
  historySearchParamsSchema,
  isHistoryPath,
  parseHistorySearch,
} from "@/lib/history-search";
import { armHistoryModalScope } from "@/lib/history-scope-handoff";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { epicPathname } from "@/lib/routes";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  clearModalApi,
  publishModalApi,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { useSystemModalsAvailable } from "@/stores/tabs/system-tab-modal-bridge";
import { useSystemPageBecomesModal } from "@/stores/tabs/use-system-tab-modal";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";

const searchControl: { current: HistorySearchController | null } = {
  current: null,
};

/** What the modal's list would show: the History search memory, while it is open. */
function ModalQueryProbe() {
  const open = useRouterState({
    select: (state) => state.location.search.historyOverlay === true,
  });
  const query = useHistorySearchStore((state) => state.search.query);
  return open ? <span data-testid="modal-query">{query}</span> : null;
}

/**
 * The page's search hook lives in the root, mounted as the keep-alive tab host
 * keeps it, and the hook under test beside it.
 */
function Root() {
  useSystemPageBecomesModal();
  const appUp = useSystemModalsAvailable();
  const routeSearch = useRouterState({
    select: (state) =>
      isHistoryPath(state.location.pathname)
        ? parseHistorySearch(state.location.search)
        : undefined,
    structuralSharing: true,
  });
  // Kept after the route leaves /epics, as the keep-alive History surface
  // keeps the search it last had.
  const [lastRouteSearch, setLastRouteSearch] = useState(
    routeSearch ?? DEFAULT_HISTORY_SEARCH,
  );
  if (routeSearch !== undefined && routeSearch !== lastRouteSearch)
    setLastRouteSearch(routeSearch);
  const searchState = useRouteHistorySearchState(
    routeSearch ?? lastRouteSearch,
  );
  useEffect(() => {
    searchControl.current = searchState;
  }, [searchState]);
  return (
    <>
      <TabNavigationRouteBridge />
      <ModalQueryProbe />
      {surface.mountedByRoute && !appUp ? null : <Outlet />}
    </>
  );
}

/** Whether the /epics route mounts its own History surface, as the app's does. */
const surface: { mountedByRoute: boolean } = { mountedByRoute: false };

/** The History surface a mounting /epics route brings: its own search hook. */
function HistoryRouteSurface() {
  const search = useRouterState({
    select: (state) => parseHistorySearch(state.location.search),
    structuralSharing: true,
  });
  useRouteHistorySearchState(search);
  return <div data-testid="history-route" />;
}

function buildRouter(history: RouterHistory) {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => ({
      ...raw,
      ...systemTabOverlaySearchSchema.parse(raw),
    }),
    component: Root,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => <div data-testid="epic-route" />,
  });
  const historyRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics",
    validateSearch: (raw) => ({
      ...raw,
      ...historySearchParamsSchema.parse(raw),
    }),
    component: () =>
      surface.mountedByRoute ? (
        <HistoryRouteSurface />
      ) : (
        <div data-testid="history-route" />
      ),
  });
  return createRouter({
    routeTree: rootRoute.addChildren([epicRoute, historyRoute]),
    history,
  });
}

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

type HistoryKind = "direct" | "step back through persistent history";

function historyFor(kind: HistoryKind, entries: ReadonlyArray<string>) {
  if (kind === "direct")
    return createMemoryHistory({
      initialEntries: [...entries],
      initialIndex: entries.length - 1,
    });
  const windowId = "history-widening-query";
  window.localStorage.setItem(
    `traycer-gui-app:last-route:${windowId}`,
    JSON.stringify({ entries, index: entries.length - 1 }),
  );
  return createPersistentMemoryHistory(null, windowId);
}

function widen(): void {
  act(() => {
    setWindowWidth(DESKTOP_WIDTH);
    window.dispatchEvent(new Event("resize"));
  });
}

beforeEach(() => {
  window.localStorage.clear();
  publishModalApi();
  setWindowWidth(PHONE_WIDTH);
  vi.spyOn(
    DesktopTabsPersistence,
    "consumeDesktopRestoredRoute",
  ).mockReturnValue(null);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  armHistoryModalScope("all");
  searchControl.current = null;
  __resetTabNavigationControllerForTesting();
});

afterEach(() => {
  cleanup();
  surface.mountedByRoute = false;
  clearModalApi();
  restoreWindowWidth();
  vi.restoreAllMocks();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  armHistoryModalScope("all");
  __resetTabNavigationControllerForTesting();
});

describe.each(["direct", "step back through persistent history"] as const)(
  "widening the phone's History page: %s",
  (kind) => {
    async function mountOnHistoryPage() {
      const epicPath = seedEpicTab();
      const router = buildRouter(
        historyFor(kind, [epicPath, "/epics?historyQuery=foo"]),
      );
      render(<RouterProvider router={router} />);
      await waitFor(() => {
        expect(router.state.location.pathname).toBe("/epics");
      });
      await waitFor(() => expect(searchControl.current).not.toBeNull());
      return { router, epicPath };
    }

    it("shows the query typed within the search's delay, not the committed one", async () => {
      const { router, epicPath } = await mountOnHistoryPage();
      act(() => {
        searchControl.current?.update({ query: "brandnew" });
      });

      widen();

      await waitFor(() => {
        expect(router.state.location.pathname).toBe(epicPath);
        expect(router.state.location.search).toMatchObject({
          historyOverlay: true,
        });
      });
      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="modal-query"]')?.textContent,
        ).toBe("brandnew");
      });
    });

    it("shows the URL's query when nothing was typed", async () => {
      const { router, epicPath } = await mountOnHistoryPage();

      widen();

      await waitFor(() => {
        expect(router.state.location.pathname).toBe(epicPath);
        expect(router.state.location.search).toMatchObject({
          historyOverlay: true,
        });
      });
      expect(
        document.querySelector('[data-testid="modal-query"]')?.textContent,
      ).toBe("foo");
    });
  },
);

describe("the History search memory across links", () => {
  it("keeps the remembered search when the app comes up on a plain /epics and its History surface mounts for a moment", async () => {
    setWindowWidth(DESKTOP_WIDTH);
    surface.mountedByRoute = true;
    clearModalApi();
    const epicPath = seedEpicTab();
    const router = buildRouter(
      createMemoryHistory({ initialEntries: [epicPath, "/epics"] }),
    );
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(router.state.location.pathname).toBe("/epics"));
    useHistorySearchStore.setState({
      search: { ...DEFAULT_HISTORY_SEARCH, query: "previous" },
    });

    act(() => {
      publishModalApi();
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(epicPath);
      expect(router.state.location.search).toMatchObject({
        historyOverlay: true,
      });
    });
    expect(useHistorySearchStore.getState().search.query).toBe("previous");
  });

  it("drops a draft the next History link replaces, so reopening History shows the committed query", async () => {
    setWindowWidth(PHONE_WIDTH);
    const epicPath = seedEpicTab();
    const router = buildRouter(
      createMemoryHistory({
        initialEntries: [epicPath, "/epics?historyQuery=foo"],
        initialIndex: 1,
      }),
    );
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(router.state.location.pathname).toBe("/epics"));
    await waitFor(() => expect(searchControl.current).not.toBeNull());
    act(() => {
      searchControl.current?.update({ query: "bar" });
    });

    act(() => {
      router.history.push("/epics?historyQuery=foo&historyScope=tasks");
    });
    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({
        historyScope: "tasks",
      });
    });
    act(() => {
      router.history.push(epicPath);
    });
    await waitFor(() => expect(router.state.location.pathname).toBe(epicPath));

    expect(useHistorySearchStore.getState().search.query).toBe("foo");
  });
});
