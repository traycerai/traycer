import { act, cleanup, render } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import type {
  NavigateOptions,
  UseNavigateResult,
} from "@tanstack/react-router";

import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import {
  applyDesktopClear,
  bindAccountPreferences,
  boundAccountPreferences,
  installedAccountPreferences,
  openDesktopPreferences,
  requestDesktopClear,
  subscribeAccountPreferences,
} from "@/lib/persist/preference-storage";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
  activateTabIntent,
  historyTabIntent,
  settingsTabIntent,
  draftTabIntent,
  promoteHistoryTabIntent,
  type TabActivationIntent,
  type TabNavigationOptions,
  tabNavigationController,
} from "@/lib/tab-navigation";
import {
  DEFAULT_HISTORY_SEARCH,
  parseHistorySearch,
} from "@/lib/history-search";
import { CURRENT_PERSIST_VERSION, persistKey, STORE_KEYS } from "@/lib/persist";
import { draftPathname, epicPathname } from "@/lib/routes";
import { STARTUP_NAVIGATION_INTENT_KEY } from "@/lib/host/startup-navigation-intent";
import { withOverlayCleared } from "@/lib/system-tab-overlay-search";
import { startAccountPreferenceEdge } from "@/providers/account-preference-edge";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  applyEpicCanvasDesktopProjection,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { tabItemId } from "@/stores/tabs/layout";
import type { TabRef } from "@/stores/tabs/types";
import type {
  DesktopJsonValue,
  DesktopPerWindowSnapshot,
} from "@/lib/windows/types";
import {
  applyLandingDraftDesktopProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import * as landingDrafts from "@/stores/home/landing-draft-store";
import { setWebApp } from "@/lib/mobile-app";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";
import * as preferenceStorage from "@/lib/persist/preference-storage";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";

interface HistoryObserverInput {
  readonly location: {
    readonly pathname: string;
    readonly state: unknown;
    readonly search: string;
    /** With its leading `#`, or empty. */
    readonly hash: string;
  };
  readonly action: {
    readonly type: "PUSH" | "REPLACE" | "BACK" | "FORWARD" | "GO";
  };
}

interface ReplaceCall {
  readonly path: string;
  readonly ignoreBlocker: boolean;
}

type TestEntryState =
  | { readonly __TSR_index: number }
  | { readonly __TSR_index: number; readonly __TSR_key: string }
  | {
      readonly __TSR_index: number;
      readonly __TSR_key: string;
      readonly [STARTUP_NAVIGATION_INTENT_KEY]: true;
    };

interface TestRouterLocation {
  readonly pathname: string;
  readonly search: Record<string, unknown>;
  readonly searchStr: string;
  /** Without its `#`. */
  readonly hash: string;
  readonly state:
    | TestEntryState
    | Record<string, never>
    | { readonly [STARTUP_NAVIGATION_INTENT_KEY]: true }
    | {
        readonly [STARTUP_NAVIGATION_INTENT_KEY]: true;
        readonly __traycerStartupMenuSettingsIntent: true;
      };
}

interface TestState {
  hydrated: boolean;
  routerStatus: "pending" | "idle";
  routerSubscribers: Array<() => void>;
  subscriber: ((input: HistoryObserverInput) => void) | null;
  replaceCalls: Array<ReplaceCall>;
  replaceKeySequence: number;
  onReplace: (() => void) | null;
  blockerRegistered: boolean;
  historyLocation: {
    readonly href: string;
    readonly state: TestEntryState;
  };
  readonly navigate: Mock<(options: NavigateOptions) => Promise<void>>;
  readonly parseSearch: Mock<(rawSearch: string) => Record<string, unknown>>;
  routerLocation: TestRouterLocation;
}

function parseCanonicalSearch(rawSearch: string): Record<string, unknown> {
  const parsed = Object.fromEntries(new URLSearchParams(rawSearch));
  return Object.fromEntries(
    Object.entries(parsed).map(([key, value]) => {
      try {
        return [key, JSON.parse(value)];
      } catch {
        return [key, value];
      }
    }),
  );
}

// Only the history is faked, and only because the notification TIMING is the
// subject under test: `@tanstack/history`'s `tryNavigation` is `async` and
// reaches the notifying task without executing an `await` only when blockers
// are skipped or none are registered. The controller and the persistence
// module are the real ones.
const testState = vi.hoisted<TestState>(() => ({
  hydrated: true,
  routerStatus: "idle",
  routerSubscribers: [],
  subscriber: null,
  replaceCalls: [],
  replaceKeySequence: 0,
  onReplace: null,
  blockerRegistered: false,
  /** The entry the fake history stands on, which `replace` moves. */
  historyLocation: {
    href: "/live",
    state: { __TSR_index: 0 },
  },
  navigate: vi.fn<(options: NavigateOptions) => Promise<void>>(() =>
    Promise.resolve(),
  ),
  parseSearch: vi.fn<(rawSearch: string) => Record<string, unknown>>(),
  routerLocation: {
    pathname: "/live",
    search: {},
    searchStr: "",
    hash: "",
    state: {},
  },
}));

vi.mock("@tanstack/react-router", () => ({
  useRouterState: (options: {
    select: (state: { location: typeof testState.routerLocation }) => string;
  }) => options.select({ location: testState.routerLocation }),
  useRouter: () => ({
    navigate: testState.navigate,
    options: { parseSearch: testState.parseSearch },
    // A GETTER, because the real router's `state.location` is live: reading it
    // twice across a navigation must not hand back the first value. Capturing
    // the object once would hide changes to the current location marker.
    get state() {
      return {
        location: testState.routerLocation,
        status: testState.routerStatus,
      };
    },
    subscribe: (_eventType: "onResolved", listener: () => void) => {
      testState.routerSubscribers.push(listener);
      return () => {
        testState.routerSubscribers = testState.routerSubscribers.filter(
          (candidate) => candidate !== listener,
        );
      };
    },
    history: {
      get location() {
        return testState.historyLocation;
      },
      subscribe: (listener: (input: HistoryObserverInput) => void) => {
        testState.subscriber = listener;
        return () => undefined;
      },
      replace: (
        path: string,
        _state: unknown,
        navigateOpts: { readonly ignoreBlocker: boolean } | undefined,
      ): void => {
        const ignoreBlocker = navigateOpts?.ignoreBlocker ?? false;
        testState.replaceCalls.push({ path, ignoreBlocker });
        testState.onReplace?.();
        const url = new URL(path, "http://restored.invalid");
        const nextState: TestEntryState = {
          __TSR_key: `replace-key-${++testState.replaceKeySequence}`,
          __TSR_index: testState.historyLocation.state.__TSR_index,
        };
        const commit = (): void => {
          testState.historyLocation = { href: path, state: nextState };
          testState.routerLocation = {
            pathname: url.pathname,
            search: testState.parseSearch(url.search),
            searchStr: url.search,
            hash: url.hash.slice(1),
            state: nextState,
          };
          testState.subscriber?.({
            location: {
              pathname: url.pathname,
              state: nextState,
              search: url.search,
              hash: url.hash,
            },
            action: { type: "REPLACE" },
          });
        };
        if (ignoreBlocker || !testState.blockerRegistered) {
          commit();
          return;
        }
        void Promise.resolve().then(commit);
      },
    },
  }),
}));

vi.mock("@/providers/windows-bridge-context", () => ({
  useWindowsBridgeHydrated: () => testState.hydrated,
}));

beforeEach(() => {
  testState.hydrated = true;
  testState.routerStatus = "idle";
  testState.routerSubscribers = [];
  testState.subscriber = null;
  testState.replaceCalls = [];
  testState.replaceKeySequence = 0;
  testState.onReplace = null;
  testState.blockerRegistered = false;
  testState.historyLocation = { href: "/live", state: { __TSR_index: 0 } };
  testState.navigate.mockClear();
  testState.parseSearch.mockReset();
  testState.parseSearch.mockImplementation(parseCanonicalSearch);
  testState.routerLocation = {
    pathname: "/live",
    search: {},
    searchStr: "",
    hash: "",
    state: {},
  };
  useTabsStore.setState({
    version: 2,
    items: [],
    activeItemId: null,
    stripOrder: [],
    systemTabs: { history: null, settings: null },
  });
  __resetTabNavigationControllerForTesting();
});

function settleRouter(): void {
  testState.routerStatus = "idle";
  for (const listener of [...testState.routerSubscribers]) listener();
}

function pendingSettingsSnapshot() {
  return {
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    landingDrafts: [],
    activeLandingDraftId: null,
    tabStripLayout: {
      version: 2,
      items: [
        {
          kind: "tab",
          id: "settings-item",
          ref: { kind: "settings", id: "settings" },
        },
      ],
      activeItemId: "settings-item",
      stripOrder: ["settings-item"],
      systemTabs: {
        history: null,
        settings: {
          id: "settings",
          kind: "settings",
          name: "Settings",
          lastPath: "/settings/general",
        },
      },
    },
    activeRoute: "/settings/general",
    landingRoutePending: true,
  };
}

afterEach(() => {
  cleanup();
  restoreWindowWidth();
  DesktopTabsPersistence.clearDesktopTabsPersistence();
  vi.restoreAllMocks();
  __resetTabNavigationControllerForTesting();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

/**
 * Models the real module's ONE-SHOT semantics: `consumeDesktopRestoredRoute`
 * nulls `pendingRestoredRoute` as it reads it. A stub that answered the same
 * route on every call could not tell "the token was spent" from "the token is
 * still pending", which is exactly the distinction the remount case below is
 * about.
 */
function seedRestoredRoute(route: string | null): void {
  let pending = route;
  vi.spyOn(
    DesktopTabsPersistence,
    "consumeDesktopRestoredRoute",
  ).mockImplementation(() => {
    const value = pending;
    pending = null;
    return value;
  });
}

it.each([true, false])(
  "follows a kept draft only when it replaces the routed tab (selected %s)",
  (selected) => {
    const blank = { kind: "draft", id: "blank" } as const;
    const source = { kind: "draft", id: "original" } as const;
    const kept = { kind: "draft", id: "kept" } as const;
    const show = (draft: typeof source | typeof kept) => {
      const refs = [blank, draft];
      useTabsStore.setState({
        items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
        stripOrder: refs,
        activeItemId: tabItemId(selected ? draft : blank),
      });
    };
    const drafts = useLandingDraftStore.getState();
    drafts.createDraftWithId(blank.id, null);
    drafts.createDraftWithId(source.id, null);
    show(source);
    const pathname = draftPathname(selected ? source.id : blank.id);
    testState.routerLocation = { ...testState.routerLocation, pathname };
    testState.historyLocation = {
      ...testState.historyLocation,
      href: pathname,
    };
    render(<TabNavigationRouteBridge />);
    testState.navigate.mockClear();
    vi.spyOn(landingDrafts, "replacedSiblingId").mockImplementation((row) =>
      row.id === kept.id ? source.id : undefined,
    );
    act(() => {
      drafts.createDraftWithId(kept.id, null);
      useLandingDraftStore.setState((state) => ({
        drafts: state.drafts.filter((row) => row.id !== source.id),
      }));
      show(kept);
    });
    expect(useTabsStore.getState().activeItemId).toBe(
      tabItemId(selected ? kept : blank),
    );
    if (!selected) {
      expect(testState.navigate).not.toHaveBeenCalled();
      return;
    }
    expect(testState.navigate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        to: "/draft/$draftId",
        params: { draftId: kept.id },
        replace: true,
      }),
    );
  },
);

describe("TabNavigationRouteBridge restored-route replacement", () => {
  it("keeps the bookkeeping replace unobserved even with a navigation blocker registered", async () => {
    // The skip flag is a synchronous window: raised, `replace` called, lowered.
    // A registered blocker makes `tryNavigation` await before it notifies, so
    // an unguarded replace would deliver REPLACE after the window closed and
    // the restored entry would reach the controller as an external commit -
    // losing the `preserveStartupFocus` handling used for startup work.
    testState.blockerRegistered = true;
    seedRestoredRoute("/restored?tab=1");
    const observed = vi.spyOn(tabNavigationController, "observeLocation");

    render(<TabNavigationRouteBridge />);
    await Promise.resolve();
    await Promise.resolve();

    expect(testState.replaceCalls).toEqual([
      { path: "/restored?tab=1", ignoreBlocker: true },
    ]);
    expect(observed).not.toHaveBeenCalled();
  });

  it.each([
    {
      restored: "settingsOverlay",
      open: "historyOverlay",
    },
    {
      restored: "historyOverlay",
      open: "settingsOverlay",
    },
  ] as const)(
    "replays a restored route that carried $restored with only the $open modal opened over the placeholder",
    async ({ restored, open }) => {
      seedRestoredRoute(`/epics/e1/tab-1?${restored}=true`);
      testState.routerLocation = {
        pathname: "/draft/new",
        search: { [open]: true },
        searchStr: `?${open}=true`,
        hash: "",
        state: {},
      };

      render(<TabNavigationRouteBridge />);
      await Promise.resolve();
      await Promise.resolve();

      expect(testState.replaceCalls).toEqual([
        { path: `/epics/e1/tab-1?${open}=true`, ignoreBlocker: true },
      ]);
    },
  );

  it("observes a genuine post-hydration entry with the parsed search shape", async () => {
    // Novelty guard for the assertion above - the subscription has to be live,
    // or "never observed" would hold against a bridge that never subscribed.
    // Also pins the shape contract: history hands the bridge a raw query
    // STRING, and the controller must receive a parsed object. A lossy
    // re-serializer here previously dropped every non-string param.
    testState.blockerRegistered = true;
    seedRestoredRoute(null);
    const observed = vi.spyOn(tabNavigationController, "observeLocation");
    const activeRoute = vi.spyOn(
      DesktopTabsPersistence,
      "updateDesktopTabsActiveRoute",
    );

    render(<TabNavigationRouteBridge />);
    await Promise.resolve();
    activeRoute.mockClear();

    testState.subscriber?.({
      location: {
        pathname: "/epics/e1",
        state: {},
        search: "?focusedAt=7&tab=b",
        hash: "",
      },
      action: { type: "PUSH" },
    });

    expect(observed).toHaveBeenCalledTimes(1);
    expect(observed.mock.calls[0][0]).toEqual({
      pathname: "/epics/e1",
      state: {},
      search: { focusedAt: 7, tab: "b" },
      hash: "",
    });
    expect(observed.mock.calls[0][1]).toBe("PUSH");
    // The persisted route keeps the RAW query string, leading `?` included.
    expect(activeRoute).toHaveBeenCalledWith("/epics/e1?focusedAt=7&tab=b");
  });

  it.each(["settings", "task"] as const)(
    "ends a %s address the same with and without a # part",
    async (page) => {
      // The Settings tab is the phone's Settings; a wider window shows the modal.
      setWindowWidth(PHONE_WIDTH);
      seedRestoredRoute(null);
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      const tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "A");
      const seeded = {
        canvas: useEpicCanvasStore.getState(),
        tabs: useTabsStore.getState(),
      };
      const pathname =
        page === "settings"
          ? "/settings/usage"
          : epicPathname({ epicId: "epic-a", tabId });
      const activeRoute = vi.spyOn(
        DesktopTabsPersistence,
        "updateDesktopTabsActiveRoute",
      );

      const arrive = async (hash: string) => {
        useEpicCanvasStore.setState(seeded.canvas, true);
        useTabsStore.setState(seeded.tabs, true);
        __resetTabNavigationControllerForTesting();
        testState.routerLocation = {
          pathname: "/live",
          search: {},
          searchStr: "",
          hash: "",
          state: {},
        };
        render(<TabNavigationRouteBridge />);
        await Promise.resolve();
        activeRoute.mockClear();
        testState.navigate.mockClear();

        act(() => {
          testState.routerLocation = {
            pathname,
            search: {},
            searchStr: "",
            hash: hash.slice(1),
            state: {},
          };
          testState.subscriber?.({
            location: { pathname, state: {}, search: "", hash },
            action: { type: "PUSH" },
          });
        });

        const { items, activeItemId, stripOrder, systemTabs } =
          useTabsStore.getState();
        const ended = {
          layout: { items, activeItemId, stripOrder, systemTabs },
          activeRoutes: activeRoute.mock.calls.map(([route]) => route),
          navigated: testState.navigate.mock.calls,
        };
        const copy: unknown = JSON.parse(JSON.stringify(ended));
        cleanup();
        return { copy, ended };
      };

      const plain = await arrive("");
      const hashed = await arrive("#section");

      expect(hashed.copy).toEqual(plain.copy);
      expect(plain.ended.activeRoutes).toContain(pathname);
      if (page === "settings") {
        expect(plain.ended.layout.systemTabs.settings?.lastPath).toBe(pathname);
        return;
      }
      expect(plain.ended.layout.activeItemId).toBe(
        tabItemId({ kind: "epic", id: tabId }),
      );
    },
  );

  it("lets an escape-hatch navigation made before hydration outrank the desktop restored route", () => {
    // The Settings tab is the phone's Settings; a wider window shows the modal.
    setWindowWidth(PHONE_WIDTH);
    // Here the mounted bridge observes the commit before hydration. The
    // current-location tests also cover commits missed by the subscription.
    testState.hydrated = false;
    seedRestoredRoute("/epics/epic-1/tab-1?focusPaneId=p1");
    // `rerender`, never a second `render`: a second mount is a second bridge
    // with fresh refs, which would consume the restored route for reasons that
    // have nothing to do with the behaviour under test.
    const { rerender } = render(<TabNavigationRouteBridge />);

    // The press commits `/settings/host` while Windows hydration is still in
    // flight - the ordering a cold launch actually produces.
    act(() => {
      testState.routerLocation = {
        pathname: "/settings/host",
        search: {},
        searchStr: "",
        hash: "",
        state: {},
      };
      testState.subscriber?.({
        location: {
          pathname: "/settings/host",
          // The escape hatch DECLARES itself (see `TraycerApp`); the marker is
          // what separates it from the routing traffic a launch makes on its
          // own, and it is why the restore below stands down.
          state: { [STARTUP_NAVIGATION_INTENT_KEY]: true },
          search: "",
          hash: "",
        },
        action: { type: "PUSH" },
      });
    });

    // Hydration lands afterwards, carrying the restored route with it.
    act(() => {
      testState.hydrated = true;
      rerender(<TabNavigationRouteBridge />);
    });

    expect(
      testState.replaceCalls,
      "the restored route must not overwrite an explicit user navigation",
    ).toEqual([]);
    expect(
      useTabsStore.getState().systemTabs.settings,
      "the queued settings commit must materialize once hydration releases",
    ).not.toBeNull();
  });

  // The desktop menu's "Settings…" item stamps a SECOND marker alongside the
  // startup one. The key is written as a literal here on purpose: this test
  // pins the wire key itself, not the exported constant. This bridge reads only
  // `isStartupNavigationIntent`, which the startup marker alone already
  // satisfies, so the twin below must behave IDENTICALLY to the case above -
  // the extra key must not change what this bridge does.
  it("lets a desktop-menu escape-hatch navigation (both markers) outrank the desktop restored route", () => {
    // The Settings tab is the phone's Settings; a wider window shows the modal.
    setWindowWidth(PHONE_WIDTH);
    testState.hydrated = false;
    seedRestoredRoute("/epics/epic-1/tab-1?focusPaneId=p1");
    const { rerender } = render(<TabNavigationRouteBridge />);

    act(() => {
      testState.routerLocation = {
        pathname: "/settings/host",
        search: {},
        searchStr: "",
        hash: "",
        state: {},
      };
      testState.subscriber?.({
        location: {
          pathname: "/settings/host",
          state: {
            [STARTUP_NAVIGATION_INTENT_KEY]: true,
            __traycerStartupMenuSettingsIntent: true,
          },
          search: "",
          hash: "",
        },
        action: { type: "PUSH" },
      });
    });

    act(() => {
      testState.hydrated = true;
      rerender(<TabNavigationRouteBridge />);
    });

    expect(
      testState.replaceCalls,
      "the restored route must not overwrite an explicit user navigation",
    ).toEqual([]);
    expect(
      useTabsStore.getState().systemTabs.settings,
      "the queued settings commit must materialize once hydration releases",
    ).not.toBeNull();
    expect(
      useTabsStore.getState().systemTabs.settings?.lastPath,
      "the extra menu marker must not change which path the settings tab opens to",
    ).toBe("/settings/host");
  });

  it("still restores the desktop route when a cold launch redirects itself to / before hydration", () => {
    // THE COUNTER-CASE, and the reason intent is DECLARED rather than inferred.
    // A cold launch REPLACES to `/` with no user input at all: every protected
    // route runs `requireSignedIn` (`src/lib/router-auth.ts`), which redirects
    // while the auth store is still `signed-out` and stored tokens validate.
    // Mounting the bridge earlier could expose this redirect. Treating it as
    // user navigation would veto restore and strand the window on the landing
    // page. `persistent-history.ts` also skips this transient `/`.
    testState.hydrated = false;
    seedRestoredRoute("/epics/epic-1/tab-1?focusPaneId=p1");

    const { rerender } = render(<TabNavigationRouteBridge />);

    act(() => {
      testState.routerLocation = {
        pathname: "/",
        search: {},
        searchStr: "",
        hash: "",
        state: {},
      };
      testState.subscriber?.({
        // No marker: nothing about this came from the user.
        location: { pathname: "/", state: {}, search: "", hash: "" },
        action: { type: "REPLACE" },
      });
    });

    act(() => {
      testState.hydrated = true;
      rerender(<TabNavigationRouteBridge />);
    });

    expect(
      testState.replaceCalls,
      "an auth-fallback redirect must not be mistaken for user intent",
    ).toEqual([
      { path: "/epics/epic-1/tab-1?focusPaneId=p1", ignoreBlocker: true },
    ]);
  });

  it.each(["row removal", "row close or move", "lost main agreement"] as const)(
    "drops a revoked draft restore while router settlement is pending after %s, keeping the non-draft fallback",
    async (cause) => {
      DesktopTabsPersistence.clearDesktopTabsPersistence();
      testState.routerStatus = "pending";
      const draftId = "pending-draft-restore";
      const draft = {
        id: draftId,
        content: { type: "doc" as const },
        selection: null,
        lastTouchedAt: 1,
        settings: null,
        workspace: null,
        closed: null,
      };
      useLandingDraftStore.getState().createDraftWithId(draftId, null);
      useTabsStore.setState({
        version: 2,
        items: [],
        activeItemId: null,
        stripOrder: [],
        systemTabs: { history: null, settings: null },
      });
      const fallbackRoute = "/settings/general";
      const initial = pendingSettingsSnapshot();
      DesktopTabsPersistence.hydrateDesktopTabs(initial, true, null);
      DesktopTabsPersistence.observeDesktopLandingRoute(initial);

      const { rerender } = render(<TabNavigationRouteBridge />);
      const admitted = {
        ...initial,
        landingRoutePending: false,
        landingAdmissionId: 41,
        landingDrafts: [draft],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      };
      act(() => {
        DesktopTabsPersistence.hydrateDesktopTabs(admitted, true, null);
        DesktopTabsPersistence.observeDesktopLandingRoute(admitted);
      });
      rerender(<TabNavigationRouteBridge />);

      const revoked = {
        ...admitted,
        landingAdmissionId:
          cause === "lost main agreement"
            ? undefined
            : admitted.landingAdmissionId,
        landingRoutePending: cause === "lost main agreement",
        landingDrafts:
          cause === "row close or move" ? [{ ...draft, closed: true }] : [],
        activeLandingDraftId: null,
        activeRoute: fallbackRoute,
      };
      act(() => {
        DesktopTabsPersistence.hydrateDesktopTabs(revoked, true, null);
        DesktopTabsPersistence.observeDesktopLandingRoute(revoked);
      });
      rerender(<TabNavigationRouteBridge />);

      expect(testState.replaceCalls).toEqual([]);
      act(() => {
        settleRouter();
      });
      await vi.waitFor(() => {
        expect(testState.replaceCalls).toEqual([
          { path: fallbackRoute, ignoreBlocker: true },
        ]);
      });
      expect(testState.replaceCalls.map(({ path }) => path)).not.toContain(
        `/draft/${draftId}`,
      );
      DesktopTabsPersistence.clearDesktopTabsPersistence();
    },
  );

  it.each([
    { clearLands: false, restored: "/draft/fenced-draft-restore" },
    { clearLands: true, restored: "/settings/general" },
  ])(
    "restores a main-agreed draft route at router settlement only while no Clear has landed (Clear lands: $clearLands)",
    async ({ clearLands, restored }) => {
      const accountId = "fence-account";
      const signedOut = useAuthStore.getState();
      onTestFinished(() => useAuthStore.setState(signedOut, true));
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: accountId, userName: accountId, email: "a@example.com" },
          { userId: accountId, username: accountId },
          [],
        );
      let clearRevision = 0;
      vi.spyOn(preferenceStorage, "desktopWriteAdmission").mockReturnValue({
        admissionId: 41,
        accountId,
        clearRevision: 0,
      });
      vi.spyOn(
        preferenceStorage,
        "currentDesktopClearRevision",
      ).mockImplementation(() => clearRevision);
      vi.spyOn(preferenceStorage, "boundAccountPreferences").mockReturnValue({
        accountId,
        legacyEmail: null,
      });
      vi.spyOn(
        preferenceStorage,
        "installedAccountPreferences",
      ).mockReturnValue(accountId);
      testState.routerStatus = "pending";
      const draftId = "fenced-draft-restore";
      useLandingDraftStore.getState().createDraftWithId(draftId, null);
      const initial = pendingSettingsSnapshot();
      DesktopTabsPersistence.hydrateDesktopTabs(initial, true, null);
      DesktopTabsPersistence.observeDesktopLandingRoute(initial);
      const { rerender } = render(<TabNavigationRouteBridge />);
      const admitted = {
        ...initial,
        landingRoutePending: false,
        landingAdmissionId: 41,
        landingClearRevision: 0,
        landingDrafts: [
          {
            id: draftId,
            content: { type: "doc" as const },
            selection: null,
            lastTouchedAt: 1,
            settings: null,
            workspace: null,
            closed: null,
          },
        ],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      };
      act(() => {
        DesktopTabsPersistence.hydrateDesktopTabs(admitted, true, null);
        DesktopTabsPersistence.observeDesktopLandingRoute(admitted);
      });
      rerender(<TabNavigationRouteBridge />);

      if (clearLands) clearRevision = 1;
      expect(testState.replaceCalls).toEqual([]);
      const replaced = Promise.withResolvers<void>();
      testState.onReplace = replaced.resolve;
      act(() => {
        settleRouter();
      });
      await replaced.promise;
      expect(testState.replaceCalls).toEqual([
        { path: restored, ignoreBlocker: true },
      ]);
    },
  );

  it.each([
    { action: "PUSH" as const, path: "/epics", expected: [] },
    {
      action: "REPLACE" as const,
      path: "/",
      expected: [{ path: "/settings/general", ignoreBlocker: true }],
    },
  ])(
    "preserves navigation intent across a pending-router remount for $action",
    async ({ action, path, expected }) => {
      testState.routerStatus = "pending";
      const initial = pendingSettingsSnapshot();
      DesktopTabsPersistence.hydrateDesktopTabs(initial, true, null);
      DesktopTabsPersistence.observeDesktopLandingRoute(initial);
      const mounted = render(<TabNavigationRouteBridge />);
      act(() => {
        testState.routerLocation = {
          pathname: path,
          search: {},
          searchStr: "",
          hash: "",
          state: {},
        };
        testState.subscriber?.({
          location: { pathname: path, state: {}, search: "", hash: "" },
          action: { type: action },
        });
      });
      mounted.unmount();
      render(<TabNavigationRouteBridge />);
      const settled = {
        ...initial,
        landingRoutePending: false,
        landingAdmissionId: 41,
      };
      act(() => {
        DesktopTabsPersistence.hydrateDesktopTabs(settled, true, null);
        DesktopTabsPersistence.observeDesktopLandingRoute(settled);
      });
      act(() => {
        settleRouter();
      });
      await vi.waitFor(() => expect(testState.replaceCalls).toEqual(expected));
    },
  );

  it("waits for the saved landing before resolving the automatic Start Page route", () => {
    const bootstrapPath = "/draft/new";
    const initial = pendingSettingsSnapshot();
    DesktopTabsPersistence.hydrateDesktopTabs(initial, true, null);
    DesktopTabsPersistence.observeDesktopLandingRoute(initial);
    testState.routerLocation = {
      pathname: bootstrapPath,
      search: {},
      searchStr: "",
      hash: "",
      state: {},
    };
    const synchronize = vi.spyOn(
      tabNavigationController,
      "synchronizeInitialLocation",
    );
    const writeRoute = vi.spyOn(
      DesktopTabsPersistence,
      "updateDesktopTabsActiveRoute",
    );
    const { rerender } = render(<TabNavigationRouteBridge />);
    act(() => {
      testState.subscriber?.({
        location: { pathname: bootstrapPath, state: {}, search: "", hash: "" },
        action: { type: "REPLACE" },
      });
    });
    expect(synchronize).not.toHaveBeenCalled();
    expect(writeRoute).not.toHaveBeenCalled();
    expect(useLandingDraftStore.getState().drafts).toEqual([]);

    const settled = {
      ...initial,
      landingRoutePending: false,
      landingAdmissionId: 41,
    };
    act(() => {
      DesktopTabsPersistence.hydrateDesktopTabs(settled, true, null);
      DesktopTabsPersistence.observeDesktopLandingRoute(settled);
      rerender(<TabNavigationRouteBridge />);
    });
    expect(synchronize).toHaveBeenCalled();
    expect(testState.replaceCalls).toContainEqual({
      path: "/settings/general",
      ignoreBlocker: true,
    });
  });

  it("accepts a user navigation while the automatic new-draft route is deferred", () => {
    const initial = pendingSettingsSnapshot();
    DesktopTabsPersistence.hydrateDesktopTabs(initial, true, null);
    DesktopTabsPersistence.observeDesktopLandingRoute(initial);
    testState.routerLocation = {
      pathname: "/draft/new",
      search: {},
      searchStr: "",
      hash: "",
      state: {},
    };
    render(<TabNavigationRouteBridge />);
    act(() => {
      testState.routerLocation = {
        pathname: "/epics",
        search: {},
        searchStr: "",
        hash: "",
        state: {},
      };
      testState.subscriber?.({
        location: { pathname: "/epics", state: {}, search: "", hash: "" },
        action: { type: "PUSH" },
      });
    });
    expect(useTabsStore.getState().systemTabs.history).not.toBeNull();
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("does not drain an earlier bootstrap location into a new draft", () => {
    const initial = {
      ...pendingSettingsSnapshot(),
      tabStripLayout: null,
      activeRoute: "/",
    };
    DesktopTabsPersistence.hydrateDesktopTabs(initial, true, null);
    DesktopTabsPersistence.observeDesktopLandingRoute(initial);
    testState.hydrated = false;
    const { rerender } = render(<TabNavigationRouteBridge />);
    act(() => {
      testState.subscriber?.({
        location: { pathname: "/", state: {}, search: "", hash: "" },
        action: { type: "REPLACE" },
      });
      testState.routerLocation = {
        pathname: "/draft/new",
        search: {},
        searchStr: "",
        hash: "",
        state: {},
      };
      testState.subscriber?.({
        location: { pathname: "/draft/new", state: {}, search: "", hash: "" },
        action: { type: "REPLACE" },
      });
      testState.hydrated = true;
      rerender(<TabNavigationRouteBridge />);
    });
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    act(() => {
      testState.routerLocation = {
        pathname: "/epics",
        search: {},
        searchStr: "",
        hash: "",
        state: {},
      };
      testState.subscriber?.({
        location: { pathname: "/epics", state: {}, search: "", hash: "" },
        action: { type: "PUSH" },
      });
    });
    expect(useTabsStore.getState().systemTabs.history).not.toBeNull();
  });

  it("resolves a user-pushed new-draft entry queued before hydration", () => {
    const initial = {
      ...pendingSettingsSnapshot(),
      tabStripLayout: null,
      activeRoute: "/",
    };
    DesktopTabsPersistence.hydrateDesktopTabs(initial, true, null);
    DesktopTabsPersistence.observeDesktopLandingRoute(initial);
    testState.hydrated = false;
    const { rerender } = render(<TabNavigationRouteBridge />);
    act(() => {
      testState.routerLocation = {
        pathname: "/draft/new",
        search: {},
        searchStr: "",
        hash: "",
        state: {},
      };
      testState.subscriber?.({
        location: { pathname: "/draft/new", state: {}, search: "", hash: "" },
        action: { type: "PUSH" },
      });
      testState.hydrated = true;
      rerender(<TabNavigationRouteBridge />);
    });
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    act(() => {
      const settled = {
        ...initial,
        landingRoutePending: false,
        landingAdmissionId: 41,
      };
      DesktopTabsPersistence.hydrateDesktopTabs(settled, true, null);
      DesktopTabsPersistence.observeDesktopLandingRoute(settled);
      rerender(<TabNavigationRouteBridge />);
    });
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
  });

  it("honours the escape-hatch marker on the current location even if the commit was never observed", () => {
    // The subscription is installed in a passive effect, so there is a gap
    // between first paint and it going live. The marker rides in history
    // state, so the decision does not depend on having watched the commit go
    // by - it is read off the location itself.
    testState.hydrated = false;
    seedRestoredRoute("/epics/epic-1/tab-1");
    const { rerender } = render(<TabNavigationRouteBridge />);

    act(() => {
      // Location changed with NO subscriber notification at all.
      testState.routerLocation = {
        pathname: "/settings/host",
        search: {},
        searchStr: "",
        hash: "",
        state: { [STARTUP_NAVIGATION_INTENT_KEY]: true },
      };
      testState.hydrated = true;
      rerender(<TabNavigationRouteBridge />);
    });

    expect(testState.replaceCalls).toEqual([]);
  });

  it("honours a desktop-menu escape-hatch marker (both markers) on the current location even if the commit was never observed", () => {
    testState.hydrated = false;
    seedRestoredRoute("/epics/epic-1/tab-1");
    const { rerender } = render(<TabNavigationRouteBridge />);

    act(() => {
      testState.routerLocation = {
        pathname: "/settings/host",
        search: {},
        searchStr: "",
        hash: "",
        state: {
          [STARTUP_NAVIGATION_INTENT_KEY]: true,
          __traycerStartupMenuSettingsIntent: true,
        },
      };
      testState.hydrated = true;
      rerender(<TabNavigationRouteBridge />);
    });

    expect(testState.replaceCalls).toEqual([]);
  });

  it("spends the launch route even when the escape hatch wins, so a later remount cannot replay it", () => {
    // Declining to APPLY the restored route is not a
    // reason to leave it PENDING: `pendingRestoredRoute` is cleared only by
    // `WindowsBridgeProvider`'s cleanup, and that provider outlives auth
    // changes, while `RootComponent` unmounts and remounts this bridge on
    // sign-out/sign-in. A stale token surviving that gap gets spent by the
    // later mount - after the location has lost the marker - and replaces
    // whatever the user is looking at with an epic from the previous session.
    seedRestoredRoute("/epics/stale-epic/stale-tab");
    testState.routerLocation = {
      pathname: "/settings/host",
      search: {},
      searchStr: "",
      hash: "",
      state: { [STARTUP_NAVIGATION_INTENT_KEY]: true },
    };

    const { unmount } = render(<TabNavigationRouteBridge />);
    expect(
      testState.replaceCalls,
      "the escape hatch outranks the restore on this mount",
    ).toEqual([]);

    // Sign-out unmounts the bridge; sign-in remounts it. By then the user has
    // navigated on, so the current location carries no marker.
    unmount();
    testState.routerLocation = {
      pathname: "/epics/current-epic/current-tab",
      search: {},
      searchStr: "",
      hash: "",
      state: {},
    };
    render(<TabNavigationRouteBridge />);

    expect(
      testState.replaceCalls,
      "a spent launch token must not be replayed onto a later session",
    ).toEqual([]);
  });

  it("does not replace at all when nothing was restored", async () => {
    seedRestoredRoute(null);

    render(<TabNavigationRouteBridge />);
    await Promise.resolve();

    expect(testState.replaceCalls).toEqual([]);
  });

  it("restores canonical multi-repo and multi-ownership filters after leaving History", async () => {
    seedRestoredRoute(null);
    testState.routerLocation = {
      pathname: "/epics",
      search: {},
      searchStr: "",
      hash: "",
      state: { __TSR_key: "history-start", __TSR_index: 0 },
    };
    render(<TabNavigationRouteBridge />);
    await Promise.resolve();

    const rawHistorySearch =
      "?historyQuery=persistence" +
      "&historyRepos=%5B%22traycerai%2Ftraycer%22%2C%22traycerai%2Ftraycer-internal%22%5D" +
      "&historyOwnership=%5B%22mine%22%2C%22shared%22%5D";
    act(() => {
      testState.subscriber?.({
        location: {
          pathname: "/epics",
          state: { __TSR_key: "history-filtered", __TSR_index: 1 },
          search: rawHistorySearch,
          hash: "",
        },
        action: { type: "PUSH" },
      });
    });
    expect(testState.parseSearch).toHaveBeenLastCalledWith(rawHistorySearch);

    const navigate = testState.navigate as UseNavigateResult<string>;
    act(() => {
      activateTabIntent(navigate, settingsTabIntent("general"), undefined);
    });
    act(() => {
      testState.subscriber?.({
        location: {
          pathname: "/settings/general",
          state: { __TSR_key: "settings", __TSR_index: 2 },
          search: "",
          hash: "",
        },
        action: { type: "PUSH" },
      });
    });

    testState.navigate.mockClear();
    act(() => {
      activateTabIntent(navigate, historyTabIntent(), {
        search: (previous) => withOverlayCleared(previous),
      });
    });

    expect(testState.navigate).toHaveBeenCalledTimes(1);
    const reactivation = testState.navigate.mock.calls[0]?.[0];
    expect(reactivation.search).toEqual({
      historyQuery: "persistence",
      historyRepos: ["traycerai/traycer", "traycerai/traycer-internal"],
      historyOwnership: ["mine", "shared"],
    });
  });
});

