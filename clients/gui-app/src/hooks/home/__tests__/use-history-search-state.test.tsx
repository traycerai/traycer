import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
  useSearch,
} from "@tanstack/react-router";
import { act, render, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  useAmbientHistorySearchState,
  useRouteHistorySearchState,
  type HistorySearchController,
} from "@/hooks/home/use-history-search-state";
import {
  createPersistentMemoryHistory,
  getHistoryController,
} from "@/lib/persistent-history";
import {
  DEFAULT_HISTORY_SEARCH,
  parseHistorySearch,
} from "@/lib/history-search";
import { useHistorySearchStore } from "@/stores/home/history-search-store";

const PRIOR_ROUTE = "/epics/prior-epic/tab-1";
const TARGET_ROUTE = "/epics/target-epic/tab-2";

let windowCounter = 0;

/**
 * Mounts `useRouteHistorySearchState` on the `/epics` route of a REAL router
 * over persistent history, starting at `PRIOR_ROUTE`. `latest()` is the hook's
 * most recent return value; `renders()` counts the route component's renders.
 */
async function mountRouteSearch() {
  windowCounter += 1;
  const history = createPersistentMemoryHistory(
    PRIOR_ROUTE,
    `history-search-test-${windowCounter}`,
  );
  let controller: HistorySearchController | null = null;
  let renderCount = 0;

  function EpicsSearchProbe() {
    const routeSearch = parseHistorySearch(useSearch({ strict: false }));
    controller = useRouteHistorySearchState(routeSearch);
    renderCount += 1;
    return null;
  }

  const rootRoute = createRootRoute({ component: Outlet });
  const epicsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics",
    validateSearch: (search: Record<string, unknown>) => search,
    component: EpicsSearchProbe,
  });
  const epicTabRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([epicsRoute, epicTabRoute]),
    history,
  });
  const persistent = getHistoryController(router.history);
  if (persistent === null) throw new Error("expected persistent history");

  await router.load();
  render(<RouterProvider router={router} />);
  await act(async () => {
    await router.navigate({ to: "/epics" });
  });

  const latest = (): HistorySearchController => {
    if (controller === null) throw new Error("hook not mounted");
    return controller;
  };
  // `update` / `clear` are fire-and-forget; the navigation they start settles
  // through the router's own load promise.
  const run = async (action: () => void): Promise<void> => {
    await act(async () => {
      action();
      await router.latestLoadPromise;
    });
  };
  return {
    router,
    persistent,
    latest,
    run,
    renders: () => renderCount,
  };
}

describe("history search state hooks", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  });

  describe("ambient surfaces", () => {
    it("update persists to the store without touching a router", () => {
      const { result } = renderHook(() => useAmbientHistorySearchState());

      act(() => {
        result.current.update({ query: "api" });
      });
      act(() => {
        result.current.update({ ownershipScopes: ["shared"] });
      });

      expect(useHistorySearchStore.getState().search).toMatchObject({
        query: "api",
        ownershipScopes: ["shared"],
      });
      expect(result.current.search).toMatchObject({
        query: "api",
        ownershipScopes: ["shared"],
      });
    });

    it("clear resets the store", () => {
      useHistorySearchStore.setState({
        search: { ...DEFAULT_HISTORY_SEARCH, query: "stale" },
      });
      const { result } = renderHook(() => useAmbientHistorySearchState());

      act(() => {
        result.current.clear();
      });

      expect(useHistorySearchStore.getState().search).toEqual(
        DEFAULT_HISTORY_SEARCH,
      );
    });
  });

  describe("route surfaces over persistent history", () => {
    it("keystrokes, filters and sort replace the /epics entry in place", async () => {
      const { router, persistent, latest, run } = await mountRouteSearch();
      expect(persistent.getEntries()).toEqual([PRIOR_ROUTE, "/epics"]);

      await run(() => {
        latest().update({ query: "c" });
      });
      await run(() => {
        latest().update({ query: "co" });
      });
      await run(() => {
        latest().update({ query: "contribution" });
      });
      await run(() => {
        latest().update({
          ownershipScopes: ["shared"],
          sort: "title-asc",
          sortExplicit: true,
        });
      });
      await act(async () => {
        await router.navigate({ href: TARGET_ROUTE });
      });

      expect(persistent.getEntries()).toEqual([
        PRIOR_ROUTE,
        expect.stringContaining("historyQuery=contribution"),
        TARGET_ROUTE,
      ]);

      await act(async () => {
        router.history.back();
        await router.latestLoadPromise;
      });
      expect(router.state.location.pathname).toBe("/epics");
      expect(parseHistorySearch(router.state.location.search)).toMatchObject({
        query: "contribution",
        ownershipScopes: ["shared"],
        sort: "title-asc",
      });

      await act(async () => {
        router.history.back();
        await router.latestLoadPromise;
      });
      expect(router.state.location.pathname).toBe(PRIOR_ROUTE);
    });

    it("clear drops the search params in place without growing history", async () => {
      const { router, persistent, latest, run } = await mountRouteSearch();
      await run(() => {
        latest().update({
          query: "contribution",
          ownershipScopes: ["shared"],
        });
      });

      await run(() => {
        latest().clear();
      });

      expect(persistent.getEntries()).toEqual([PRIOR_ROUTE, "/epics"]);
      expect(latest().search).toEqual(DEFAULT_HISTORY_SEARCH);

      await act(async () => {
        router.history.back();
        await router.latestLoadPromise;
      });
      expect(router.state.location.pathname).toBe(PRIOR_ROUTE);
    });

    it("mirrors route search verbatim into the ambient store as it changes", async () => {
      const { latest, run } = await mountRouteSearch();

      await run(() => {
        latest().update({ query: "deep-linked", ownershipScopes: ["mine"] });
      });
      expect(useHistorySearchStore.getState().search).toMatchObject({
        query: "deep-linked",
        ownershipScopes: ["mine"],
      });

      await run(() => {
        latest().update({ query: "narrowed", ownershipScopes: [] });
      });
      expect(useHistorySearchStore.getState().search).toMatchObject({
        query: "narrowed",
        ownershipScopes: [],
      });
    });

    it("does not re-render on ambient store changes", async () => {
      const { latest, renders } = await mountRouteSearch();
      const rendersBeforeAmbientUpdate = renders();

      act(() => {
        useHistorySearchStore.getState().update({ query: "modal-only" });
      });

      expect(renders()).toBe(rendersBeforeAmbientUpdate);
      expect(latest().search).toEqual(DEFAULT_HISTORY_SEARCH);
    });
  });
});
