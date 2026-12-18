import { act, cleanup, render } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type {
  NavigateOptions,
  UseNavigateResult,
} from "@tanstack/react-router";

import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import {
  __resetTabNavigationControllerForTesting,
  activateTabIntent,
  historyTabIntent,
  settingsTabIntent,
  tabNavigationController,
} from "@/lib/tab-navigation";
import { STARTUP_NAVIGATION_INTENT_KEY } from "@/lib/host/startup-navigation-intent";
import { withOverlayCleared } from "@/lib/system-tab-overlay-search";
import { useTabsStore } from "@/stores/tabs/store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { flattenLayoutRefs, tabItemId } from "@/stores/tabs/layout";
import type { TabRef } from "@/stores/tabs/types";
import type {
  DesktopJsonValue,
  DesktopPerWindowSnapshot,
} from "@/lib/windows/types";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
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
  };
  readonly action: {
    readonly type: "PUSH" | "REPLACE" | "BACK" | "FORWARD" | "GO";
  };
}

interface ReplaceCall {
  readonly path: string;
  readonly ignoreBlocker: boolean;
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
const testState = vi.hoisted(() => ({
  hydrated: true,
  routerStatus: "idle" as "pending" | "idle",
  routerSubscribers: [] as Array<() => void>,
  subscriber: null as ((input: HistoryObserverInput) => void) | null,
  replaceCalls: [] as Array<ReplaceCall>,
  onReplace: null as (() => void) | null,
  blockerRegistered: false,
  /** The entry the fake history stands on, which `replace` moves. */
  historyLocation: { href: "/live", state: { __TSR_index: 0 } },
  navigate: vi.fn<(options: NavigateOptions) => Promise<void>>(() =>
    Promise.resolve(),
  ),
  parseSearch: vi.fn<(rawSearch: string) => Record<string, unknown>>(),
  routerLocation: {
    pathname: "/live",
    search: {},
    searchStr: "",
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
    // the object once let a test mutate `testState.routerLocation` and still be
    // served the stale location - a shape production cannot produce, and one
    // that hid whether the marker below was really being read off the current
    // location.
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
        testState.historyLocation = { href: path, state: { __TSR_index: 0 } };
        const notify = (): void => {
          testState.subscriber?.({
            location: { pathname: path, state: {}, search: "" },
            action: { type: "REPLACE" },
          });
        };
        if (ignoreBlocker || !testState.blockerRegistered) {
          notify();
          return;
        }
        void Promise.resolve().then(notify);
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
      },
      action: { type: "PUSH" },
    });

    expect(observed).toHaveBeenCalledTimes(1);
    expect(observed.mock.calls[0][0]).toEqual({
      pathname: "/epics/e1",
      state: {},
      search: { focusedAt: 7, tab: "b" },
    });
    expect(observed.mock.calls[0][1]).toBe("PUSH");
    // The persisted route keeps the RAW query string, leading `?` included.
    expect(activeRoute).toHaveBeenCalledWith("/epics/e1?focusedAt=7&tab=b");
  });

  it("lets an escape-hatch navigation made before hydration outrank the desktop restored route", () => {
    // The Settings tab is the phone's Settings; a wider window shows the modal.
    setWindowWidth(PHONE_WIDTH);
    // THE REGRESSION, in the arm where this bridge DOES see the commit: the
    // press landed after it mounted but before Windows hydration. The restored
    // route must stand down for a navigation that declares itself. (The arm
    // where the press happens on the first boot surface - before this bridge
    // exists at all - is the case below it, which never observes anything.)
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
    // An earlier attempt latched on ANY pre-hydration commit, which vetoed the
    // restore and stranded the window on the landing page instead of the tab it
    // had at shutdown. `persistent-history.ts` refuses to persist that same
    // transient `/` for exactly this reason.
    //
    // It is pinned here even though this bridge mounts too late to see that
    // redirect today, because "mount it earlier" is a standing temptation on
    // this file - and it is the change that makes this reachable.
    testState.hydrated = false;
    seedRestoredRoute("/epics/epic-1/tab-1?focusPaneId=p1");

    const { rerender } = render(<TabNavigationRouteBridge />);

    act(() => {
      testState.routerLocation = {
        pathname: "/",
        search: {},
        searchStr: "",
        state: {},
      };
      testState.subscriber?.({
        // No marker: nothing about this came from the user.
        location: { pathname: "/", state: {}, search: "" },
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
          state: {},
        };
        testState.subscriber?.({
          location: { pathname: path, state: {}, search: "" },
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

  it.each(["/draft/new", "/home"])(
    "waits for the saved landing before resolving the automatic %s route",
    (bootstrapPath) => {
      const initial = pendingSettingsSnapshot();
      DesktopTabsPersistence.hydrateDesktopTabs(initial, true, null);
      DesktopTabsPersistence.observeDesktopLandingRoute(initial);
      testState.routerLocation = {
        pathname: bootstrapPath,
        search: {},
        searchStr: "",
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
          location: { pathname: bootstrapPath, state: {}, search: "" },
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
    },
  );

  it("accepts a user navigation while the automatic new-draft route is deferred", () => {
    const initial = pendingSettingsSnapshot();
    DesktopTabsPersistence.hydrateDesktopTabs(initial, true, null);
    DesktopTabsPersistence.observeDesktopLandingRoute(initial);
    testState.routerLocation = {
      pathname: "/draft/new",
      search: {},
      searchStr: "",
      state: {},
    };
    render(<TabNavigationRouteBridge />);
    act(() => {
      testState.routerLocation = {
        pathname: "/epics",
        search: {},
        searchStr: "",
        state: {},
      };
      testState.subscriber?.({
        location: { pathname: "/epics", state: {}, search: "" },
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
        location: { pathname: "/", state: {}, search: "" },
        action: { type: "REPLACE" },
      });
      testState.routerLocation = {
        pathname: "/draft/new",
        search: {},
        searchStr: "",
        state: {},
      };
      testState.subscriber?.({
        location: { pathname: "/draft/new", state: {}, search: "" },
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
        state: {},
      };
      testState.subscriber?.({
        location: { pathname: "/epics", state: {}, search: "" },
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
        state: {},
      };
      testState.subscriber?.({
        location: { pathname: "/draft/new", state: {}, search: "" },
        action: { type: "PUSH" },
      });
      testState.hydrated = true;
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
        state: { [STARTUP_NAVIGATION_INTENT_KEY]: true },
      };
      testState.hydrated = true;
      rerender(<TabNavigationRouteBridge />);
    });

    expect(testState.replaceCalls).toEqual([]);
  });

  // The same "read off the current location, never observed" case, with both
  // boot-escape markers on the location.
  it("honours a desktop-menu escape-hatch marker (both markers) on the current location even if the commit was never observed", () => {
    testState.hydrated = false;
    seedRestoredRoute("/epics/epic-1/tab-1");
    const { rerender } = render(<TabNavigationRouteBridge />);

    act(() => {
      testState.routerLocation = {
        pathname: "/settings/host",
        search: {},
        searchStr: "",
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

  function tabItem(ref: SnapshotRef) {
    return { kind: "tab", id: tabItemId(ref), ref };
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
  });

  afterEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  /**
   * One restart: the bridge sees `navigation` land in place before hydration,
   * then main's admitted snapshot carrying `savedStrip` hydrates, and the
   * bridge replays whatever route the hydration left to restore.
   */
  function restart(input: {
    readonly savedStrip: DesktopJsonValue;
    readonly activeRoute: string;
    readonly navigation: {
      readonly pathname: string;
      readonly declaredIntent: boolean;
    };
  }): { readonly draftId: string } {
    testState.hydrated = false;
    const canvas = useEpicCanvasStore.getState();
    const draftId = useLandingDraftStore.getState().createDraft(null);
    const neutral: DesktopPerWindowSnapshot = {
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: {
        version: 2,
        items: [],
        activeItemId: null,
        systemTabs: { history: null, settings: null },
      },
      activeRoute: "/",
      landingRoutePending: true,
    };
    DesktopTabsPersistence.hydrateDesktopTabs(neutral, true, null);
    DesktopTabsPersistence.observeDesktopLandingRoute(neutral);

    // The restored entry already exists when the window's bridge mounts.
    const restoredState = { __TSR_key: "entry-1", __TSR_index: 0 };
    const restoredPath = input.navigation.declaredIntent
      ? input.activeRoute
      : input.navigation.pathname;
    testState.historyLocation = { href: restoredPath, state: restoredState };
    testState.routerLocation = {
      pathname: restoredPath,
      search: {},
      searchStr: "",
      state: restoredState,
    };
    const { rerender } = render(<TabNavigationRouteBridge />);
    // A declared deep link is a new entry; the bind's REPLACE keeps the key.
    const state = input.navigation.declaredIntent
      ? {
          __TSR_key: "entry-2",
          __TSR_index: 1,
          [STARTUP_NAVIGATION_INTENT_KEY]: true,
        }
      : restoredState;
    if (input.navigation.declaredIntent)
      canvas.openEpicTabWithId("tab-b", "epic-b", "Beta");
    testState.historyLocation = {
      href: input.navigation.pathname,
      state,
    };
    testState.routerLocation = {
      pathname: input.navigation.pathname,
      search: {},
      searchStr: "",
      state,
    };
    act(() => {
      testState.subscriber?.({
        location: { pathname: input.navigation.pathname, state, search: "" },
        action: { type: "REPLACE" },
      });
    });

    const admitted: DesktopPerWindowSnapshot = {
      ...neutral,
      epicTabs: [
        { id: "tab-a", epicId: "epic-a", name: "Alpha" },
        { id: "tab-b", epicId: "epic-b", name: "Beta" },
      ],
      tabStripLayout: input.savedStrip,
      activeRoute: input.activeRoute,
      landingRoutePending: false,
      landingAdmissionId: 41,
      landingPlacements: [{ ref: { kind: "draft", id: draftId }, index: 0 }],
    };
    // The admitted snapshot's canvas projection opens the saved tabs.
    canvas.openEpicTabWithId("tab-a", "epic-a", "Alpha");
    canvas.openEpicTabWithId("tab-b", "epic-b", "Beta");
    act(() => {
      DesktopTabsPersistence.hydrateDesktopTabs(admitted, true, null);
      DesktopTabsPersistence.observeDesktopLandingRoute(admitted);
      testState.hydrated = true;
      rerender(<TabNavigationRouteBridge />);
    });
    return { draftId };
  }

  function expectTasksDraftAndCanvasKept(
    draftId: string,
    freshTaskTab: boolean,
  ): void {
    const refs = flattenLayoutRefs(useTabsStore.getState());
    expect(refs).toContainEqual(taskARef);
    expect(refs).toContainEqual({ kind: "draft", id: draftId });
    const { tabsById } = useEpicCanvasStore.getState();
    expect(Object.keys(tabsById)).toEqual(
      expect.arrayContaining(["tab-a", "tab-b"]),
    );
    const others = Object.entries(tabsById)
      .filter(([id]) => id !== "tab-a" && id !== "tab-b")
      .map(([, tab]) => tab);
    // The bind's REPLACE at a task route reaches the tab controller before the
    // canvas holds that task, and it opens a fresh tab for the epic; main does
    // the same.
    expect(others).toEqual(
      freshTaskTab
        ? [expect.objectContaining({ epicId: "epic-a", name: "Untitled task" })]
        : [],
    );
  }

  it("keeps History opened as a tab, and selected, when the bind REPLACEs in place before hydration", () => {
    const { draftId } = restart({
      savedStrip: strip([taskARef, historyRef], historyRef, true, false),
      activeRoute: "/epics",
      navigation: { pathname: "/epics", declaredIntent: false },
    });

    const tabs = useTabsStore.getState();
    expect(tabs.systemTabs.history?.openedAsTab).toBe(true);
    expect(flattenLayoutRefs(tabs)).toContainEqual(historyRef);
    expect(tabs.activeItemId).toBe(tabItemId(historyRef));
    expectTasksDraftAndCanvasKept(draftId, false);
    // The in-place REPLACE is not a startup navigation, so the bridge replays
    // the saved route.
    expect(testState.replaceCalls).toEqual([
      { path: "/epics", ignoreBlocker: true },
    ]);
  });

  it("keeps Settings opened as a tab, and selected, when the bind REPLACEs in place before hydration", () => {
    const { draftId } = restart({
      savedStrip: strip([taskARef, settingsRef], settingsRef, false, true),
      activeRoute: "/settings/general",
      navigation: { pathname: "/settings/general", declaredIntent: false },
    });

    const tabs = useTabsStore.getState();
    expect(tabs.systemTabs.settings?.openedAsTab).toBe(true);
    expect(flattenLayoutRefs(tabs)).toContainEqual(settingsRef);
    expect(tabs.activeItemId).toBe(tabItemId(settingsRef));
    expectTasksDraftAndCanvasKept(draftId, false);
  });

  it("keeps the saved task tab selected, and the History and Settings tabs, after the in-place REPLACE", () => {
    const { draftId } = restart({
      savedStrip: strip(
        [historyRef, taskARef, settingsRef],
        taskARef,
        true,
        true,
      ),
      activeRoute: "/epics/epic-a/tab-a",
      navigation: { pathname: "/epics/epic-a/tab-a", declaredIntent: false },
    });

    const tabs = useTabsStore.getState();
    expect(tabs.activeItemId).toBe(tabItemId(taskARef));
    expect(tabs.systemTabs.history?.openedAsTab).toBe(true);
    expect(tabs.systemTabs.settings?.openedAsTab).toBe(true);
    const refs = flattenLayoutRefs(tabs);
    expect(refs).toContainEqual(historyRef);
    expect(refs).toContainEqual(settingsRef);
    expectTasksDraftAndCanvasKept(draftId, true);
  });

  it("selects a task the person declared as a startup navigation and keeps the saved strip's other tabs", () => {
    const { draftId } = restart({
      savedStrip: strip([taskARef, historyRef], historyRef, true, false),
      activeRoute: "/epics",
      navigation: { pathname: "/epics/epic-b/tab-b", declaredIntent: true },
    });

    const tabs = useTabsStore.getState();
    expect(tabs.activeItemId).toBe(tabItemId(taskBRef));
    const refs = flattenLayoutRefs(tabs);
    expect(refs).toContainEqual(historyRef);
    expect(tabs.systemTabs.history?.openedAsTab).toBe(true);
    expectTasksDraftAndCanvasKept(draftId, false);
  });
});
