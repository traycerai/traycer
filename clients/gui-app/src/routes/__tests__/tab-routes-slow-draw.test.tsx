import "../../../__tests__/test-browser-apis";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Outlet, RouterProvider } from "@tanstack/react-router";
import { waitForRouterIdle } from "@/__tests__/wait-for-router-idle";
import { ROUTE_PENDING_MS } from "@/components/loading/route-pending-screen";
import { createAppRouter, type AppRouter } from "@/router";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";

vi.mock("@/lib/warm-route-chunks", () => ({
  warmRouteChunks: () => undefined,
}));
// The app's routes without its shell. What a route draws itself is not at issue.
vi.mock("@/routes/root-route-components", () => ({ RootComponent: Outlet }));
vi.mock("@/components/layout/root-landing-page", () => ({
  RootLandingPage: () => null,
}));
vi.mock("@/routes/draft-route-components", () => ({ DraftRoute: () => null }));
vi.mock("@/routes/draft-new-route-components", () => ({
  DraftNewRoute: () => null,
}));
vi.mock("@/routes/epic-tab-route-components", () => ({
  EpicRoute: () => null,
}));

/** Whether the router's loading screen has been on the page since the call. */
function watchLoadingScreen(page: HTMLElement): () => boolean {
  let shown = false;
  const observer = new MutationObserver(() => {
    shown ||=
      page.querySelector('[data-testid="route-pending-screen"]') !== null;
  });
  observer.observe(page, { childList: true, subtree: true });
  return () => shown;
}

async function settled(router: AppRouter): Promise<void> {
  let idle = false;
  void waitForRouterIdle(router).then(() => {
    idle = true;
  });
  await waitFor(() => expect(idle).toBe(true), { timeout: 3_000 });
}

/**
 * Goes to `address` while the window is busy for longer than the router waits
 * before its loading screen, as it is while `TopLevelTabHost` draws a large
 * task. Answers whether that screen was shown.
 */
async function goWhileDrawing(
  from: string,
  address: string,
): Promise<{ readonly covered: boolean; readonly router: AppRouter }> {
  const router = createAppRouter(from, null);
  const { container } = render(<RouterProvider router={router} />);
  await settled(router);
  expect(router.state.location.pathname).toBe(from);

  const loadingScreenShown = watchLoadingScreen(container);
  router.history.push(address);
  expect(router.state.status).toBe("pending");
  vi.setSystemTime(Date.now() + 2 * ROUTE_PENDING_MS);
  await settled(router);
  return { covered: loadingScreenShown(), router };
}

describe("an address opened while the window is busy drawing", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "User One", email: "user@example.com" },
        { userId: "user-1", username: "User One" },
        [],
      );
    const canvas = useEpicCanvasStore.getState();
    canvas.openEpicTabWithId("tab-1", "epic-1", "Task");
    canvas.openEpicTabWithId("tab-2", "epic-2", "Other task");
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useAuthStore.getState().setSignedOut();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useOnboardingStore.setState(useOnboardingStore.getInitialState(), true);
  });

  it.each([
    { from: "/task/epic-2/tab-2", address: "/task/epic-1/tab-1" },
    { from: "/task/epic-1/tab-1", address: "/epics" },
    { from: "/task/epic-1/tab-1", address: "/draft/new" },
    { from: "/task/epic-1/tab-1", address: "/draft/draft-1" },
    { from: "/task/epic-1/tab-1", address: "/sample-workspace" },
    { from: "/task/epic-1/tab-1", address: "/" },
  ])(
    "$address, from $from, is not covered by the loading screen",
    async ({ from, address }) => {
      const { covered, router } = await goWhileDrawing(from, address);

      expect(router.state.location.pathname).toBe(address);
      expect(covered).toBe(false);
    },
  );

  // Older builds made task addresses under `/epics`, which redirect.
  it("an older task address is not covered by the loading screen", async () => {
    const { covered, router } = await goWhileDrawing(
      "/task/epic-2/tab-2",
      "/epics/epic-1/tab-1",
    );

    expect(router.state.location.pathname).toBe("/task/epic-1/tab-1");
    expect(covered).toBe(false);
  });

  it("/onboarding, whose page the tabs don't draw, shows the loading screen", async () => {
    useOnboardingStore.setState({ completedAt: null });

    const { covered } = await goWhileDrawing(
      "/task/epic-1/tab-1",
      "/onboarding",
    );

    expect(covered).toBe(true);
  });
});
