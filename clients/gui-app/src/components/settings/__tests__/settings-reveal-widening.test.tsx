/**
 * A search result's reveal request armed on the phone's Settings page survives
 * the window widening: the page and the modal each run their own reveal
 * watcher, and the one the page closes with must leave the request for the
 * one the modal opens with.
 */
import { useEffect, type ReactNode } from "react";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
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
import { create } from "zustand";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { SettingsPane } from "@/components/settings/__tests__/settings-pane-fixture";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  holdList,
  listedProvider,
  PROVIDER,
  watchedHostClient,
  watchedScope,
} from "@/components/settings/panels/__tests__/held-provider-list";
import { AppearanceSettingsPanel } from "@/components/settings/panels/appearance-settings-panel";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { createAppQueryClient } from "@/lib/query-client";
import {
  navigateToLayoutRegionRow,
  navigateToSettingsAnchor,
} from "@/lib/settings-navigation";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  clearModalApi,
  publishModalApi,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import { epicPathname } from "@/lib/routes";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabItemId } from "@/stores/tabs/layout";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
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

const ANCHOR = "rule-anchor";

/** The phone page's own watcher, mounted for as long as the page is. */
function PermissionsPage() {
  return (
    <div data-testid="page">
      <SettingsPane section="permissions">{null}</SettingsPane>
    </div>
  );
}

/** The modal's own watcher, with the row the request is after. */
function PermissionsModal() {
  return (
    <SettingsPane section="permissions">
      <div data-settings-anchor={ANCHOR}>row</div>
    </SettingsPane>
  );
}

/** The real Customization page, as either surface draws it. */
function AppearanceSurface(props: { readonly name: "page" | "modal" }) {
  return (
    <div data-testid={props.name}>
      <SettingsPane section="appearance">
        <AppearanceSettingsPanel />
      </SettingsPane>
    </div>
  );
}

const watched = vi.hoisted<{ scope: HostScope | null }>(() => ({
  scope: null,
}));
vi.mock("@/hooks/host-scope/use-watch-host-scope", () => ({
  useWatchHostScope: () => {
    if (watched.scope === null) throw new Error("watched scope is not set");
    return { scope: watched.scope, hasExplicitPick: true };
  },
}));

/**
 * Which watcher is mounted first when the page becomes the modal: the host
 * mounts the modal on the search commit, and the page goes when its route
 * does, so either can come first.
 */
const order: { modalMountsBeforePageUnmounts: boolean } = {
  modalMountsBeforePageUnmounts: true,
};

/** Holds the modal back once its flag is set, however long the page is gone. */
const useModalHost = create<{ readonly ready: boolean }>(() => ({
  ready: true,
}));

const shell: {
  modal: SystemTabModalApi | null;
  /** The page as a tab the app keeps mounted, hidden while another shows. */
  retained: ReactNode;
} = { modal: null, retained: null };

function Shell() {
  useSystemPageBecomesModal();
  const modal = useSystemTabModalController();
  useEffect(() => {
    shell.modal = modal;
  }, [modal]);
  const overlay = useRouterState({
    select: (state) => state.location.search.settingsOverlay === true,
  });
  const onPage = useRouterState({
    select: (state) => state.location.pathname.startsWith("/settings"),
  });
  const section = useSettingsSectionStore((state) => state.section);
  const ready = useModalHost((state) => state.ready);
  const showModal =
    ready && overlay && (order.modalMountsBeforePageUnmounts || !onPage);
  return (
    <>
      <TabNavigationRouteBridge />
      {showModal && section === "appearance" ? (
        <AppearanceSurface name="modal" />
      ) : null}
      {showModal && section !== "appearance" ? <PermissionsModal /> : null}
      {shell.retained === null ? (
        <Outlet />
      ) : (
        <div data-testid="retained" hidden={!onPage}>
          {shell.retained}
        </div>
      )}
    </>
  );
}

function buildRouter(history: RouterHistory) {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: Shell,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => <div data-testid="epic-route" />,
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/permissions",
    component: PermissionsPage,
  });
  const layoutRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/appearance",
    component: () => <AppearanceSurface name="page" />,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([epicRoute, settingsRoute, layoutRoute]),
    history,
  });
}

/** A browser's: it cannot say what is behind the page, which is replaced. */
function browserHistory(entries: ReadonlyArray<string>): RouterHistory {
  return createMemoryHistory({
    initialEntries: [...entries],
    initialIndex: entries.length - 1,
  });
}

