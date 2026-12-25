import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { QueryClient } from "@tanstack/react-query";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLayoutStore } from "@/stores/layout/layout-store";

/**
 * `TopLevelTabHost` draws the page of each of these addresses. One that is
 * still loading after `ROUTE_PENDING_MS` puts the router's loading screen over
 * that page, so none of them may wait for anything but the turn it is asked in.
 * That none of them waits for a chunk is the desktop build's test,
 * `vite-renderer-tab-routes.test.ts`.
 */
describe("addresses whose page the tabs draw", () => {
  beforeEach(() => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "User One", email: "user@example.com" },
        { userId: "user-1", username: "User One" },
        [],
      );
    useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });
    useEpicCanvasStore.getState().openEpicTabWithId("epic-1", "tab-1", "Task");
  });

  afterEach(() => {
    vi.useRealTimers();
    useAuthStore.getState().setSignedOut();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  });

  it.each([
    "/",
    "/home",
    "/draft/new",
    "/draft/draft-1",
    "/epics",
    "/epics/epic-1/tab-1",
    "/sample-workspace",
  ])("finishes %s in the turn it is asked for", async (address) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: [address] }),
      context: {
        queryClient: new QueryClient(),
        getAuthSnapshot: () => useAuthStore.getState(),
        getHostClient: () => null,
      },
    });
    let finished = false;
    void router.load().then(() => {
      finished = true;
    });
    // Every microtask of this turn, and no timer.
    await new Promise((turn) => setImmediate(turn));

    expect(finished).toBe(true);
    expect(router.state.location.pathname).toBe(address);
    expect(router.state.matches.map((match) => match.status)).not.toContain(
      "pending",
    );
  });
});
