import { Outlet, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { waitForRouterIdle } from "@/__tests__/wait-for-router-idle";
import { ROUTE_PENDING_MS } from "@/components/loading/route-pending-screen";
import { epicPathname } from "@/lib/routes";
import { createAppRouter } from "@/router";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

vi.mock("@/routes/root-route-components", () => ({
  RootComponent: function Shell() {
    const open = useEpicCanvasStore((s) => s.openTabOrder.includes("tab-1"));
    return (
      <>
        {open ? <button>Stop</button> : null}
        <div data-testid="route-adapter-layer">
          <Outlet />
        </div>
      </>
    );
  },
}));
vi.mock("@/routes/draft-route-components", () => ({ DraftRoute: () => null }));

vi.mock("@/hooks/epic/use-epic-record-viewed-mutation", () => ({
  useEpicRecordViewed: () => ({ mutate: () => undefined }),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

it("keeps a drawn task uncovered when Send holds the main thread past the router deadline", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  useAuthStore.setState({ status: "unverified" });
  const router = createAppRouter("/draft/draft-1", null);
  await router.load();
  render(<RouterProvider router={router} />);
  await act(() => waitForRouterIdle(router));
  const layer = screen.getByTestId("route-adapter-layer");
  const screens: string[] = [];
  const observer = new MutationObserver((changes) => {
    for (const change of changes) {
      for (const node of change.addedNodes) {
        if (node instanceof HTMLElement)
          screens.push(node.dataset.testid ?? node.tagName);
      }
    }
  });
  observer.observe(layer, { childList: true });
  try {
    act(() => {
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId("tab-1", "epic-1", "Task");
    });
    const stop = screen.getByRole("button", { name: "Stop" });
    act(() => {
      router.history.push(epicPathname({ epicId: "epic-1", tabId: "tab-1" }));
      // Time passes inside the same event, before the queued load can start.
      vi.setSystemTime(Date.now() + ROUTE_PENDING_MS + 1);
    });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    await act(() => waitForRouterIdle(router));
    expect(router.state.location.pathname).toBe("/epics/epic-1/tab-1");
    expect(screen.getByRole("button", { name: "Stop" })).toBe(stop);
    expect(screens).toEqual([]);
  } finally {
    observer.disconnect();
  }
});
