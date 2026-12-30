/**
 * The website's saved tabs come from IndexedDB, a moment after the first route.
 * The routes' own `beforeLoad` in a real router, with the real bridge mounted
 * late to stand for a slow read.
 */
import "fake-indexeddb/auto";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { clear, createStore, getMany, set, type UseStore } from "idb-keyval";
import { setHostedSignIn } from "@/lib/auth/hosted-sign-in";
import { setWebApp } from "@/lib/mobile-app";
import { tabNavigationController } from "@/lib/tab-navigation";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import {
  draftViewWindowKey,
  epicCanvasWindowKey,
  persistKey,
  tabsWindowKey,
} from "@/lib/persist";
import {
  isBrowserCanvasHydrated,
  markBrowserCanvasHydrated,
  markBrowserCanvasHydrating,
  whenBrowserCanvasHydrated,
} from "@/lib/tab-sync/browser-canvas-hydration";
import { bindAuthInvalidation } from "@/router";
import { EpicCanvasPersistLifecycleBridge } from "@/providers/epic-canvas-persist-lifecycle-bridge";
import { Route as IndexRoute } from "@/routes/index";
import { Route as TaskRoute } from "@/routes/task.$epicId.$tabId";
import { Route as TaskLinkRoute } from "@/routes/task.$epicId.index";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  CANVAS_BROWSER_DB_NAME,
  closeWindowRows,
  drainCanvasBrowserStorage,
} from "@/stores/epics/canvas/canvas-browser-storage";
import {
  setEpicCanvasBrowserPersistenceStorage,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { setTabsWindowStorage, useTabsStore } from "@/stores/tabs/store";

const mocks = vi.hoisted(() => ({
  holdRead: (_key: IDBValidKey): Promise<void> | null => null,
}));

// Holds back a chosen read; every other call is the real IndexedDB.
vi.mock("idb-keyval", async (importOriginal) => {
  const actual = await importOriginal<typeof import("idb-keyval")>();
  return {
    ...actual,
    get: async (key: IDBValidKey, store: UseStore | undefined) => {
      await mocks.holdRead(key);
      return actual.get<unknown>(key, store);
    },
  };
});

vi.mock("@/lib/browser-tab-identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/browser-tab-identity")>()),
  browserTabId: () => "w1",
  subscribeBrowserTabId: () => () => undefined,
}));

const USER = "user-1";

const rows = () => createStore(CANVAS_BROWSER_DB_NAME, "canvases");

type RouteGuard = (args: {
  context: object;
  params: object;
  search: object;
}) => Promise<void> | void;

const indexGuard = IndexRoute.options.beforeLoad as RouteGuard;
const taskGuard = TaskRoute.options.beforeLoad as RouteGuard;
const taskLinkGuard = TaskLinkRoute.options.beforeLoad as RouteGuard;
const context = { getAuthSnapshot: () => useAuthStore.getState() };

/** As the real root does, the bridge is mounted only while signed in. */
function Root() {
  const signedIn = useAuthStore((state) => state.status === "signed-in");
  return signedIn ? <TabNavigationRouteBridge /> : null;
}