describe("TabNavigationRouteBridge restart with a startup REPLACE before the account snapshot", () => {
  /** A ref as plain data, so a strip built from it is a snapshot value. */
  type SnapshotRef = { readonly kind: TabRef["kind"]; readonly id: string };
  const historyRef: SnapshotRef = { kind: "history", id: "history" };
  const settingsRef: SnapshotRef = { kind: "settings", id: "settings" };
  const taskARef: SnapshotRef = { kind: "epic", id: "tab-a" };
  const taskBRef: SnapshotRef = { kind: "epic", id: "tab-b" };
  const historyTab = {
    id: "history",
    kind: "history",
    name: "History",
    lastPath: "/epics",
    openedAsTab: true,
  } as const;
  const settingsTab = {
    id: "settings",
    kind: "settings",
    name: "Settings",
    lastPath: "/settings/general",
    openedAsTab: true,
  } as const;

  const draftId = "draft-saved";
  const draftRef: SnapshotRef = { kind: "draft", id: draftId };
  const savedDraft = {
    id: draftId,
    content: { type: "doc" as const },
    selection: null,
    lastTouchedAt: 1,
    settings: null,
    workspace: null,
    closed: null,
  };
  const emptyNeutralSnapshot: DesktopPerWindowSnapshot = {
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    landingDrafts: [],
    activeLandingDraftId: null,
    tabStripLayout: null,
    activeRoute: null,
    landingAccountChanged: true,
    landingRoutePending: true,
  };

  function tabItem(ref: SnapshotRef) {
    return { kind: "tab" as const, id: tabItemId(ref), ref };
  }

  function strip(
    refs: readonly SnapshotRef[],
    selected: SnapshotRef,
    withHistory: boolean,
    withSettings: boolean,
  ) {
    return {
      version: 2,
      items: refs.map(tabItem),
      activeItemId: tabItemId(selected),
      systemTabs: {
        history: withHistory ? historyTab : null,
        settings: withSettings ? settingsTab : null,
      },
    };
  }

  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    applyLandingDraftDesktopProjection(emptyNeutralSnapshot);
  });

  afterEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    applyLandingDraftDesktopProjection(emptyNeutralSnapshot);
  });

  type StartupNavigationEvent =
    | { readonly kind: "bind-replace"; readonly pathname: string }
    | { readonly kind: "declared-intent"; readonly pathname: string }
    | { readonly kind: "unmarked-fresh-key"; readonly pathname: string };

  function startupEventState(
    navigation: StartupNavigationEvent,
    restoredState: TestEntryState,
  ): TestEntryState {
    if (navigation.kind === "bind-replace") return restoredState;
    if (navigation.kind === "declared-intent") {
      return {
        __TSR_key: "entry-2",
        __TSR_index: 1,
        [STARTUP_NAVIGATION_INTENT_KEY]: true,
      };
    }
    return {
      __TSR_key: "entry-2",
      __TSR_index: 1,
    };
  }

  /**
   * One restart: the controller starts unready (as in production), the neutral
   * account-change reset clears canvas, drafts and strip, the bridge observes
   * `navigation` before hydration, and then main's admitted snapshot projects
   * canvas, drafts and tabs before the bridge replays and synchronizes.
   */
  function restart(input: {
    readonly savedStrip: DesktopJsonValue;
    readonly activeRoute: string;
    readonly navigation: StartupNavigationEvent;
  }): void {
    testState.hydrated = false;
    __resetTabNavigationHydrationForTesting();
    applyEpicCanvasDesktopProjection(emptyNeutralSnapshot);
    applyLandingDraftDesktopProjection(emptyNeutralSnapshot);
    DesktopTabsPersistence.hydrateDesktopTabs(emptyNeutralSnapshot, true, null);
    DesktopTabsPersistence.observeDesktopLandingRoute(emptyNeutralSnapshot);

    // The restored entry already exists when the window's bridge mounts.
    const restoredState: TestEntryState = {
      __TSR_key: "entry-1",
      __TSR_index: 0,
    };
    const restoredPath =
      input.navigation.kind === "bind-replace"
        ? input.navigation.pathname
        : input.activeRoute;
    testState.historyLocation = { href: restoredPath, state: restoredState };
    testState.routerLocation = {
      pathname: restoredPath,
      search: {},
      searchStr: "",
      hash: "",
      state: restoredState,
    };
    const { rerender } = render(<TabNavigationRouteBridge />);
    // A real navigation or deep link lands on a fresh entry key; the bind's
    // in-place REPLACE keeps the window's existing key.
    const state = startupEventState(input.navigation, restoredState);
    testState.historyLocation = {
      href: input.navigation.pathname,
      state,
    };
    testState.routerLocation = {
      pathname: input.navigation.pathname,
      search: {},
      searchStr: "",
      hash: "",
      state,
    };
    act(() => {
      testState.subscriber?.({
        location: {
          pathname: input.navigation.pathname,
          state,
          search: "",
          hash: "",
        },
        action: { type: "REPLACE" },
      });
    });

    const admitted: DesktopPerWindowSnapshot = {
      epicTabs: [
        { id: "tab-a", epicId: "epic-a", name: "Alpha" },
        { id: "tab-b", epicId: "epic-b", name: "Beta" },
      ],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [savedDraft],
      activeLandingDraftId: null,
      tabStripLayout: input.savedStrip,
      activeRoute: input.activeRoute,
      landingAccountChanged: true,
      landingRoutePending: false,
      landingAdmissionId: 41,
      landingPlacements: [{ ref: draftRef, index: 0 }],
    };
    act(() => {
      applyEpicCanvasDesktopProjection(admitted);
      applyLandingDraftDesktopProjection(admitted);
      DesktopTabsPersistence.hydrateDesktopTabs(admitted, true, null);
      DesktopTabsPersistence.observeDesktopLandingRoute(admitted);
      testState.hydrated = true;
      rerender(<TabNavigationRouteBridge />);
    });
  }

  function expectAdmittedDraftAndCanvas(): void {
    expect(useLandingDraftStore.getState().drafts.map((d) => d.id)).toEqual([
      draftId,
    ]);
    expect(Object.keys(useEpicCanvasStore.getState().tabsById).sort()).toEqual([
      "tab-a",
      "tab-b",
    ]);
  }

  it("keeps History opened as a tab, and selected, when the bind REPLACEs in place before hydration", () => {
    restart({
      savedStrip: strip([taskARef, historyRef], historyRef, true, false),
      activeRoute: "/epics",
      navigation: { kind: "bind-replace", pathname: "/epics" },
    });

    const tabs = useTabsStore.getState();
    expect(tabs.systemTabs.history?.openedAsTab).toBe(true);
    expect(tabs.items).toEqual([
      tabItem(draftRef),
      tabItem(taskARef),
      tabItem(historyRef),
    ]);
    expect(tabs.activeItemId).toBe(tabItemId(historyRef));
    expectAdmittedDraftAndCanvas();
    // The in-place REPLACE is not a startup navigation, so the bridge replays
    // the saved route and advances the router to the fresh replay key.
    expect(testState.replaceCalls).toEqual([
      { path: "/epics", ignoreBlocker: true },
    ]);
    expect(testState.routerLocation.pathname).toBe("/epics");
    expect(testState.routerLocation.state).toMatchObject({
      __TSR_key: "replace-key-1",
    });
  });

  it("keeps Settings opened as a tab, and selected, when the bind REPLACEs in place before hydration", () => {
    restart({
      savedStrip: strip([taskARef, settingsRef], settingsRef, false, true),
      activeRoute: "/settings/general",
      navigation: { kind: "bind-replace", pathname: "/settings/general" },
    });

    const tabs = useTabsStore.getState();
    expect(tabs.systemTabs.settings?.openedAsTab).toBe(true);
    expect(tabs.items).toEqual([
      tabItem(draftRef),
      tabItem(taskARef),
      tabItem(settingsRef),
    ]);
    expect(tabs.activeItemId).toBe(tabItemId(settingsRef));
    expectAdmittedDraftAndCanvas();
  });

  it("keeps the saved task tab selected, and the History and Settings tabs, after the in-place REPLACE", () => {
    restart({
      savedStrip: strip(
        [historyRef, taskARef, settingsRef],
        taskARef,
        true,
        true,
      ),
      activeRoute: "/epics/epic-a/tab-a",
      navigation: { kind: "bind-replace", pathname: "/epics/epic-a/tab-a" },
    });

    const tabs = useTabsStore.getState();
    expect(tabs.activeItemId).toBe(tabItemId(taskARef));
    expect(tabs.systemTabs.history?.openedAsTab).toBe(true);
    expect(tabs.systemTabs.settings?.openedAsTab).toBe(true);
    expect(tabs.items).toEqual([
      tabItem(draftRef),
      tabItem(historyRef),
      tabItem(taskARef),
      tabItem(settingsRef),
    ]);
    expectAdmittedDraftAndCanvas();
  });

  it.each([
    {
      kind: "declared-intent" as const,
      label: "declared startup navigation",
    },
    {
      kind: "unmarked-fresh-key" as const,
      label: "unmarked fresh-key task link",
    },
  ])(
    "selects a task from a $label and keeps the saved strip's ordered tabs",
    ({ kind }) => {
      restart({
        savedStrip: strip([taskARef, historyRef], historyRef, true, false),
        activeRoute: "/epics",
        navigation: { kind, pathname: "/epics/epic-b/tab-b" },
      });

      const tabs = useTabsStore.getState();
      expect(testState.replaceCalls).toEqual([]);
      expect(testState.routerLocation.pathname).toBe("/epics/epic-b/tab-b");
      expect(tabs.activeItemId).toBe(tabItemId(taskBRef));
      expect(tabs.systemTabs.history?.openedAsTab).toBe(true);
      expect(tabs.items).toEqual([
        tabItem(draftRef),
        tabItem(taskARef),
        tabItem(historyRef),
        tabItem(taskBRef),
      ]);
      expectAdmittedDraftAndCanvas();
    },
  );

  function savedTaskSplitWithEmptyPane() {
    const emptyRightSplit = {
      kind: "split" as const,
      id: "split-task-empty",
      left: { kind: "tab" as const, ref: taskARef },
      right: { kind: "empty" as const },
      focusedSide: "right" as const,
      routeBackingSide: "left" as const,
      leftRatio: 0.5,
    };
    const savedSplitStrip = {
      version: 2,
      items: [emptyRightSplit, tabItem(historyRef)],
      activeItemId: emptyRightSplit.id,
      systemTabs: { history: historyTab, settings: null },
    };
    return { emptyRightSplit, savedSplitStrip };
  }

  it("keeps focus on a saved empty split pane across a pre-replay bind REPLACE and fresh-key replay, while focusing the task on an actual navigation", () => {
    const { emptyRightSplit, savedSplitStrip } = savedTaskSplitWithEmptyPane();
    restart({
      savedStrip: savedSplitStrip,
      activeRoute: "/epics/epic-a/tab-a",
      navigation: { kind: "bind-replace", pathname: "/epics/epic-a/tab-a" },
    });

    expect(testState.replaceCalls).toEqual([
      { path: "/epics/epic-a/tab-a", ignoreBlocker: true },
    ]);
    expect(testState.routerLocation.state).toMatchObject({
      __TSR_key: "replace-key-1",
    });
    expect(useTabsStore.getState().activeItemId).toBe(emptyRightSplit.id);
    expect(useTabsStore.getState().items).toEqual([
      tabItem(draftRef),
      emptyRightSplit,
      tabItem(historyRef),
    ]);
    expectAdmittedDraftAndCanvas();

    // An actual navigation to the task after synchronization focuses the task side.
    const actualNavState = { __TSR_key: "entry-actual-nav", __TSR_index: 1 };
    testState.historyLocation = {
      href: "/epics/epic-a/tab-a",
      state: actualNavState,
    };
    testState.routerLocation = {
      pathname: "/epics/epic-a/tab-a",
      search: {},
      searchStr: "",
      hash: "",
      state: actualNavState,
    };
    act(() => {
      testState.subscriber?.({
        location: {
          pathname: "/epics/epic-a/tab-a",
          state: actualNavState,
          search: "",
          hash: "",
        },
        action: { type: "PUSH" },
      });
    });

    expect(useTabsStore.getState().items).toEqual([
      tabItem(draftRef),
      { ...emptyRightSplit, focusedSide: "left" },
      tabItem(historyRef),
    ]);
  });

  it("focuses the task side of a saved empty-focused split when an unmarked fresh-key task link arrives before hydration", () => {
    const { emptyRightSplit, savedSplitStrip } = savedTaskSplitWithEmptyPane();
    restart({
      savedStrip: savedSplitStrip,
      activeRoute: "/epics/epic-a/tab-a",
      navigation: {
        kind: "unmarked-fresh-key",
        pathname: "/epics/epic-a/tab-a",
      },
    });

    expect(testState.replaceCalls).toEqual([]);
    expect(useTabsStore.getState().activeItemId).toBe(emptyRightSplit.id);
    expect(useTabsStore.getState().items).toEqual([
      tabItem(draftRef),
      { ...emptyRightSplit, focusedSide: "left" },
      tabItem(historyRef),
    ]);
    expectAdmittedDraftAndCanvas();
  });
});

