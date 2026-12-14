/**
 * A search result's reveal request armed on the phone's Settings page survives
 * the window widening: the page and the modal each run their own reveal
 * watcher, and the one the page closes with must leave the request for the
 * one the modal opens with.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useRouterState,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { useSettingsAnchorReveal } from "@/components/settings/use-settings-anchor-reveal";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  clearModalApi,
  publishModalApi,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import { epicPathname } from "@/lib/routes";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabItemId } from "@/stores/tabs/layout";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  resetSystemTabModalColdLoadForTests,
  useSettingsPageBecomesModal,
} from "@/stores/tabs/use-system-tab-modal";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";

const ANCHOR = "rule-anchor";

/** The phone page's own watcher, mounted for as long as the page is. */
function PageSurface() {
  useSettingsAnchorReveal("permissions");
  return <div data-testid="page-surface" />;
}

/** The modal's own watcher, with the row the request is after. */
function ModalSurface() {
  useSettingsAnchorReveal("permissions");
  return <div data-settings-anchor={ANCHOR}>row</div>;
}

/**
 * Which watcher is mounted first when the page becomes the modal: the host
 * mounts the modal on the search commit, and the page goes when its route
 * does, so either can come first.
 */
const order: { modalMountsBeforePageUnmounts: boolean } = {
  modalMountsBeforePageUnmounts: true,
};

function Shell() {
  useSettingsPageBecomesModal();
  const overlay = useRouterState({
    select: (state) => state.location.search.settingsOverlay === true,
  });
  const onPage = useRouterState({
    select: (state) => state.location.pathname.startsWith("/settings"),
  });
  const showModal = overlay && (order.modalMountsBeforePageUnmounts || !onPage);
  return (
    <>
      <TabNavigationRouteBridge />
      {showModal ? <ModalSurface /> : null}
      <Outlet />
    </>
  );
}

function buildRouter(entries: ReadonlyArray<string>) {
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
    component: PageSurface,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([epicRoute, settingsRoute]),
    history: createMemoryHistory({
      initialEntries: [...entries],
      initialIndex: entries.length - 1,
    }),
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
  useSettingsSearchStore.setState({
    pendingReveal: null,
    handoffPending: false,
  });
  __resetTabNavigationControllerForTesting();
  resetSystemTabModalColdLoadForTests();
});

afterEach(() => {
  cleanup();
  order.modalMountsBeforePageUnmounts = true;
  clearModalApi();
  restoreWindowWidth();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "checkVisibility");
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  useSettingsSearchStore.setState({
    pendingReveal: null,
    handoffPending: false,
  });
  __resetTabNavigationControllerForTesting();
});

describe("a pending reveal across the phone page becoming the modal", () => {
  it.each([
    { label: "mounts before the page's watcher closes", modalFirst: true },
    { label: "mounts after the page's watcher closes", modalFirst: false },
  ])(
    "is taken by the modal's watcher when it $label, not cleared by the page's closing one",
    async ({ modalFirst }) => {
      order.modalMountsBeforePageUnmounts = modalFirst;
      const epicPath = seedEpicTab();
      const router = buildRouter([epicPath, "/settings/permissions"]);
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
});
