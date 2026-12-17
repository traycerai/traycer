import {
  Outlet,
  RouterProvider,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  isRedirect,
  useRouterState,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_HISTORY_SEARCH,
  parseHistorySearch,
  type HistorySearchState,
} from "@/lib/history-search";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { bindAccountPreferences } from "@/lib/persist/preference-storage";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import {
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { Route as EpicsIndexRoute } from "@/routes/epics/index";
import { HistorySurface } from "@/components/epics/history-surface";
import { __resetCloudEpicTasksClientsForTests } from "@/lib/cloud-epic-tasks-query/client-registry";

const outgoingQuery = "committed-query";
const historyOwners = {
  first: "history-account-a",
  second: "history-account-b",
};

const probe = vi.hoisted(() => ({
  owner: "",
  renders: [] as Array<{ owner: string; query: string }>,
}));

vi.mock("@/components/epics/epics-list-panel", async () => {
  const { useRouteHistorySearchState } =
    await import("@/hooks/home/use-history-search-state");
  return {
    EpicsListPanel: (props: { readonly routeSearch: HistorySearchState }) => {
      const controller = useRouteHistorySearchState(props.routeSearch);
      const query = controller.search.query;
      probe.renders.push({ owner: probe.owner, query });
      return (
        <section data-testid="history-list-panel">
          <output data-testid="history-query">{query}</output>
          <button
            data-testid="commit-history-query"
            type="button"
            onClick={() =>
              controller.update({
                query: outgoingQuery,
                ownershipScopes: ["shared"],
              })
            }
          >
            Commit search
          </button>
        </section>
      );
    },
  };
});

interface AccountSnapshot {
  readonly status: "signed-in";
  readonly contextMetadata: { readonly userId: string };
}

interface HistoryContext {
  readonly getAuthSnapshot: () => AccountSnapshot;
  readonly getHostClient: () => {
    getActiveHostId: () => string;
    getRequestContextUserId: () => string;
  };
  readonly queryClient: {
    prefetchQuery: (options: unknown) => Promise<void>;
  };
}

interface CapturedPrefetch {
  readonly owner: string;
  readonly options: unknown;
}

interface PreGuardObservation {
  readonly backHref: string;
  readonly hostHref: string | null;
  readonly host: HTMLElement | null;
  readonly visibleQuery: string | null;
  readonly listRendersSinceSwitch: ReadonlyArray<{
    owner: string;
    query: string;
  }>;
}

let historyWindowCount = 0;

function queryKeyContains(options: unknown, query: string): boolean {
  if (
    typeof options !== "object" ||
    options === null ||
    !("queryKey" in options)
  ) {
    throw new Error("Expected the actual History prefetch query options");
  }
  return JSON.stringify(options.queryKey).includes(query);
}

function createHistoryRouter(owner: { current: string }) {
  const hostId = "history-test-host";
  const prefetches: CapturedPrefetch[] = [];
  let observeNextIndexLoad = false;
  let renderStart = 0;
  let preGuardObservation: PreGuardObservation | null = null;
  let guardRedirect: unknown;
  recordNegotiatedHostManifest(hostId, {
    "epic.listTasks": { major: 1, minor: 11 },
  });

  const realBeforeLoad = EpicsIndexRoute.options.beforeLoad as (args: {
    readonly context: HistoryContext;
    readonly location: { readonly href: string; readonly state: unknown };
    readonly search: Readonly<Record<string, unknown>>;
  }) => unknown;
  const realLoader = EpicsIndexRoute.options.loader as (args: {
    readonly context: HistoryContext;
    readonly deps: { readonly historySearch: HistorySearchState };
    readonly location: { readonly state: unknown };
  }) => unknown;

  function Root() {
    return (
      <div
        data-testid="history-surface-host"
        data-location={useRouterLocationHref()}
      >
        <HistorySurface />
        <Outlet />
      </div>
    );
  }

  const root = createRootRouteWithContext<HistoryContext>()({
    component: Root,
  });
  const epics = createRoute({
    path: "/epics",
    getParentRoute: () => root,
  });
  const index = createRoute({
    path: "/",
    getParentRoute: () => epics,
    validateSearch: (search: Record<string, unknown>) => search,
    loaderDeps: ({ search }) => ({
      historySearch: parseHistorySearch(search),
    }),
    beforeLoad: async (args) => {
      if (observeNextIndexLoad) {
        observeNextIndexLoad = false;
        await Promise.resolve();
        const host = document.querySelector<HTMLElement>(
          '[data-testid="history-surface-host"]',
        );
        const query = document.querySelector<HTMLElement>(
          '[data-testid="history-query"]',
        );
        preGuardObservation = {
          backHref: args.location.href,
          hostHref: host?.dataset.location ?? null,
          host,
          visibleQuery: query?.textContent ?? null,
          listRendersSinceSwitch: probe.renders.slice(renderStart),
        };
      }
      try {
        realBeforeLoad(args);
      } catch (error) {
        if (isRedirect(error)) guardRedirect = error;
        throw error;
      }
    },
    loader: realLoader,
    staleTime: 0,
    component: () => null,
  });
  const epicTab = createRoute({
    path: "$epicId/$tabId",
    getParentRoute: () => epics,
    component: () => null,
  });
  const context: HistoryContext = {
    getAuthSnapshot: () => ({
      status: "signed-in",
      contextMetadata: { userId: owner.current },
    }),
    getHostClient: () => ({
      getActiveHostId: () => hostId,
      getRequestContextUserId: () => owner.current,
    }),
    queryClient: {
      prefetchQuery: (options) => {
        prefetches.push({ owner: owner.current, options });
        return Promise.resolve();
      },
    },
  };

  historyWindowCount += 1;
  const router = createRouter({
    routeTree: root.addChildren([epics.addChildren([index, epicTab])]),
    history: createPersistentMemoryHistory(
      "/epics/prior-epic/tab-1",
      `history-window-${historyWindowCount}`,
    ),
    context,
  });

  return {
    router,
    prefetches,
    armPreGuardObservation: (start: number) => {
      renderStart = start;
      observeNextIndexLoad = true;
    },
    getPreGuardObservation: () => preGuardObservation,
    getGuardRedirect: () => guardRedirect,
  };
}

function useRouterLocationHref(): string {
  return useRouterState({ select: ({ location }) => location.href });
}

async function bounded(operation: Promise<void>, stage: string): Promise<void> {
  let cancel: (() => void) | undefined;
  try {
    await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${stage}`)),
          5000,
        );
        cancel = () => clearTimeout(timer);
      }),
    ]);
  } finally {
    cancel?.();
  }
}

async function settleRouterLoad(
  router: { readonly latestLoadPromise: Promise<void> | undefined },
  stage: string,
): Promise<void> {
  // A guard redirect starts a second load before the first resolves.
  const initial = router.latestLoadPromise;
  if (initial) await bounded(initial, stage);
  const redirected = router.latestLoadPromise;
  if (redirected && redirected !== initial) await bounded(redirected, stage);
}

async function mountHistoryRouter(owner: { current: string }) {
  const harness = createHistoryRouter(owner);
  await bounded(harness.router.load(), "initial route load");
  render(<RouterProvider router={harness.router} />);
  await act(async () => {
    await settleRouterLoad(harness.router, "mounting the retained surface");
  });
  await act(async () => {
    await bounded(
      harness.router.navigate({ href: "/epics" }),
      "opening History",
    );
  });
  return harness;
}

function commitVisibleQuery(): void {
  fireEvent.click(screen.getByTestId("commit-history-query"));
}

beforeEach(() => {
  probe.owner = historyOwners.first;
  probe.renders = [];
  useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  window.localStorage.clear();
  setWindowWidth(PHONE_WIDTH);
});

afterEach(() => {
  cleanup();
  bindAccountPreferences(null);
  resetNegotiatedManifests();
  __resetCloudEpicTasksClientsForTests();
  restoreWindowWidth();
});

describe("retained History across account-scoped Back", () => {
  it("shows and prefetches the committed search after same-owner Back", async () => {
    const owner = { current: historyOwners.first };
    bindAccountPreferences({ accountId: owner.current, legacyEmail: null });
    const { router, prefetches } = await mountHistoryRouter(owner);

    commitVisibleQuery();
    await act(async () => {
      await settleRouterLoad(router, "committing History search");
    });
    expect(screen.getByTestId("history-query").textContent).toBe(outgoingQuery);
    expect(screen.getByTestId("commit-history-query")).not.toBeNull();

    await act(async () => {
      await bounded(
        router.navigate({ href: "/epics/target-epic/tab-2" }),
        "leaving History",
      );
    });
    const prefetchStart = prefetches.length;
    act(() => router.history.back());
    await act(async () => {
      await settleRouterLoad(router, "same-owner Back navigation");
    });

    expect(router.state.location.pathname).toBe("/epics");
    expect(parseHistorySearch(router.state.location.search).query).toBe(
      outgoingQuery,
    );
    expect(screen.getByTestId("history-query").textContent).toBe(outgoingQuery);
    expect(screen.getByTestId("commit-history-query")).not.toBeNull();
    expect(
      prefetches
        .slice(prefetchStart)
        .some(
          (entry) =>
            entry.owner === historyOwners.first &&
            queryKeyContains(entry.options, outgoingQuery),
        ),
    ).toBe(true);
  });

  it("keeps the committed search through Back after the same account signs out and in again", async () => {
    const owner = { current: historyOwners.first };
    bindAccountPreferences({ accountId: owner.current, legacyEmail: null });
    const { router } = await mountHistoryRouter(owner);

    commitVisibleQuery();
    await act(async () => {
      await settleRouterLoad(router, "committing History search");
    });
    await act(async () => {
      await bounded(
        router.navigate({ href: "/epics/target-epic/tab-2" }),
        "leaving History",
      );
    });
    act(() => bindAccountPreferences(null));
    act(() =>
      bindAccountPreferences({ accountId: owner.current, legacyEmail: null }),
    );
    act(() => router.history.back());
    await act(async () => {
      await settleRouterLoad(router, "Back after signing in again");
    });

    expect(router.state.location.pathname).toBe("/epics");
    expect(parseHistorySearch(router.state.location.search)).toMatchObject({
      query: outgoingQuery,
      ownershipScopes: ["shared"],
    });
    expect(screen.getByTestId("history-query").textContent).toBe(outgoingQuery);
  });

  it("rejects switched-owner Back before the retained surface or prefetch can reuse the outgoing search", async () => {
    const owner = { current: historyOwners.first };
    bindAccountPreferences({ accountId: owner.current, legacyEmail: null });
    const harness = await mountHistoryRouter(owner);

    commitVisibleQuery();
    await act(async () => {
      await settleRouterLoad(harness.router, "committing History search");
    });
    expect(screen.getByTestId("history-query").textContent).toBe(outgoingQuery);
    expect(screen.getByTestId("commit-history-query")).not.toBeNull();

    const retainedHost = screen.getByTestId("history-surface-host");
    await act(async () => {
      await bounded(
        harness.router.navigate({ href: "/epics/target-epic/tab-2" }),
        "leaving History",
      );
    });
    const renderStart = probe.renders.length;
    owner.current = historyOwners.second;
    probe.owner = owner.current;
    act(() =>
      bindAccountPreferences({ accountId: owner.current, legacyEmail: null }),
    );
    harness.armPreGuardObservation(renderStart);

    act(() => harness.router.history.back());
    await act(async () => {
      await settleRouterLoad(harness.router, "switched-owner Back redirect");
    });

    const beforeGuard = harness.getPreGuardObservation();
    expect(beforeGuard).not.toBeNull();
    expect(beforeGuard?.backHref).not.toContain(
      `historyQuery=${outgoingQuery}`,
    );
    expect(beforeGuard?.host === retainedHost).toBe(true);
    expect(beforeGuard?.hostHref).toBe(beforeGuard?.backHref);
    expect.soft(beforeGuard?.visibleQuery).not.toBe(outgoingQuery);
    expect
      .soft(
        harness.prefetches.some(
          (entry) =>
            entry.owner === historyOwners.second &&
            queryKeyContains(entry.options, outgoingQuery),
        ),
      )
      .toBe(false);
    expect(
      beforeGuard?.listRendersSinceSwitch.every(
        (entry) => entry.query !== outgoingQuery,
      ),
    ).toBe(true);
    expect(isRedirect(harness.getGuardRedirect())).toBe(true);

    expect(harness.router.state.location.pathname).toBe("/epics");
    expect(harness.router.state.location.search).not.toHaveProperty(
      "historyQuery",
    );
    expect(screen.getByTestId("history-query").textContent).toBe("");
    expect(screen.getByTestId("commit-history-query")).not.toBeNull();
    expect(
      probe.renders
        .slice(renderStart)
        .every((entry) => entry.query !== outgoingQuery),
    ).toBe(true);
  });
});
