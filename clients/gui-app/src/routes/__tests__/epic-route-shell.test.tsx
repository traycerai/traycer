import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { ROUTE_PENDING_MS } from "@/components/loading/route-pending-screen";
import { EpicRoute } from "@/routes/epic-tab-route-components";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const shellCode = vi.hoisted(() => {
  let arrive: () => void = () => undefined;
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  return { arrived, arrive: () => arrive() };
});

vi.mock("@/components/epic-canvas/epic-shell", async () => {
  await shellCode.arrived;
  return { EpicShell: () => <div data-testid="shell" /> };
});
vi.mock("@/hooks/epic/use-epic-record-viewed-mutation", () => ({
  useEpicRecordViewed: () => ({ mutate: () => undefined }),
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

it("draws a shell only for a task without a tab here, and the loading screen while its code is late", async () => {
  const root = createRootRoute();
  const route = createRoute({
    path: "/epics/$epicId/$tabId",
    getParentRoute: () => root,
    component: () => (
      <div data-testid="route">
        <EpicRoute />
      </div>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: ["/epics/epic-1/tab-1"] }),
  });
  await router.load();
  render(<RouterProvider router={router} />);

  expect(screen.getByTestId("route").childElementCount).toBe(0);
  await act(() => vi.advanceTimersByTimeAsync(ROUTE_PENDING_MS));
  expect(screen.getByTestId("route-pending-screen")).toBeDefined();
  expect(screen.queryByTestId("shell")).toBeNull();

  await act(async () => {
    shellCode.arrive();
    await vi.dynamicImportSettled();
  });
  expect(screen.getByTestId("shell")).toBeDefined();
  expect(screen.queryByTestId("route-pending-screen")).toBeNull();

  act(() => {
    useEpicCanvasStore.getState().openEpicTabWithId("tab-1", "epic-1", "Task");
  });
  expect(screen.getByTestId("route").childElementCount).toBe(0);
});
