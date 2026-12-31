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
import { useEffect } from "react";
import {
  type AnyRouter,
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
import { useShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";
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
  readonly bridgeLifecycle: Array<"mounted" | "unmounted">;
}) {
  const rootRoute = createRootRoute({
    component: () => (
      <AdmissionControlledShell bridgeLifecycle={input.bridgeLifecycle} />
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
    // The guard controls the pending interval, including across auth reloads.
    defaultPendingMinMs: 0,
    defaultPendingComponent: () => null,
  });
  return router;
}

function AdmissionControlledShell(input: {
  readonly bridgeLifecycle: Array<"mounted" | "unmounted">;
}) {
  const { admitted } = useShellLocalPlaneAdmission();
  useEffect(() => {
    if (!admitted) return;
    input.bridgeLifecycle.push("mounted");
    return () => {
      input.bridgeLifecycle.push("unmounted");
    };
  }, [admitted, input.bridgeLifecycle]);
  return (
    <>
      {admitted ? <TabNavigationRouteBridge /> : null}
      <Outlet />
    </>
  );
}

interface RestoreHistoryEntry {
  readonly pathname: string;
  readonly userId: string | null;
}

function createPendingRestoreCase(): {
  readonly initialLoad: Deferred;
  readonly guardReads: Array<string>;
  readonly router: AnyRouter;
  readonly historyEntries: Array<RestoreHistoryEntry>;
  readonly bridgeLifecycle: Array<"mounted" | "unmounted">;
} {
  const initialLoad = createDeferred();
  const guardReads: Array<string> = [];
  const bridgeLifecycle: Array<"mounted" | "unmounted"> = [];
  const router = createRouterUnderTest({
    initialLoad,
    guardReads,
    bridgeLifecycle,
  });
  onTestFinished(bindAuthInvalidation(router));
  const historyEntries: Array<RestoreHistoryEntry> = [];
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
  return { initialLoad, guardReads, router, historyEntries, bridgeLifecycle };
}

async function mountPendingRestoreCase(input: {
  readonly router: AnyRouter;
  readonly guardReads: Array<string>;
}): Promise<void> {
  act(() => {
    signIn("user-a");
  });
  render(<RouterProvider router={input.router} />);
  await waitFor(() => {
    expect(input.router.state.status).toBe("pending");
    expect(input.guardReads).toEqual(["current:user-a"]);
  });
}

async function hydrateRestoredRoute(): Promise<void> {
  await act(async () => {
    setBridgeHydrated(true);
    await Promise.resolve();
  });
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
    const restored = createPendingRestoreCase();
    await mountPendingRestoreCase(restored);

    act(() => {
      signIn("user-b");
      restored.initialLoad.resolve();
    });
    await waitFor(() => {
      expect(restored.router.state.status).toBe("idle");
      expect(restored.guardReads).toContain("current:user-b");
    });

    await hydrateRestoredRoute();

    expect(restored.historyEntries).not.toContainEqual({
      pathname: "/epics/user-a",
      userId: "user-b",
    });
    expect(restored.guardReads).not.toContain("user-a:user-b");
  });

  it("still restores A's queued route after a temporary attempt-failed projection and recovery to A", async () => {
    const restored = createPendingRestoreCase();
    await mountPendingRestoreCase(restored);
    // The route guard can run before the pending shell admits the bridge.
    await waitFor(() => {
      expect(restored.bridgeLifecycle).toEqual(["mounted"]);
    });

    await hydrateRestoredRoute();
    expect(restored.historyEntries).not.toContainEqual({
      pathname: "/epics/user-a",
      userId: "user-a",
    });

    act(() => {
      useAuthStore.getState().setInteractiveAttemptFailed();
    });
    expect(useAuthStore.getState().signedOutCause).toBe("attempt-failed");
    await waitFor(() => {
      expect(restored.bridgeLifecycle).toEqual(["mounted", "unmounted"]);
    });

    act(() => {
      signIn("user-a");
    });
    await waitFor(() => {
      expect(restored.bridgeLifecycle).toEqual([
        "mounted",
        "unmounted",
        "mounted",
      ]);
    });

    act(() => {
      restored.initialLoad.resolve();
    });
    await waitFor(() => {
      expect(restored.router.state.status).toBe("idle");
      expect(restored.guardReads).toContain("current:user-a");
    });
    await waitFor(() => {
      expect(restored.historyEntries).toContainEqual({
        pathname: "/epics/user-a",
        userId: "user-a",
      });
    });
  });
});
