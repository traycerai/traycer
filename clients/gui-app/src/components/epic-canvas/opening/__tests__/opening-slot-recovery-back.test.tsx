/**
 * "Back" on a task that failed to open, with nothing to go back to: History
 * opens in place over the page on a window wider than a phone (no history
 * entry), and as its page on a phone.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OpeningProgress } from "../opening-slot";
import {
  DEFAULT_HISTORY_SEARCH,
  historySearchParamsSchema,
} from "@/lib/history-search";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import {
  clearModalApi,
  publishModalApi,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";

function buildRouter() {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: () => <Outlet />,
  });
  const taskRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <OpeningProgress
        startedAt={performance.now()}
        status="unavailable"
        kind="chat"
        hasContent={false}
        retry={() => undefined}
      />
    ),
  });
  const historyRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics",
    validateSearch: (raw) => historySearchParamsSchema.parse(raw),
    component: () => <div data-testid="history-page" />,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([taskRoute, historyRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

beforeEach(() => {
  publishModalApi();
});

afterEach(() => {
  cleanup();
  useHistorySearchStore.setState({ search: DEFAULT_HISTORY_SEARCH });
  clearModalApi();
  restoreWindowWidth();
});

describe("Back on a task that failed to open, with nothing to go back to", () => {
  it("opens the History modal in place on a wide window, adding no history entry", async () => {
    setWindowWidth(DESKTOP_WIDTH);
    const router = buildRouter();
    render(<RouterProvider router={router} />);

    fireEvent.click(await screen.findByRole("button", { name: "Back" }));

    await screen.findByRole("status");
    expect(router.state.location.pathname).toBe("/");
    expect(router.state.location.search).toMatchObject({
      historyOverlay: true,
    });
    expect(router.history.canGoBack()).toBe(false);
  });

  it("navigates to the plain History page on a phone, without the remembered search", async () => {
    setWindowWidth(PHONE_WIDTH);
    useHistorySearchStore.setState({
      search: {
        ...DEFAULT_HISTORY_SEARCH,
        query: "previous",
        labelNames: ["old"],
      },
    });
    const router = buildRouter();
    render(<RouterProvider router={router} />);

    fireEvent.click(await screen.findByRole("button", { name: "Back" }));

    await act(async () => {
      await router.latestLoadPromise;
    });
    expect(router.state.location.href).toBe("/epics");
  });
});
