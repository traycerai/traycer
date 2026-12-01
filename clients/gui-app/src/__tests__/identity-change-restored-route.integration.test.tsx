import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { bindAuthInvalidation } from "@/router";
import { useAuthStore } from "@/stores/auth/auth-store";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";

const bridgeState = vi.hoisted(() => ({
  hydrated: false,
  listeners: new Set<() => void>(),
}));

vi.mock("@/providers/windows-bridge-context", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useWindowsBridgeHydrated: () =>
      useSyncExternalStore(
        (listener) => {
          bridgeState.listeners.add(listener);
          return () => {
            bridgeState.listeners.delete(listener);
          };
        },
        () => bridgeState.hydrated,
        () => bridgeState.hydrated,
      ),
  };
});

function setBridgeHydrated(hydrated: boolean): void {
  bridgeState.hydrated = hydrated;
  for (const listener of bridgeState.listeners) listener();
}

interface Deferred {
  readonly promise: Promise<void>;
  resolve(): void;
}

function createDeferred(): Deferred {
  let resolveDeferred = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    resolveDeferred = resolve;
  });
  return { promise, resolve: resolveDeferred };
}

function signIn(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.com` },
    contextMetadata: { userId, username: userId },
  });
}

function resetAuthStore(): void {
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
    shareableTeams: [],
    subscriptionStatus: null,
  });
}

function createRouterUnderTest(input: {
  readonly initialLoad: Deferred;
  readonly guardReads: Array<string>;
}) {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <TabNavigationRouteBridge />
        <Outlet />
      </>
    ),
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId",
    beforeLoad: async ({ params }) => {
      input.guardReads.push(
        `${params.epicId}:${useAuthStore.getState().contextMetadata?.userId ?? "signed-out"}`,
      );
      if (params.epicId === "current") await input.initialLoad.promise;
    },
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([epicRoute]),
    history: createMemoryHistory({ initialEntries: ["/epics/current"] }),
    defaultPendingMs: 1,
    defaultPendingComponent: () => null,
  });
  return router;
}

describe("desktop restored route across an identity change", () => {
  beforeEach(() => {
    setBridgeHydrated(false);
    resetAuthStore();
    __resetTabNavigationControllerForTesting();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    resetAuthStore();
    __resetTabNavigationControllerForTesting();
  });

  it("does not replay A's queued route after the first load changes identity to B", async () => {
    const initialLoad = createDeferred();
    const guardReads: Array<string> = [];
    const router = createRouterUnderTest({ initialLoad, guardReads });
    onTestFinished(bindAuthInvalidation(router));
    const historyEntries: Array<{
      readonly pathname: string;
      readonly userId: string | null;
    }> = [];
    onTestFinished(
      router.history.subscribe(({ location }) => {
        historyEntries.push({
          pathname: location.pathname,
          userId: useAuthStore.getState().contextMetadata?.userId ?? null,
        });
      }),
    );
    vi.spyOn(
      DesktopTabsPersistence,
      "consumeDesktopRestoredRoute",
    ).mockReturnValueOnce("/epics/user-a");

    act(() => {
      signIn("user-a");
    });
    render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(router.state.status).toBe("pending");
      expect(guardReads).toEqual(["current:user-a"]);
    });

    act(() => {
      signIn("user-b");
      initialLoad.resolve();
    });
    await waitFor(() => {
      expect(router.state.status).toBe("idle");
      expect(guardReads).toContain("current:user-b");
    });

    await act(async () => {
      setBridgeHydrated(true);
      await Promise.resolve();
    });

    expect(historyEntries).not.toContainEqual({
      pathname: "/epics/user-a",
      userId: "user-b",
    });
    expect(guardReads).not.toContain("user-a:user-b");
  });
});
