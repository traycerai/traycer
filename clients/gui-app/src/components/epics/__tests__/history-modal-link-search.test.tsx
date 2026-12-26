/**
 * An /epics link while the History modal is already open: the link's search
 * reaches the open modal. The list panel is a probe that shows the query the
 * History search memory holds; everything else is the real host, route bridge,
 * controller and modal content.
 */
vi.mock("@/components/epics/epics-list-panel", () => ({
  EpicsListPanel: () => (
    <div data-testid="history-list-probe">
      <HistoryQueryProbe />
    </div>
  ),
}));
vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => false,
}));
vi.mock("@/components/settings/settings-modal-content", () => ({
  SettingsModalContent: () => <div data-testid="settings-body-probe" />,
}));

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
import { SystemTabModalHost } from "@/components/layout/dialogs/system-tab-modal-host";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  DEFAULT_HISTORY_SEARCH,
  historySearchParamsSchema,
} from "@/lib/history-search";
import { epicPathname } from "@/lib/routes";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import {
  DESKTOP_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";

function HistoryQueryProbe() {
  const query = useHistorySearchStore((state) => state.search.query);
  return <span data-testid="history-query-probe">{query}</span>;
}

function buildRouter(initialPath: string) {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: () => (
      <>
        <TabNavigationRouteBridge />
        <SystemTabModalHost />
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
    history: createMemoryHistory({ initialEntries: [initialPath] }),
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
  setWindowWidth(DESKTOP_WIDTH);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  __resetTabNavigationControllerForTesting();
});

afterEach(() => {
  cleanup();
  restoreWindowWidth();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  __resetTabNavigationControllerForTesting();
});

describe("a second /epics link while the History modal is open", () => {
  it("moves the open modal to the link's query", async () => {
    const epicPath = seedEpicTab();
    const router = buildRouter(epicPath);
    render(
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>,
    );
    await waitFor(() => expect(router.state.location.pathname).toBe(epicPath));

    act(() => {
      router.history.push("/epics?historyQuery=fresh");
    });
    await screen.findByTestId("history-list-probe");
    await waitFor(() => {
      expect(screen.getByTestId("history-query-probe").textContent).toBe(
        "fresh",
      );
    });

    act(() => {
      router.history.push("/epics?historyQuery=second");
    });

    await waitFor(() => {
      expect(screen.getByTestId("history-query-probe").textContent).toBe(
        "second",
      );
    });
    expect(router.state.location.pathname).toBe(epicPath);
  });
});