function buildRouter(initialPath: string) {
  const root = createRootRoute({ component: Root });
  const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    beforeLoad: () =>
      indexGuard({ context, params: { epicId: "", tabId: "" }, search: {} }),
  });
  const task = createRoute({
    getParentRoute: () => root,
    path: "/task/$epicId/$tabId",
    beforeLoad: ({ params }) => taskGuard({ context, params, search: {} }),
  });
  const taskLink = createRoute({
    getParentRoute: () => root,
    path: "/task/$epicId/",
    beforeLoad: ({ params }) => taskLinkGuard({ context, params, search: {} }),
  });
  const draft = createRoute({
    getParentRoute: () => root,
    path: "/draft/new",
  });
  return createRouter({
    routeTree: root.addChildren([index, task, taskLink, draft]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

/** Loads `path` before the saved tabs are read, then lets them be read. */
async function loadAfterSlowRead(path: string): Promise<string> {
  const router = buildRouter(path);
  const load = router.load();
  let decided = false;
  void load.then(() => {
    decided = true;
  });
  await drainCanvasBrowserStorage();
  expect(decided).toBe(false);
  render(
    <EpicCanvasPersistLifecycleBridge>
      <div />
    </EpicCanvasPersistLifecycleBridge>,
  );
  await act(() => load);
  return router.state.location.pathname;
}

async function seedSavedTask(): Promise<void> {
  await set(
    epicCanvasWindowKey(USER, "w1"),
    JSON.stringify({
      state: {
        tabsById: {
          saved: {
            tabId: "saved",
            epicId: "epic-1",
            name: "A task",
            canvas: { root: null, activeGroupId: null },
            lastSeenAt: 1,
          },
        },
        openTabOrder: ["saved"],
        activeTabId: "saved",
        mostRecentTabIdByEpicId: { "epic-1": "saved" },
      },
      version: 1,
    }),
    rows(),
  );
}

describe("the website's routes and its saved tabs", () => {
  beforeEach(async () => {
    await clear(rows());
    setWebApp(true);
    markBrowserCanvasHydrating();
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: USER, userName: USER, email: "user-1@example.test" },
      contextMetadata: { userId: USER, username: USER },
    });
  });

  afterEach(async () => {
    cleanup();
    closeWindowRows();
    setTabsWindowStorage(null);
    setEpicCanvasBrowserPersistenceStorage(null);
    setWebApp(false);
    await drainCanvasBrowserStorage();
    await clear(rows());
    useTabsStore.persist.setOptions({ name: persistKey("tabs") });
    useTabsStore.setState(useTabsStore.getInitialState());
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
    useLandingDraftStore.setState(useLandingDraftStore.getInitialState());
    useAuthStore.getState().setSignedOutUnclassified();
  });

  async function seedSavedTaskInTheStrip(): Promise<void> {
    await seedSavedTask();
    await set(
      tabsWindowKey(USER, "w1"),
      JSON.stringify({
        state: {
          version: 2,
          items: [
            {
              kind: "tab",
              id: "tab:epic:saved",
              ref: { kind: "epic", id: "saved" },
            },
          ],
          activeItemId: "tab:epic:saved",
          systemTabs: { history: null, settings: null },
          activationHistory: [],
        },
        version: 2,
      }),
      rows(),
    );
  }

  async function mountAtBareAddress() {
    tabNavigationController.resetForTesting();
    tabNavigationController.resetHydrationForTesting();
    const router = buildRouter("/");
    onTestFinished(bindAuthInvalidation(router));
    render(
      <EpicCanvasPersistLifecycleBridge>
        <RouterProvider router={router} />
      </EpicCanvasPersistLifecycleBridge>,
    );
    await act(async () => {
      await drainCanvasBrowserStorage();
      await router.load();
    });
    return router;
  }

  async function openBareAddressWithBridge(): Promise<string> {
    await seedSavedTaskInTheStrip();
    const router = await mountAtBareAddress();
    return router.state.location.pathname;
  }

  /** Signs out, opens a draft at `/`, lets `seed` save tabs, and signs in. */
  async function signInAgainAtBareAddress(
    seed: () => Promise<void>,
  ): Promise<string> {
    const router = await mountAtBareAddress();
    await act(async () => {
      useAuthStore.getState().setSignedOut();
      await router.navigate({ to: "/" });
      useLandingDraftStore.getState().createDraft(null);
      await drainCanvasBrowserStorage();
    });
    await seed();
    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: USER,
          userName: USER,
          email: "user-1@example.test",
        },
        contextMetadata: { userId: USER, username: USER },
        namedRetirementAccountId: null,
      });
    });
    await act(async () => {
      await whenBrowserCanvasHydrated();
      await drainCanvasBrowserStorage();
      await router.load();
    });
    return router.state.location.pathname;
  }

  it("opens a new draft after a sign-in at / with nothing saved", async () => {
    const landed = await signInAgainAtBareAddress(() => Promise.resolve());

    const [draft] = useTabsStore.getState().stripOrder;
    expect(draft.kind).toBe("draft");
    expect(landed).toBe(`/draft/${draft.id}`);
  });

  it("takes the saved tab's address after a sign-in at /", async () => {
    expect(await signInAgainAtBareAddress(seedSavedTaskInTheStrip)).toBe(
      "/task/epic-1/saved",
    );
  });

  it("takes the address of the saved tab in front when opened at /", async () => {
    expect(await openBareAddressWithBridge()).toBe("/task/epic-1/saved");
  });

  it("stays at / with saved tabs", async () => {
    await seedSavedTask();

    expect(await loadAfterSlowRead("/")).toBe("/");
  });

  it("opens a new draft at / with nothing saved", async () => {
    expect(await loadAfterSlowRead("/")).toBe("/draft/new");
  });

  it("opens an addressed task under the tab it was saved in", async () => {
    await seedSavedTask();

    expect(await loadAfterSlowRead("/task/epic-1/stale")).toBe(
      "/task/epic-1/saved",
    );
  });

  it("opens a shared task link under the tab it was saved in", async () => {
    await seedSavedTask();

    expect(await loadAfterSlowRead("/task/epic-1")).toBe("/task/epic-1/saved");
  });

  it.each([
    ["before the link opens", true],
    ["while the saved tabs are read", false],
  ])(
    "keeps a shared task link as it is for a person signed out %s",
    async (_when, signedOutFirst) => {
      setHostedSignIn(true);
      onTestFinished(() => setHostedSignIn(false));
      const router = buildRouter("/task/epic-1#part");
      const signOut = () => useAuthStore.getState().setSignedOutUnclassified();
      if (signedOutFirst) signOut();
      const load = router.load();
      if (!signedOutFirst) signOut();
      markBrowserCanvasHydrated(null);
      await load;

      expect(router.state.location.href).toBe("/task/epic-1#part");
    },
  );

  it("opens an addressed task with nothing saved", async () => {
    expect(await loadAfterSlowRead("/task/epic-1/stale")).toBe(
      "/task/epic-1/stale",
    );
  });

  it.each([
    ["the preparation", null],
    ["the canvas", epicCanvasWindowKey(USER, "w1")],
    ["the draft view", draftViewWindowKey(USER, "w1")],
    ["the tab strip", tabsWindowKey(USER, "w1")],
  ])(
    "opens without the saved tabs when %s never answers, and keeps them",
    async (_stage, heldKey) => {
      await seedSavedTaskInTheStrip();
      const savedRows = () =>
        getMany(
          [epicCanvasWindowKey(USER, "w1"), tabsWindowKey(USER, "w1")],
          rows(),
        );
      const saved = await savedRows();
      const asked = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const hold = (): Promise<void> => {
        asked.resolve();
        return release.promise;
      };
      const router = buildRouter("/");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      let load: Promise<void>;
      try {
        if (heldKey === null) holdNextGetKey(hold);
        else mocks.holdRead = (key) => (key === heldKey ? hold() : null);
        load = router.load();
        render(
          <EpicCanvasPersistLifecycleBridge>
            <div />
          </EpicCanvasPersistLifecycleBridge>,
        );
        await act(() => asked.promise);
        await act(() => vi.advanceTimersByTimeAsync(5000));
        expect(isBrowserCanvasHydrated()).toBe(true);
      } finally {
        mocks.holdRead = () => null;
        release.resolve();
        vi.useRealTimers();
      }
      await act(() => load);
      expect(router.state.location.pathname).toBe("/draft/new");

      await act(() => drainCanvasBrowserStorage());
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
      expect(useTabsStore.getState().stripOrder).toEqual([]);
      useEpicCanvasStore.setState({ activeTabId: "other" });
      useTabsStore.setState({ stripOrder: [] });
      await drainCanvasBrowserStorage();
      expect(await savedRows()).toEqual(saved);
    },
  );
});

/** The page never hears back about the next `getKey` until `hold` settles. */
function holdNextGetKey(hold: () => Promise<void>): void {
  const getKey = vi
    .spyOn(IDBObjectStore.prototype, "getKey")
    .mockImplementationOnce(function (this: IDBObjectStore, key) {
      const request = this.getKey(key);
      request.addEventListener("success", (event) => {
        event.stopImmediatePropagation();
        void hold().then(() => {
          request.onsuccess?.call(request, event);
        });
      });
      return request;
    });
  onTestFinished(() => getKey.mockRestore());
}
