import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { routeTree } from "@/routeTree.gen";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLayoutStore } from "@/stores/layout/layout-store";

/** The signed-in person's computer, which takes a request and never answers. */
function silentComputer(): HostClient<HostRpcRegistry> {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: () => mockLocalHostEntry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: { "epic.listTasks": () => new Promise(() => undefined) },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      identity: {
        userId: "user-1",
        username: "User One",
        providerHandle: null,
      },
    }),
  );
  return spine.createRequester(mockLocalHostEntry);
}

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
    useEpicCanvasStore.getState().openEpicTabWithId("tab-1", "epic-1", "Task");
  });

  afterEach(() => {
    vi.useRealTimers();
    useAuthStore.getState().setSignedOut();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  });

  it.each([
    { address: "/", asks: 0 },
    { address: "/home", asks: 0 },
    { address: "/draft/new", asks: 0 },
    { address: "/draft/draft-1", asks: 0 },
    { address: "/epics", asks: 1 },
    { address: "/epics/epic-1/tab-1", asks: 1 },
    { address: "/sample-workspace", asks: 0 },
  ])("finishes $address in the turn it is asked for", async (route) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const queryClient = new QueryClient();
    const computer = silentComputer();
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: [route.address] }),
      context: {
        queryClient,
        getAuthSnapshot: () => useAuthStore.getState(),
        getHostClient: () => computer,
      },
    });
    let finished = false;
    void router.load().then(() => {
      finished = true;
    });
    // Every microtask of this turn, and no timer.
    await new Promise((turn) => setImmediate(turn));

    expect(queryClient.isFetching()).toBe(route.asks);
    expect(finished).toBe(true);
    expect(router.state.location.pathname).toBe(route.address);
    expect(router.state.matches.map((match) => match.status)).not.toContain(
      "pending",
    );
  });
});
