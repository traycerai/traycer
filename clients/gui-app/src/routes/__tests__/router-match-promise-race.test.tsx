/**
 * Two patches, `patches/@tanstack%2Frouter-core@1.171.15.patch` and
 * `patches/@tanstack%2Freact-router@1.170.18.patch`, carry TanStack/router#7051
 * onto the pinned builds. Unpatched, when an aborted load ends, router-core
 * resolves the match's current `_nonReactive.loadPromise` (after an invalidate,
 * the newer load's) and sets it to `undefined`. The match is still `pending`,
 * so react-router's `MatchInnerImpl` throws `undefined`, the route's
 * `CatchBoundary` passes it through (it renders only `if (error)`), and the
 * app's whole window is replaced by its error screen. Keeping the promise alone
 * is not enough: the pending match then throws a settled promise and React
 * retries it without pause. So react-router throws a render-only
 * `pendingRenderPromise` that stays pending while the match is pending, and
 * router-core resolves it when the match leaves `pending`.
 *
 * `patchedDependencies` is keyed by the exact package version, and bun
 * silently ignores an entry whose version is not installed, so a version bump
 * drops the patches with no error. This file runs the installed build through
 * a real router and real React rendering, so what it certifies is the code the
 * renderer loads. The patches go when the pins reach router-core 1.171.16 and
 * react-router 1.170.19 (TanStack/router#7805), the first pair on which the
 * race is gone without them.
 */
import {
  Activity,
  Component,
  Profiler,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  type AnyRoute,
  type AnyRouter,
} from "@tanstack/react-router";

class CatchRecorder extends Component<
  { readonly caught: unknown[]; readonly children: ReactNode },
  { readonly failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { readonly failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    this.props.caught.push(error);
  }

  render(): ReactNode {
    return this.state.failed ? (
      <div data-testid="outer-boundary" />
    ) : (
      this.props.children
    );
  }
}

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const PENDING_MS = 10;

/**
 * A loader that never settles on its own: it rejects with an `AbortError` once
 * the match's `abortController` aborts, which is what `fetch` does.
 */
function loaderAbortedBySignal(
  abortController: AbortController,
  onAbort: () => void,
): Promise<void> {
  return new Promise<void>((_resolve, reject) => {
    abortController.signal.addEventListener("abort", () => {
      onAbort();
      reject(new DOMException("aborted", "AbortError"));
    });
  });
}

function buildRouter(routeTree: AnyRoute): AnyRouter {
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    defaultPendingMs: PENDING_MS,
    defaultPendingMinMs: 0,
    defaultPendingComponent: () => <div data-testid="pending" />,
    defaultErrorComponent: () => <div data-testid="route-error" />,
  });
}

/**
 * React holds the commit of a retry until its fallback has been on screen this
 * long, timed by the clock it reads from `performance.now`.
 */
const SUSPENSE_RETRY_THROTTLE_MS = 300;

/**
 * The most commits React makes for the router after a pending match's load has
 * ended while a newer load of it is still pending. With the fix React makes 3,
 * the newer load's own state updates; the bound leaves room for the router to
 * add one. A match that throws an already-settled promise is retried the
 * moment React sees it, and nothing slows the retry once the throttle is
 * spent: the loop commits about 90 times before the first poll of the wait.
 */
const MAX_COMMITS_AFTER_LOAD_ENDS = 10;

/**
 * The clock React reads, moved on by the test: `performance.now` plus what the
 * test has advanced it by.
 */
function controlReactClock(): { readonly advance: (ms: number) => void } {
  const realNow = performance.now.bind(performance);
  let advanced = 0;
  vi.spyOn(performance, "now").mockImplementation(() => realNow() + advanced);
  return {
    advance: (ms) => {
      advanced += ms;
    },
  };
}

function createTickStore(): {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => number;
  readonly bump: () => void;
} {
  let tick = 0;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => tick,
    bump: () => {
      tick += 1;
      listeners.forEach((listener) => {
        listener();
      });
    },
  };
}

function IdleMarker({
  request,
  onRender,
}: {
  readonly request: number;
  readonly onRender: (request: number) => void;
}): ReactNode {
  onRender(request);
  return <span>{request}</span>;
}

interface RouterProbe {
  readonly caught: unknown[];
  readonly commits: number[];
  readonly idleRenders: number[];
  readonly clock: { readonly advance: (ms: number) => void };
  readonly requestIdleRender: () => void;
}

/**
 * The router under a boundary that records what it catches, with two probes on
 * React's own work. `commits` counts the router subtree's commits. The idle
 * sentinel is a hidden `Activity`: an update inside it renders at the offscreen
 * lane, which React takes up only when nothing else is pending, so its render
 * says React has no retry of the router's boundaries left. Nothing in a hidden
 * tree commits an effect or reports to a `Profiler`, so the render is the event.
 */
