import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  type AnyRouter,
} from "@tanstack/react-router";
import { bindAuthInvalidation } from "@/router";
import { useAuthStore } from "@/stores/auth/auth-store";

interface Deferred {
  readonly promise: Promise<void>;
  resolve(): void;
}

function createDeferred(): Deferred {
  let resolveDeferred: () => void = () => {
    throw new Error("resolveDeferred not assigned");
  };
  const promise = new Promise<void>((resolve) => {
    resolveDeferred = resolve;
  });
  return {
    promise,
    resolve: () => {
      resolveDeferred();
    },
  };
}

// Without a pending component Router never publishes provisional matches.
function TrivialPendingComponent(): null {
  return null;
}

function createTestRouter(
  beforeLoadGate: Deferred,
  guardReads: Array<string | null>,
): AnyRouter {
  const rootRoute = createRootRoute();
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    beforeLoad: () => {
      guardReads.push(useAuthStore.getState().contextMetadata?.userId ?? null);
      return beforeLoadGate.promise;
    },
  });
  const routeTree = rootRoute.addChildren([indexRoute]);
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    // Fires the pending presentation almost immediately so the test does not
    // need to wait out the app's real 200ms `defaultPendingMs`.
    defaultPendingMs: 1,
    defaultPendingComponent: TrivialPendingComponent,
  });
}

function IndexContent(): ReactNode {
  return <p>index content</p>;
}

/**
 * Stand-in for the app's root error boundary, above the router. React hands
 * `componentDidCatch` whatever was thrown, falsy values included, so a route
 * match that throws `undefined` is recorded as an `undefined` entry rather
 * than being mistaken for "nothing was caught".
 */
class CrashRecorder extends Component<
  { readonly onCrash: (thrown: unknown) => void; readonly children: ReactNode },
  { readonly crashed: boolean }
> {
  state = { crashed: false };

  static getDerivedStateFromError(): { crashed: boolean } {
    return { crashed: true };
  }

  componentDidCatch(thrown: unknown, _info: ErrorInfo): void {
    this.props.onCrash(thrown);
  }

  render(): ReactNode {
    return this.state.crashed ? null : this.props.children;
  }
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

/**
 * Auth can change after the pending screen appears but before the initial
 * load commits. Mount the provider so React actually renders the pending
 * matches and can catch a render failure during the handoff.
 */
describe("bindAuthInvalidation (real @tanstack/react-router)", () => {
  beforeEach(() => {
    resetAuthStore();
  });

  afterEach(() => {
    cleanup();
    resetAuthStore();
  });

  it("re-runs the guards once against the latest auth after the in-flight initial load resolves, however many flips landed in it", async () => {
    const beforeLoadGate = createDeferred();
    const guardReads: Array<string | null> = [];
    const router = createTestRouter(beforeLoadGate, guardReads);
    const unsubscribe = bindAuthInvalidation(router);
    onTestFinished(() => unsubscribe());

    // `<RouterProvider>`'s `Transitioner` starts the initial load on mount.
    // beforeLoad is blocked on the deferred, so nothing commits until the
    // gate is released.
    render(<RouterProvider router={router} />);

    // Past `defaultPendingMs: 1` the provisional matches are published, but
    // the router has never committed.
    await waitFor(() => {
      expect(router.state.status).toBe("pending");
      expect(router.state.matches.length).toBeGreaterThan(0);
      expect(router.state.resolvedLocation).toBeUndefined();
    });
    expect(guardReads).toEqual([null]);

    // Two changes inside the same load: a sign-in, then a switch of user.
    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "user-a",
          userName: "user-a",
          email: "user-a@example.com",
        },
        contextMetadata: { userId: "user-a", username: "user-a" },
      });
    });
    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "user-b", username: "user-b" },
      });
    });
    // Neither started a load: the guard has still run only once.
    expect(guardReads).toEqual([null]);

    act(() => {
      beforeLoadGate.resolve();
    });

    // The load converges, and the one follow-up invalidate re-runs the guard
    // against the latest user.
    await waitFor(() => {
      expect(guardReads).toEqual([null, "user-b"]);
      expect(router.state.status).toBe("idle");
      expect(router.state.resolvedLocation).not.toBeUndefined();
    });
  });

  it("starts no second load for an auth flip mid initial-load, so a match that finishes first never throws undefined", async () => {
    const rootLoaderGate = createDeferred();
    const indexLoaderGate = createDeferred();
    const rootMatch = Promise.withResolvers<{ readonly status: string }>();
    const rootRoute = createRootRoute({ loader: () => rootLoaderGate.promise });
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      loader: ({ parentMatchPromise }) => {
        rootMatch.resolve(parentMatchPromise);
        return indexLoaderGate.promise;
      },
      component: IndexContent,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([indexRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
      defaultPendingMs: 50,
      defaultPendingComponent: TrivialPendingComponent,
      defaultPendingMinMs: 0,
    });
    const unsubscribe = bindAuthInvalidation(router);
    onTestFinished(() => unsubscribe());

    // `onBeforeLoad` fires once per `router.load()`, so this counts load
    // starts from the router itself, whoever calls it.
    let loadsStarted = 0;
    onTestFinished(
      router.subscribe("onBeforeLoad", () => {
        loadsStarted += 1;
      }),
    );
    const crashes: unknown[] = [];
    render(
      <CrashRecorder onCrash={(thrown) => crashes.push(thrown)}>
        <RouterProvider router={router} />
      </CrashRecorder>,
    );

    await waitFor(() => {
      expect(router.state.status).toBe("pending");
      expect(router.state.matches.length).toBeGreaterThan(0);
      expect(router.state.resolvedLocation).toBeUndefined();
    });
    const loadsStartedBeforeFlip = loadsStarted;

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "user-a",
          userName: "user-a",
          email: "user-a@example.com",
        },
        contextMetadata: { userId: "user-a", username: "user-a" },
      });
    });
    const loadsStartedByFlip = loadsStarted - loadsStartedBeforeFlip;

    // The pending screen keeps the snapshot it first rendered. The child
    // loader sees the root finish before the whole route can commit.
    act(() => {
      rootLoaderGate.resolve();
    });
    expect((await rootMatch.promise).status).toBe("success");
    expect(router.state.status).toBe("pending");
    act(() => {
      indexLoaderGate.resolve();
    });

    await waitFor(() => {
      expect(
        crashes.length > 0 || screen.queryByText("index content") !== null,
      ).toBe(true);
    });
    expect(crashes).toEqual([]);
    await waitFor(() => {
      expect(router.state.status).toBe("idle");
    });
    expect(screen.getByText("index content")).toBeTruthy();
    expect(loadsStartedByFlip).toBe(0);
  });
});
