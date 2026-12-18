import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
  useRouterState,
} from "@tanstack/react-router";
import { useState } from "react";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  HISTORY_SEARCH_DEBOUNCE_MS,
  isHistoryPath,
  parseHistorySearch,
  type HistorySearchPatch,
} from "@/lib/history-search";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import {
  applyDesktopClear,
  bindAccountPreferences,
  installedAccountPreferences,
  openDesktopPreferences,
  requestDesktopClear,
  subscribeAccountPreferences,
} from "@/lib/persist/preference-storage";
import {
  DesktopStateTestMain,
  freshAccountRecords,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { startAccountPreferenceEdge } from "@/providers/account-preference-edge";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";

const PRIOR_ROUTE = "/epics/prior-epic/tab-1";
const TARGET_ROUTE = "/epics/target-epic/tab-2";

let windowCounter = 0;

/**
 * Mounts `useRouteHistorySearchState` in the ROOT component of a REAL router
 * over persistent history, so it stays mounted (like `HistorySurface` inside
 * the keep-alive tab host) after navigating off `/epics`, retaining the last
 * `/epics` search. Starts at `PRIOR_ROUTE`, then navigates to `/epics`.
 *
 * `/epics` has `loaderDeps` on its search and a `loader` spy, so `loader`
 * counts route-loader runs; `holdNextLoader()` pauses the next loader run once
 * entered until `release()` is called.
 */
async function mountRouteSearch() {
  windowCounter += 1;
  const history = createPersistentMemoryHistory(
    PRIOR_ROUTE,
    `history-search-test-${windowCounter}`,
  );
  let controller: HistorySearchController | null = null;
  let renderCount = 0;
  let loaderGate: Promise<void> | null = null;
  let onLoaderEnter: (() => void) | null = null;
  const loader = vi.fn<() => void>();

  function HistorySearchHost() {
    const routeSearch = useRouterState({
      select: (s) =>
        isHistoryPath(s.location.pathname)
          ? parseHistorySearch(s.location.search)
          : undefined,
      structuralSharing: true,
    });
    const [lastRouteSearch, setLastRouteSearch] = useState(
      routeSearch ?? DEFAULT_HISTORY_SEARCH,
    );
    if (routeSearch !== undefined && routeSearch !== lastRouteSearch) {
      setLastRouteSearch(routeSearch);
    }
    controller = useRouteHistorySearchState(routeSearch ?? lastRouteSearch);
    renderCount += 1;
    return <Outlet />;
  }

  const rootRoute = createRootRoute({ component: HistorySearchHost });
  const epicsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics",
    validateSearch: (search: Record<string, unknown>) => search,
    loaderDeps: ({ search }) => ({ search }),
    loader: async () => {
      loader();
      const entered = onLoaderEnter;
      onLoaderEnter = null;
      entered?.();
      const held = loaderGate;
      loaderGate = null;
      if (held !== null) await held;
    },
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
    await router.navigate({ href: "/epics" });
  });

  const latest = (): HistorySearchController => {
    if (controller === null) throw new Error("hook not mounted");
    return controller;
  };
  const type = (query: string): void => {
    act(() => {
      latest().update({ query });
    });
  };
  // Lets a navigation the hook already started settle through the router's
  // own load promise.
  const settle = async (): Promise<void> => {
    await act(async () => {
      await router.latestLoadPromise;
    });
  };
  const commit = async (patch: HistorySearchPatch): Promise<void> => {
    act(() => {
      latest().update(patch);
    });
    await settle();
  };
  const advance = async (ms: number): Promise<void> => {
    await act(async () => {
      vi.advanceTimersByTime(ms);
      await router.latestLoadPromise;
    });
  };
  const holdNextLoader = (): {
    readonly entered: Promise<void>;
    readonly release: () => void;
  } => {
    let release = (): void => {};
    loaderGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      onLoaderEnter = resolve;
    });
    return { entered, release };
  };
  return {
    router,
    persistent,
    loader,
    latest,
    type,
    settle,
    commit,
    advance,
    holdNextLoader,
    renders: () => renderCount,
  };
}