function mountRouter(router: AnyRouter): RouterProbe {
  const caught: unknown[] = [];
  const commits: number[] = [];
  const idleRenders: number[] = [];
  const clock = controlReactClock();
  const idleRequests = createTickStore();

  function Probed(): ReactNode {
    const request = useSyncExternalStore(
      idleRequests.subscribe,
      idleRequests.getSnapshot,
    );
    return (
      <>
        <Profiler id="router" onRender={() => commits.push(commits.length)}>
          <RouterProvider router={router} />
        </Profiler>
        <Activity mode="hidden">
          <IdleMarker
            request={request}
            onRender={() => idleRenders.push(idleRenders.length)}
          />
        </Activity>
      </>
    );
  }

  render(
    <CatchRecorder caught={caught}>
      <Probed />
    </CatchRecorder>,
  );
  return {
    caught,
    commits,
    idleRenders,
    clock,
    requestIdleRender: idleRequests.bump,
  };
}

/**
 * Moves React's clock past its retry throttle, then waits for React to finish
 * what the router's load ending set going: the idle sentinel renders, an error
 * reaches the outer boundary, or the commits pass the cap (a loop never lets
 * the offscreen lane render). Returns the router commits made meanwhile.
 */
async function untilReactSettles(probe: RouterProbe): Promise<number> {
  const commitsBefore = probe.commits.length;
  const idleBefore = probe.idleRenders.length;
  probe.clock.advance(SUSPENSE_RETRY_THROTTLE_MS);
  probe.requestIdleRender();
  await vi.waitFor(() => {
    expect(
      probe.idleRenders.length > idleBefore ||
        probe.caught.length > 0 ||
        probe.commits.length - commitsBefore > MAX_COMMITS_AFTER_LOAD_ENDS,
    ).toBe(true);
  });
  return probe.commits.length - commitsBefore;
}

/**
 * A route whose first load is on screen as pending and aborts on the
 * invalidate that starts its second, which `secondLoad` holds open.
 */
async function mountSlowFirstLoad(): Promise<{
  readonly router: AnyRouter;
  readonly probe: RouterProbe;
  readonly aborted: Deferred;
  readonly secondLoad: Deferred;
}> {
  const aborted = deferred();
  const secondLoad = deferred();
  let loads = 0;
  const rootRoute = createRootRoute();
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    loader: ({ abortController }) => {
      loads += 1;
      return loads === 1
        ? loaderAbortedBySignal(abortController, aborted.resolve)
        : secondLoad.promise;
    },
    component: () => <div data-testid="index" />,
  });
  const router = buildRouter(rootRoute.addChildren([indexRoute]));
  const probe = mountRouter(router);
  await screen.findByTestId("pending");
  return { router, probe, aborted, secondLoad };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a match whose load promise the router cleared", () => {
  it("renders the route when a load on screen is aborted by an invalidate", async () => {
    const { router, probe, aborted, secondLoad } = await mountSlowFirstLoad();

    // An async `act` would not return while the router's suspended transition
    // waits on the held second load, so the invalidate starts in a sync act.
    act(() => {
      void router.invalidate();
    });
    await aborted.promise;
    await untilReactSettles(probe);

    expect(probe.caught).toEqual([]);
    secondLoad.resolve();
    await screen.findByTestId("index");
  });

  it("renders the superseding route when a pending navigation on screen is aborted", async () => {
    const aborted = deferred();
    const gate = deferred();
    const rootRoute = createRootRoute();
    const homeRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <div data-testid="home" />,
    });
    const slowRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/slow",
      loader: ({ abortController }) =>
        loaderAbortedBySignal(abortController, aborted.resolve),
      component: () => <div data-testid="slow" />,
    });
    const nextRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/next",
      pendingMs: Infinity,
      loader: () => gate.promise,
      component: () => <div data-testid="next" />,
    });
    const router = buildRouter(
      rootRoute.addChildren([homeRoute, slowRoute, nextRoute]),
    );
    const probe = mountRouter(router);
    await screen.findByTestId("home");

    act(() => {
      void router.navigate({ href: "/slow" });
    });
    await screen.findByTestId("pending");

    act(() => {
      void router.navigate({ href: "/next" });
    });
    await aborted.promise;
    await untilReactSettles(probe);

    expect(probe.caught).toEqual([]);
    gate.resolve();
    await screen.findByTestId("next");
  });

  it("keeps React's retries of a pending match bounded while a newer load of it is pending", async () => {
    const { router, probe, aborted, secondLoad } = await mountSlowFirstLoad();

    act(() => {
      void router.invalidate();
    });
    await aborted.promise;
    const commitsAfterLoadEnds = await untilReactSettles(probe);

    expect(commitsAfterLoadEnds).toBeLessThanOrEqual(
      MAX_COMMITS_AFTER_LOAD_ENDS,
    );
    secondLoad.resolve();
    await screen.findByTestId("index");
  });

  it("keeps every finished match's load promise, already resolved", async () => {
    const rootRoute = createRootRoute();
    const firstRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      loader: () => "first",
    });
    const secondRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/second",
      loader: () => "second",
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([firstRoute, secondRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });

    const settledPromises = (): (string | undefined)[] =>
      router.stores.matches
        .get()
        .map((match) => router.getMatch(match.id)?._nonReactive.loadPromise)
        .map((promise) => promise?.status);

    await router.load();
    expect(settledPromises()).toEqual(["resolved", "resolved"]);

    await router.navigate({ href: "/second" });
    expect(settledPromises()).toEqual(["resolved", "resolved"]);
  });
});