it("keeps the query through same-account retirement with an inactive promoted History tab", () =>
  verifyHistoryReturn("none"));

it("honors a clear from another window before the first History activation after sign-in", () =>
  verifyHistoryReturn("same"));

it("keeps the retained History query when another account clears its search", () =>
  verifyHistoryReturn("other"));

async function verifyHistoryReturn(
  clear: "none" | "same" | "other",
): Promise<void> {
  const accountId = "history-inactive-signout-account";
  const email = "history-inactive@example.com";
  const committedQuery = "committed-history-query";
  const newerQuery = "buffered-history-query";
  const priorBinding = boundAccountPreferences();
  const priorAuth = useAuthStore.getState();
  const navigate = testState.navigate as UseNavigateResult<string>;
  const main = await DesktopStateTestMain.create();
  let stopEdge: (() => void) | null = null;

  const nextInstalled = (owner: string): Promise<void> => {
    if (installedAccountPreferences() === owner) return Promise.resolve();
    return new Promise((resolve) => {
      const stop = subscribeAccountPreferences(() => {
        if (installedAccountPreferences() === owner) {
          stop();
          resolve();
        }
      });
    });
  };

  const signIn = (userId: string): void => {
    main.setSignedIn(userId, email);
    useAuthStore
      .getState()
      .setSignedIn(
        { userId, userName: "Alice", email },
        { userId, username: "Alice" },
        [],
      );
  };

  const clearInOtherWindow = async (owner: string): Promise<void> => {
    const sibling = main.openWindow("window-2");
    const { admissionId } = await sibling.admission();
    await sibling.loadAccount({
      requestId: "load-history",
      admissionId,
      accountId: owner,
      appliedClearRevision: 0,
      importReport: { kind: "complete", values: {} },
      emailImport: null,
    });
    const delivered = Promise.withResolvers<void>();
    const stop = useHistorySearchStore.subscribe(({ hasMemory, search }) => {
      if (hasMemory && search.query === "") delivered.resolve();
    });
    try {
      await sibling.setItem({
        requestId: "clear-history",
        id: { key: persistKey(STORE_KEYS.historySearch), accountId: owner },
        admissionId,
        value: {
          version: CURRENT_PERSIST_VERSION,
          state: { search: { query: "" } },
        },
      });
      await delivered.promise;
    } finally {
      stop();
    }
  };

  try {
    signIn(accountId);
    await openDesktopPreferences(main.bridge);
    stopEdge = startAccountPreferenceEdge({ onLaterEdge: () => undefined });
    await nextInstalled(accountId);

    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("history-inactive-start-page-draft", null);
    const draft = draftTabIntent(draftId);
    const history = historyTabIntent();
    let index = 0;
    const activate = (
      intent: TabActivationIntent,
      options: TabNavigationOptions | undefined,
    ): string => {
      testState.navigate.mockClear();
      expect(activateTabIntent(navigate, intent, options)).toBe(true);
      expect(testState.navigate).toHaveBeenCalledTimes(1);
      const [navigation] = testState.navigate.mock.calls[0];
      if (typeof navigation.state !== "function")
        throw new Error("Missing navigation state updater");
      const state = navigation.state({
        __TSR_index: index,
        __TSR_key: String(index),
        key: undefined,
      });
      if (!navigation.replace) index += 1;
      const isDraft = intent.kind === "draft";
      expect(navigation.to).toBe(isDraft ? "/draft/$draftId" : "/epics");
      const search = navigation.search ?? {};
      if (typeof search !== "object")
        throw new Error("Expected a concrete tab search");
      const location = {
        pathname: isDraft ? draftPathname(draftId) : "/epics",
        state: { ...state, __TSR_index: index, __TSR_key: crypto.randomUUID() },
        search,
      };
      tabNavigationController.setLocationReader(() => location);
      tabNavigationController.observeLocation(
        location,
        navigation.replace ? "REPLACE" : "PUSH",
        navigate,
      );
      return parseHistorySearch(search).query;
    };

    activate(promoteHistoryTabIntent(), {
      search: { historyQuery: committedQuery },
    });
    expect(useTabsStore.getState().systemTabs.history?.openedAsTab).toBe(true);
    useHistorySearchStore.getState().update({ query: newerQuery });
    activate(draft, undefined);
    expect(activate(history, undefined)).toBe(newerQuery);

    activate(draft, undefined);
    await main.flush();
    if (clear === "same") {
      expect(useHistorySearchStore.getState().search.query).toBe(newerQuery);
      await clearInOtherWindow(accountId);
      expect(useHistorySearchStore.getState().search.query).toBe("");
    }
    main.setSignedOut();
    useAuthStore.getState().setSignedOut();
    await main.service.retireAccount({
      requestId: `retire-${accountId}`,
      accountId,
      accepted: () => main.admissions.retire(accountId),
    });
    if (clear === "other") {
      const other = "history-other-account";
      signIn(other);
      await nextInstalled(other);
      await clearInOtherWindow(other);
    }
    signIn(accountId);
    await nextInstalled(accountId);
    expect(useHistorySearchStore.getState().hasMemory).toBe(false);
    expect(useHistorySearchStore.getState().search).toEqual(
      DEFAULT_HISTORY_SEARCH,
    );
    expect(useLandingDraftStore.getState().activeDraftId).toBe(draftId);
    expect(useTabsStore.getState().systemTabs.history?.openedAsTab).toBe(true);
    expect(activate(history, undefined)).toBe(
      clear === "same" ? "" : newerQuery,
    );
    if (clear !== "none") return;

    activate(draft, undefined);
    useHistorySearchStore.getState().clear();
    expect(activate(history, undefined)).toBe("");

    activate(history, { search: { historyQuery: committedQuery } });
    activate(draft, undefined);
    applyDesktopClear(await requestDesktopClear());
    await nextInstalled(accountId);
    expect(activate(history, undefined)).toBe("");
  } finally {
    stopEdge?.();
    bindAccountPreferences(priorBinding);
    useAuthStore.setState(priorAuth, true);
    await main.close();
  }
}