/** The desktop app's: the page is stepped back from before the modal opens. */
function desktopHistory(entries: ReadonlyArray<string>): RouterHistory {
  const windowId = "settings-reveal-widening";
  window.localStorage.setItem(
    `traycer-gui-app:last-route:${windowId}`,
    JSON.stringify({ entries, index: entries.length - 1 }),
  );
  return createPersistentMemoryHistory(null, windowId);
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

beforeEach(() => {
  window.localStorage.clear();
  publishModalApi();
  setWindowWidth(PHONE_WIDTH);
  Object.defineProperty(Element.prototype, "checkVisibility", {
    configurable: true,
    value: function checkVisibility(this: Element): boolean {
      return this.closest("[hidden]") === null;
    },
  });
  vi.spyOn(
    DesktopTabsPersistence,
    "consumeDesktopRestoredRoute",
  ).mockReturnValue(null);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  useAppearancePageStore.getState().reset();
  useSettingsSearchStore.setState({
    pendingReveal: null,
    handoffPending: false,
  });
  __resetTabNavigationControllerForTesting();
});

afterEach(() => {
  cleanup();
  order.modalMountsBeforePageUnmounts = true;
  useModalHost.setState({ ready: true });
  shell.modal = null;
  shell.retained = null;
  watched.scope = null;
  clearModalApi();
  restoreWindowWidth();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "checkVisibility");
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  useAppearancePageStore.getState().reset();
  useSettingsSearchStore.setState({
    pendingReveal: null,
    handoffPending: false,
  });
  __resetTabNavigationControllerForTesting();
});

/**
 * A closed page puts its own cleanup on a timer. Holds the clock from before
 * the close, and runs it on until `closed` passes and that timer is due.
 */
function holdCloseTimers(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
}

async function runCloseTimers(closed: () => void): Promise<void> {
  await act(async () => {
    await vi.waitFor(closed);
    await vi.advanceTimersByTimeAsync(1);
  });
  vi.useRealTimers();
}