function committedQuery(search: Record<string, unknown>): string {
  return parseHistorySearch(search).query;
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
    // The History page is the phone's: on a wide window with the app up the
    // route only passes on its way to the modal and does not mirror.
    beforeEach(() => {
      setWindowWidth(PHONE_WIDTH);
      vi.useFakeTimers();
    });
    afterEach(() => {
      act(() => bindAccountPreferences(null));
      vi.useRealTimers();
      restoreWindowWidth();
    });

    it("debounces typing into one replace navigation and one loader run", async () => {
      const { router, persistent, loader, latest, type, advance } =
        await mountRouteSearch();
      const loaderCallsAfterMount = loader.mock.calls.length;
      const expectUntouched = (): void => {
        expect(router.state.location.search).toEqual({});
        expect(persistent.getEntries()).toEqual([PRIOR_ROUTE, "/epics"]);
        expect(loader).toHaveBeenCalledTimes(loaderCallsAfterMount);
      };

      type("c");
      expect(latest().search).toMatchObject({ query: "c", sort: "relevance" });
      expectUntouched();
      await advance(100);
      type("co");
      expect(latest().search).toMatchObject({ query: "co", sort: "relevance" });
      expectUntouched();
      await advance(100);
      type("contribution");
      expect(latest().search).toMatchObject({
        query: "contribution",
        sort: "relevance",
      });
      expectUntouched();

      await advance(HISTORY_SEARCH_DEBOUNCE_MS);

      expect(loader).toHaveBeenCalledTimes(loaderCallsAfterMount + 1);
      expect(router.state.location.search).toMatchObject({
        historyQuery: "contribution",
      });
      expect(persistent.getEntries()).toEqual([
        PRIOR_ROUTE,
        expect.stringContaining("historyQuery=contribution"),
      ]);

      await act(async () => {
        await router.navigate({ href: TARGET_ROUTE });
      });
      await act(async () => {
        router.history.back();
        await router.latestLoadPromise;
      });
      expect(router.state.location.pathname).toBe("/epics");
      expect(committedQuery(router.state.location.search)).toBe("contribution");

      await act(async () => {
        router.history.back();
        await router.latestLoadPromise;
      });
      expect(router.state.location.pathname).toBe(PRIOR_ROUTE);
    });

    it.each([0, HISTORY_SEARCH_DEBOUNCE_MS * 2])(
      "drops a pending query before the next account filters after %i ms",
      async (delay) => {
        bindAccountPreferences({
          accountId: "history-account-a",
          legacyEmail: null,
        });
        const { router, latest, type, commit, advance } =
          await mountRouteSearch();
        type("query-from-account-a");
        act(() =>
          bindAccountPreferences({
            accountId: "history-account-b",
            legacyEmail: null,
          }),
        );
        expect(latest().search.query).toBe("");
        await advance(delay);
        await commit({ ownershipScopes: ["shared"] });
        await advance(HISTORY_SEARCH_DEBOUNCE_MS * 2);
        expect(parseHistorySearch(router.state.location.search)).toMatchObject({
          query: "",
          ownershipScopes: ["shared"],
        });
        expect(useHistorySearchStore.getState().search.query).toBe("");
      },
    );

    it("drops account A's query after debounce while its filter navigation is pending", async () => {
      bindAccountPreferences({
        accountId: "history-account-a",
        legacyEmail: null,
      });
      const { router, latest, type, settle, holdNextLoader } =
        await mountRouteSearch();

      type("query-from-account-a");
      const held = holdNextLoader();
      await act(async () => {
        vi.advanceTimersByTime(HISTORY_SEARCH_DEBOUNCE_MS);
        await held.entered;
      });
      act(() =>
        bindAccountPreferences({
          accountId: "history-account-b",
          legacyEmail: null,
        }),
      );
      act(() => latest().update({ ownershipScopes: ["shared"] }));
      await act(async () => {
        held.release();
        await router.latestLoadPromise;
      });
      await settle();

      expect(parseHistorySearch(router.state.location.search)).toMatchObject({
        query: "",
        ownershipScopes: ["shared"],
      });
    });

    describe("clearing", () => {
      it("update({ query: '' }) drops a pending draft without navigating", async () => {
        const { router, persistent, loader, latest, type, advance } =
          await mountRouteSearch();
        const loaderCallsAfterMount = loader.mock.calls.length;

        type("temp");
        act(() => {
          latest().update({ query: "" });
        });

        expect(latest().search.query).toBe("");
        await advance(HISTORY_SEARCH_DEBOUNCE_MS * 2);
        expect(latest().search.query).toBe("");
        expect(router.state.location.search).toEqual({});
        expect(persistent.getEntries()).toEqual([PRIOR_ROUTE, "/epics"]);
        expect(loader).toHaveBeenCalledTimes(loaderCallsAfterMount);
      });

      it("update({ query: '' }) clears a committed query at once and keeps filters", async () => {
        const { router, latest, commit, settle, advance } =
          await mountRouteSearch();
        await commit({ query: "old", ownershipScopes: ["shared"] });

        act(() => {
          latest().update({ query: "" });
        });
        expect(latest().search.query).toBe("");
        await settle();

        expect(parseHistorySearch(router.state.location.search)).toMatchObject({
          query: "",
          ownershipScopes: ["shared"],
        });
        expect(router.state.location.search).not.toHaveProperty("historyQuery");
        await advance(HISTORY_SEARCH_DEBOUNCE_MS);
        expect(latest().search.query).toBe("");
      });

      it("clear() replaces a pending draft and committed search in place", async () => {
        const { router, persistent, latest, type, commit, settle, advance } =
          await mountRouteSearch();
        await commit({ query: "old", ownershipScopes: ["shared"] });
        type("old2");

        act(() => {
          latest().clear();
        });
        expect(latest().search.query).toBe("");
        await settle();

        expect(router.state.location.search).toEqual({});
        expect(persistent.getEntries()).toEqual([PRIOR_ROUTE, "/epics"]);
        await advance(HISTORY_SEARCH_DEBOUNCE_MS * 2);
        expect(latest().search).toEqual(DEFAULT_HISTORY_SEARCH);
        expect(router.state.location.search).toEqual({});

        await act(async () => {
          router.history.back();
          await router.latestLoadPromise;
        });
        expect(router.state.location.pathname).toBe(PRIOR_ROUTE);
      });
    });

    it("a non-query patch folds the pending query into one immediate navigation", async () => {
      const { router, persistent, loader, type, commit, advance } =
        await mountRouteSearch();
      const loaderCallsAfterMount = loader.mock.calls.length;

      type("contribution");
      await commit({
        ownershipScopes: ["shared"],
        sort: "title-asc",
        sortExplicit: true,
      });

      expect(parseHistorySearch(router.state.location.search)).toMatchObject({
        query: "contribution",
        ownershipScopes: ["shared"],
        sort: "title-asc",
      });
      expect(persistent.getEntries()).toHaveLength(2);
      expect(loader).toHaveBeenCalledTimes(loaderCallsAfterMount + 1);

      await advance(HISTORY_SEARCH_DEBOUNCE_MS * 2);
      expect(persistent.getEntries()).toHaveLength(2);
      expect(loader).toHaveBeenCalledTimes(loaderCallsAfterMount + 1);
    });

    it("an external URL change adopts its query and cancels the stale timer", async () => {
      const { router, latest, type, advance } = await mountRouteSearch();

      type("draft");
      await act(async () => {
        await router.navigate({ href: "/epics?historyQuery=external" });
      });

      expect(latest().search.query).toBe("external");
      expect(useHistorySearchStore.getState().search.query).toBe("external");
      await advance(HISTORY_SEARCH_DEBOUNCE_MS * 2);
      expect(latest().search.query).toBe("external");
      expect(committedQuery(router.state.location.search)).toBe("external");
    });

    it("an external /epics filter navigation cancels a pending draft before its loader finishes", async () => {
      const { router, loader, latest, type, holdNextLoader } =
        await mountRouteSearch();

      type("draft");
      const held = holdNextLoader();
      let navigationPromise: Promise<void> | null = null;
      await act(async () => {
        navigationPromise = router.navigate({
          href: "/epics?historyOwnership=shared",
        });
        await held.entered;
      });
      const loaderCallsWhileHeld = loader.mock.calls.length;

      // Advance past the debounce while the external route is still loading;
      // cancellation must have happened in `onBeforeNavigate`, not on render.
      act(() => {
        vi.advanceTimersByTime(HISTORY_SEARCH_DEBOUNCE_MS * 2);
      });
      expect(loader).toHaveBeenCalledTimes(loaderCallsWhileHeld);
      expect(latest().search.query).toBe("");

      await act(async () => {
        held.release();
        await navigationPromise;
      });
      expect(latest().search).toMatchObject({
        query: "",
        ownershipScopes: ["shared"],
      });
      expect(router.state.location.search).not.toHaveProperty("historyQuery");
      expect(parseHistorySearch(router.state.location.search)).toMatchObject({
        query: "",
        ownershipScopes: ["shared"],
      });
    });

    it("an external /epics?historySort=recent navigation cancels a pending draft", async () => {
      const { router, latest, type, advance } = await mountRouteSearch();

      type("draft");
      await act(async () => {
        await router.navigate({ href: "/epics?historySort=recent" });
      });

      expect(latest().search).toMatchObject({
        query: "",
        sort: "recent",
        sortExplicit: true,
      });
      await advance(HISTORY_SEARCH_DEBOUNCE_MS * 2);
      expect(latest().search).toMatchObject({
        query: "",
        sort: "recent",
        sortExplicit: true,
      });
      expect(router.state.location.search).not.toHaveProperty("historyQuery");
    });

    it("Back to an earlier /epics entry cancels an uncommitted draft matching an in-flight write", async () => {
      const { router, latest, type, advance, holdNextLoader } =
        await mountRouteSearch();

      await act(async () => {
        await router.navigate({ href: "/epics?historyQuery=ab" });
      });
      // Separate the two `/epics` entries so persistent-history adjacent-duplicate
      // collapse does not merge the in-flight `replace` into the earlier entry.
      await act(async () => {
        await router.navigate({ href: TARGET_ROUTE });
      });
      await act(async () => {
        await router.navigate({ href: "/epics" });
      });

      type("ab");
      const held = holdNextLoader();
      await act(async () => {
        vi.advanceTimersByTime(HISTORY_SEARCH_DEBOUNCE_MS);
        await held.entered;
      });
      type("abc");
      expect(latest().search.query).toBe("abc");

      await act(async () => {
        router.history.go(-2);
        held.release();
        await router.latestLoadPromise;
      });
      expect(latest().search.query).toBe("ab");

      await advance(HISTORY_SEARCH_DEBOUNCE_MS * 2);
      expect(committedQuery(router.state.location.search)).toBe("ab");
      expect(latest().search.query).toBe("ab");
    });

    it("typing during an in-flight debounced navigation is not clobbered", async () => {
      const { router, latest, type, advance, holdNextLoader } =
        await mountRouteSearch();

      type("ab");
      const held = holdNextLoader();
      await act(async () => {
        vi.advanceTimersByTime(HISTORY_SEARCH_DEBOUNCE_MS);
        await held.entered;
      });
      type("abc");
      expect(latest().search.query).toBe("abc");

      await act(async () => {
        held.release();
        await router.latestLoadPromise;
      });
      expect(committedQuery(router.state.location.search)).toBe("ab");
      expect(latest().search.query).toBe("abc");

      await advance(HISTORY_SEARCH_DEBOUNCE_MS);
      expect(committedQuery(router.state.location.search)).toBe("abc");
      expect(latest().search.query).toBe("abc");
    });

    it("navigating off /epics cancels a pending debounce", async () => {
      const { router, persistent, type, advance } = await mountRouteSearch();

      type("pending");
      await act(async () => {
        await router.navigate({ href: TARGET_ROUTE });
      });
      await advance(HISTORY_SEARCH_DEBOUNCE_MS * 2);

      expect(router.state.location.pathname).toBe(TARGET_ROUTE);
      expect(router.state.location.search).not.toHaveProperty("historyQuery");
      expect(persistent.getEntries()).toEqual([
        PRIOR_ROUTE,
        "/epics",
        TARGET_ROUTE,
      ]);
    });

    it("mirrors committed route search verbatim into the ambient store", async () => {
      const { latest, type, commit, settle, advance } =
        await mountRouteSearch();

      type("deep");
      expect(useHistorySearchStore.getState().search.query).toBe("");
      await advance(HISTORY_SEARCH_DEBOUNCE_MS);
      expect(useHistorySearchStore.getState().search.query).toBe("deep");

      await commit({ ownershipScopes: ["mine"] });
      expect(useHistorySearchStore.getState().search).toMatchObject({
        query: "deep",
        ownershipScopes: ["mine"],
      });

      act(() => {
        latest().clear();
      });
      await settle();
      expect(useHistorySearchStore.getState().search).toEqual(
        DEFAULT_HISTORY_SEARCH,
      );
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

  describe("desktop same-account Local-data Clear and admission lifecycle", () => {
    const CLEAR_ACCOUNT = "history-clear-account-a";
    let main: DesktopStateTestMain | null = null;
    let stopEdge: (() => void) | null = null;

    function nextInstalled(accountId: string): Promise<void> {
      if (installedAccountPreferences() === accountId) return Promise.resolve();
      return new Promise((resolve) => {
        const stop = subscribeAccountPreferences(() => {
          if (installedAccountPreferences() === accountId) {
            stop();
            resolve();
          }
        });
      });
    }

    beforeEach(async () => {
      setWindowWidth(PHONE_WIDTH);
      main = await DesktopStateTestMain.create();
    });

    afterEach(async () => {
      stopEdge?.();
      stopEdge = null;
      cleanup();
      bindAccountPreferences(null);
      useAuthStore.setState({
        status: "signed-out",
        profile: null,
        contextMetadata: null,
      });
      restoreWindowWidth();
      if (main !== null) {
        await main.close();
        main = null;
      }
    });

    it("clears route search on same-account Local-data Clear and prevents pre-Clear route state from leaking into subsequent sort changes", async () => {
      if (main === null) throw new Error("expected DesktopStateTestMain");
      main.setSignedIn(CLEAR_ACCOUNT, "history-clear@example.com");
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: CLEAR_ACCOUNT,
          userName: "Alice",
          email: "history-clear@example.com",
        },
        contextMetadata: { userId: CLEAR_ACCOUNT, username: "Alice" },
      });
      await openDesktopPreferences(main.bridge);
      stopEdge = startAccountPreferenceEdge({ onLaterEdge: () => undefined });
      await act(() => nextInstalled(CLEAR_ACCOUNT));

      const { router, commit } = await mountRouteSearch();
      await commit({ query: "cleared-secret", ownershipScopes: ["shared"] });
      await main.flush();

      expect(parseHistorySearch(router.state.location.search)).toMatchObject({
        query: "cleared-secret",
        ownershipScopes: ["shared"],
      });
      expect(useHistorySearchStore.getState().search.query).toBe(
        "cleared-secret",
      );

      await act(async () => {
        applyDesktopClear(await requestDesktopClear());
        await router.latestLoadPromise;
      });
      expect(parseHistorySearch(router.state.location.search)).toEqual(
        DEFAULT_HISTORY_SEARCH,
      );
      expect(useHistorySearchStore.getState().search).toEqual(
        DEFAULT_HISTORY_SEARCH,
      );
      await act(() => nextInstalled(CLEAR_ACCOUNT));

      await commit({ sort: "title-asc", sortExplicit: true });
      await main.flush();

      const expectedPostClear = {
        ...DEFAULT_HISTORY_SEARCH,
        sort: "title-asc",
        sortExplicit: true,
      };
      expect(parseHistorySearch(router.state.location.search)).toEqual(
        expectedPostClear,
      );
      expect(useHistorySearchStore.getState().search).toEqual(
        expectedPostClear,
      );
      const loaded = await freshAccountRecords(main, CLEAR_ACCOUNT);
      expect(loaded?.records["traycer-gui-app:history-search"]?.value).toEqual({
        version: 1,
        state: { search: { sort: "title-asc", sortExplicit: true } },
      });
    });

    it("prevents an in-flight pre-Clear filter navigation from repopulating the store across Local-data Clear", async () => {
      if (main === null) throw new Error("expected DesktopStateTestMain");
      main.setSignedIn(CLEAR_ACCOUNT, "history-clear@example.com");
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: CLEAR_ACCOUNT,
          userName: "Alice",
          email: "history-clear@example.com",
        },
        contextMetadata: { userId: CLEAR_ACCOUNT, username: "Alice" },
      });
      await openDesktopPreferences(main.bridge);
      stopEdge = startAccountPreferenceEdge({ onLaterEdge: () => undefined });
      await act(() => nextInstalled(CLEAR_ACCOUNT));

      const { router, latest, commit, settle, holdNextLoader } =
        await mountRouteSearch();
      const held = holdNextLoader();
      act(() => {
        latest().update({
          query: "in-flight-secret",
          ownershipScopes: ["shared"],
        });
      });
      await held.entered;

      await act(async () => {
        applyDesktopClear(await requestDesktopClear());
      });
      await act(async () => {
        held.release();
        await settle();
      });
      expect(parseHistorySearch(router.state.location.search)).toEqual(
        DEFAULT_HISTORY_SEARCH,
      );
      expect(useHistorySearchStore.getState().search).toEqual(
        DEFAULT_HISTORY_SEARCH,
      );
      await act(() => nextInstalled(CLEAR_ACCOUNT));

      await commit({ sort: "title-asc", sortExplicit: true });
      await main.flush();

      expect(parseHistorySearch(router.state.location.search)).toEqual({
        ...DEFAULT_HISTORY_SEARCH,
        sort: "title-asc",
        sortExplicit: true,
      });
      expect(useHistorySearchStore.getState().search).toEqual({
        ...DEFAULT_HISTORY_SEARCH,
        sort: "title-asc",
        sortExplicit: true,
      });
    });

    it("keeps route search intact on non-Clear initial admission for the same account", async () => {
      if (main === null) throw new Error("expected DesktopStateTestMain");
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: CLEAR_ACCOUNT,
          userName: "Alice",
          email: "history-clear@example.com",
        },
        contextMetadata: { userId: CLEAR_ACCOUNT, username: "Alice" },
      });
      await openDesktopPreferences(main.bridge);
      stopEdge = startAccountPreferenceEdge({ onLaterEdge: () => undefined });

      const { router, commit } = await mountRouteSearch();
      await commit({
        query: "keep-on-initial-admission",
        ownershipScopes: ["shared"],
      });

      main.setSignedIn(CLEAR_ACCOUNT, "history-clear@example.com");
      await act(() => nextInstalled(CLEAR_ACCOUNT));

      expect(parseHistorySearch(router.state.location.search)).toMatchObject({
        query: "keep-on-initial-admission",
        ownershipScopes: ["shared"],
      });
    });
  });
});