describe("a draft another browser tab ended", () => {
  afterEach(() => {
    setWebApp(false);
    useAuthStore.getState().setSignedOut();
    window.localStorage.clear();
  });

  /** The bridge on draft "here", with the other tab's end of a draft to hand. */
  function onDraft(web: boolean): () => void {
    setWebApp(web);
    seedRestoredRoute(null);
    // Signed in, so this browser tab has a screen to open drafts on.
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "viewer", userName: "viewer", email: "v@example.test" },
        { userId: "viewer", username: "viewer" },
        [],
      );
    let ended = (): void => undefined;
    vi.spyOn(landingDrafts, "subscribeDraftEndedElsewhere").mockImplementation(
      (listener) => {
        ended = listener;
        return () => undefined;
      },
    );
    // The last one made is the one on screen.
    for (const id of ["other", "here"]) {
      useLandingDraftStore.getState().createDraftWithId(id, null);
      useLandingDraftStore.getState().setDraftContent(
        id,
        {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: id }] },
          ],
        },
        null,
      );
    }
    expect(useLandingDraftStore.getState().drafts).toHaveLength(2);
    testState.routerLocation = {
      pathname: draftPathname("here"),
      search: {},
      searchStr: "",
      hash: "",
      state: {},
    };
    render(<TabNavigationRouteBridge />);
    return () => ended();
  }

  const drop = (id: string): void => {
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.filter((draft) => draft.id !== id),
    }));
  };

  it.each([
    ["moves off the address of that draft", true, "here", 1],
    ["stays for another draft", true, "other", 0],
    ["does nothing off the website", false, "here", 0],
  ])("%s", (_name, web, id, moves) => {
    const ended = onDraft(web);
    act(() => {
      drop(id);
    });
    // Only what hearing of it does counts.
    const synchronize = vi.spyOn(
      tabNavigationController,
      "synchronizeInitialLocation",
    );

    act(() => {
      ended();
    });

    expect(synchronize).toHaveBeenCalledTimes(moves);
  });
});