describe("a pending reveal across the phone page becoming the modal", () => {
  it.each([
    { label: "mounts before the page's watcher closes", modalFirst: true },
    { label: "mounts after the page's watcher closes", modalFirst: false },
  ])(
    "is taken by the modal's watcher when it $label, not cleared by the page's closing one",
    async ({ modalFirst }) => {
      order.modalMountsBeforePageUnmounts = modalFirst;
      const epicPath = seedEpicTab();
      const router = buildRouter(
        browserHistory([epicPath, "/settings/permissions"]),
      );
      render(<RouterProvider router={router} />);
      await waitFor(() => {
        expect(router.state.location.pathname).toBe("/settings/permissions");
      });
      act(() => {
        useSettingsSearchStore.getState().requestReveal("permissions", ANCHOR);
      });

      act(() => {
        setWindowWidth(DESKTOP_WIDTH);
        window.dispatchEvent(new Event("resize"));
      });

      await waitFor(() => {
        expect(
          document
            .querySelector(`[data-settings-anchor="${ANCHOR}"]`)
            ?.hasAttribute("data-settings-anchor-flash"),
        ).toBe(true);
      });
      expect(router.state.location.pathname).toBe(epicPath);
      expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
      expect(useSettingsSearchStore.getState().handoffPending).toBe(false);
    },
  );

  it.each([
    { label: "replaces the page", createHistory: browserHistory, ready: true },
    {
      label: "opens some time after the page has closed",
      createHistory: desktopHistory,
      ready: false,
    },
  ])(
    "lands a provider's row that is still waiting for its host in the modal that $label",
    async ({ createHistory, ready }) => {
      useModalHost.setState({ ready });
      const held = holdList();
      const queryClient = createAppQueryClient();
      watched.scope = watchedScope(
        "ready",
        watchedHostClient(queryClient, () => held.promise),
      );
      const epicPath = seedEpicTab();
      const router = buildRouter(
        createHistory([epicPath, "/settings/appearance"]),
      );
      render(
        <QueryClientProvider client={queryClient}>
          <HostRuntimeTestProvider>
            <RouterProvider router={router} />
          </HostRuntimeTestProvider>
        </QueryClientProvider>,
      );
      const page = await screen.findByTestId("page");
      act(() => {
        navigateToLayoutRegionRow("usageLimits", PROVIDER);
      });
      expect(
        within(page)
          .getByRole("tab", { name: /^Usage and resources/ })
          .getAttribute("aria-selected"),
      ).toBe("true");

      holdCloseTimers();
      act(() => {
        setWindowWidth(DESKTOP_WIDTH);
        window.dispatchEvent(new Event("resize"));
      });
      await runCloseTimers(() => {
        expect(router.state.location.pathname).toBe(epicPath);
        expect(screen.queryByTestId("page")).toBeNull();
      });
      act(() => {
        useModalHost.setState({ ready: true });
      });
      const modal = await screen.findByTestId("modal");
      expect(document.querySelector("[data-settings-anchor-flash]")).toBeNull();
      expect(useSettingsSearchStore.getState().pendingReveal).not.toBeNull();

      held.release([listedProvider()]);

      await waitFor(() => {
        const lit = document.querySelector("[data-settings-anchor-flash]");
        expect(lit?.getAttribute("data-sortable-id")).toBe(PROVIDER);
        expect(modal.contains(lit)).toBe(true);
        expect(lit?.closest("[hidden]")).toBeNull();
      });
      expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
      expect(useSettingsSearchStore.getState().handoffPending).toBe(false);
    },
  );

  it("leaves a retained page free to land what is asked for after the window narrows again", async () => {
    shell.retained = <PermissionsModal />;
    const epicPath = seedEpicTab();
    const router = buildRouter(
      desktopHistory([epicPath, "/settings/permissions"]),
    );
    render(<RouterProvider router={router} />);
    const retained = await screen.findByTestId("retained");
    act(() => {
      setSystemTabModalApi(shell.modal);
      navigateToSettingsAnchor("permissions", "older-anchor");
    });

    for (const width of [DESKTOP_WIDTH, PHONE_WIDTH]) {
      act(() => {
        setWindowWidth(width);
        window.dispatchEvent(new Event("resize"));
      });
    }
    act(() => {
      navigateToSettingsAnchor("permissions", ANCHOR);
    });

    await waitFor(() => {
      const row = retained.querySelector(`[data-settings-anchor="${ANCHOR}"]`);
      expect(row?.hasAttribute("data-settings-anchor-flash")).toBe(true);
    });
    expect(retained.hidden).toBe(false);
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
  });

  it("keeps what is asked for before the page has closed for the modal that then opens", async () => {
    useModalHost.setState({ ready: false });
    const epicPath = seedEpicTab();
    const router = buildRouter(
      desktopHistory([epicPath, "/settings/permissions"]),
    );
    render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(shell.modal).not.toBeNull();
      expect(router.state.location.pathname).toBe("/settings/permissions");
    });
    act(() => {
      setSystemTabModalApi(shell.modal);
      navigateToSettingsAnchor("permissions", "older-anchor");
    });

    holdCloseTimers();
    act(() => {
      setWindowWidth(DESKTOP_WIDTH);
      window.dispatchEvent(new Event("resize"));
    });
    act(() => {
      navigateToSettingsAnchor("permissions", ANCHOR);
    });
    await runCloseTimers(() => {
      expect(router.state.location.pathname).toBe(epicPath);
      expect(screen.queryByTestId("page")).toBeNull();
    });
    act(() => {
      useModalHost.setState({ ready: true });
    });

    await waitFor(() => {
      const row = document.querySelector(`[data-settings-anchor="${ANCHOR}"]`);
      expect(row?.hasAttribute("data-settings-anchor-flash")).toBe(true);
    });
    expect(useSettingsSearchStore.getState().handoffPending).toBe(false);
  });

  it("shows a newer landing's section on a retained page whose hand-over was taken back", async () => {
    shell.retained = <AppearanceSurface name="page" />;
    const router = buildRouter(
      desktopHistory([seedEpicTab(), "/settings/appearance"]),
    );
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <HostRuntimeTestProvider>
          <RouterProvider router={router} />
        </HostRuntimeTestProvider>
      </QueryClientProvider>,
    );
    const retained = await screen.findByTestId("retained");
    act(() => {
      setSystemTabModalApi(shell.modal);
      navigateToSettingsAnchor("appearance", "appearance-typography");
    });
    await waitFor(() => {
      expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
    });

    for (const width of [DESKTOP_WIDTH, PHONE_WIDTH]) {
      act(() => {
        setWindowWidth(width);
        window.dispatchEvent(new Event("resize"));
      });
    }
    act(() => {
      navigateToSettingsAnchor("appearance", "appearance-motion");
    });

    await waitFor(() => {
      const row = retained.querySelector(
        '[data-settings-anchor="appearance-motion"]',
      );
      expect(row?.hasAttribute("data-settings-anchor-flash")).toBe(true);
      expect(row?.closest("[hidden]")).toBeNull();
    });
    expect(useAppearancePageStore.getState().handoffPending).toBe(false);
  });
});
